import base64
from contextlib import contextmanager
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from flask import Flask, jsonify, render_template, request, send_from_directory, session
from pywebpush import WebPushException, webpush
from werkzeug.exceptions import RequestEntityTooLarge

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024  # 25 MB max module upload

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("sd2b")

BASE_DIR = Path(__file__).parent
SEED_QUIZZES_DIR = BASE_DIR / "seed_quizzes"
DATA_DIR = Path(os.environ.get("DATA_DIR") or BASE_DIR)
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "block.db"
MODULES_DIR = DATA_DIR / "modules_store"
VAPID_FILE = DATA_DIR / "vapid_keys.json"
INGEST_TOKEN = os.environ.get("INGEST_TOKEN", "").strip()
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "").strip()
MODULES_DIR.mkdir(parents=True, exist_ok=True)

DAY_ORDER = {
    "MON": 0,
    "MONDAY": 0,
    "TUE": 1,
    "TUES": 1,
    "TUESDAY": 1,
    "WED": 2,
    "WEDNESDAY": 2,
    "THU": 3,
    "THUR": 3,
    "THURS": 3,
    "THURSDAY": 3,
    "FRI": 4,
    "FRIDAY": 4,
    "SAT": 5,
    "SATURDAY": 5,
    "SUN": 6,
    "SUNDAY": 6,
}

PLACEHOLDER_TITLES = {"", "untitled", "untitled task"}


@contextmanager
def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def get_json_body():
    data = request.get_json(force=True, silent=True)
    return data if isinstance(data, dict) else {}


def sanitize_filename(raw_name: str) -> str:
    name = Path(raw_name or "").name
    name = re.sub(r"[\x00-\x1f\x7f<>:\"/\\|?*]+", "_", name).strip(" ._")
    if not name:
        return "module_file"
    if len(name) > 120:
        stem, suffix = os.path.splitext(name)
        name = stem[: 120 - len(suffix)] + suffix
    return name


def parse_task_metadata(ext_id, kind, title, course_code, source_url="", posted_at=""):
    """Fill missing task fields when scraper encodes metadata in pipe-delimited external_id."""
    ext_id = str(ext_id or "").strip()
    kind = (kind or "task").strip().lower()
    title = (title or "").strip()
    course_code = (course_code or "").strip()
    source_url = (source_url or "").strip()
    posted_at = (posted_at or "").strip()

    parts = [p.strip() for p in ext_id.split("|")]
    if len(parts) >= 4:
        raw_kind = parts[0].lower()
        if raw_kind in ("task", "announcement", "assignment", "quiz", "activity"):
            kind = raw_kind
        if not source_url and parts[1].startswith(("http://", "https://")):
            source_url = parts[1]
        if not course_code and parts[2]:
            course_code = parts[2]
        if title.lower() in PLACEHOLDER_TITLES and parts[3]:
            title = parts[3]
        if len(parts) >= 5 and not posted_at and parts[4]:
            posted_at = parts[4]

    if not title:
        title = "Untitled Task"
    return kind, title, course_code, source_url, posted_at


def extract_course_names(task_rows):
    """Build a mapping like {'IT 2206': 'Database Management System'} from scraped course labels."""
    names = {}
    pattern = re.compile(r"(?:#\d+\s*-\s*)?([A-Za-z]{2,}\s*\d*[A-Za-z0-9]*)\s*\((.+)\)\s*$")
    for row in task_rows:
        label = (row["course_code"] or "").strip()
        m = pattern.match(label)
        if m:
            code = re.sub(r"\s+", " ", m.group(1)).strip().upper()
            cname = re.sub(r"\s+", " ", m.group(2)).strip()
            if code and cname and code not in names:
                names[code] = cname
    return names


def load_or_create_vapid():
    if VAPID_FILE.exists():
        return json.loads(VAPID_FILE.read_text(encoding="utf-8"))

    env_priv = os.environ.get("VAPID_PRIVATE_PEM", "").strip()
    env_pub = os.environ.get("VAPID_PUBLIC_KEY", "").strip()
    if env_priv and env_pub:
        keys = {
            "private_pem": env_priv,
            "public_key": env_pub,
            "subject": os.environ.get("VAPID_SUBJECT", "mailto:admin@sd2b.local"),
        }
        VAPID_FILE.write_text(json.dumps(keys), encoding="utf-8")
        return keys

    private_key = ec.generate_private_key(ec.SECP256R1())
    priv_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    ).decode("utf-8")

    pub_bytes = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.X962,
        format=serialization.PublicFormat.UncompressedPoint,
    )

    keys = {
        "private_pem": priv_pem,
        "public_key": _b64url(pub_bytes),
        "subject": os.environ.get("VAPID_SUBJECT", "mailto:admin@sd2b.local"),
    }
    VAPID_FILE.write_text(json.dumps(keys), encoding="utf-8")
    return keys


VAPID_KEYS = load_or_create_vapid()
app.secret_key = os.environ.get("SECRET_KEY") or VAPID_KEYS.get("public_key") or secrets.token_hex(32)
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"


def is_admin_session() -> bool:
    return bool(session.get("is_admin"))


def require_admin():
    if not is_admin_session():
        return jsonify({"error": "Admin access required."}), 401
    return None


def init_db():
    with get_db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                external_id TEXT PRIMARY KEY,
                kind TEXT NOT NULL DEFAULT 'task',
                title TEXT NOT NULL,
                course_code TEXT DEFAULT '',
                due_at TEXT DEFAULT '',
                body TEXT DEFAULT '',
                source_url TEXT DEFAULT '',
                posted_at TEXT DEFAULT '',
                content_hash TEXT DEFAULT '',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS schedule (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                course_code TEXT NOT NULL,
                course_name TEXT DEFAULT '',
                day_of_week TEXT NOT NULL,
                start_time TEXT DEFAULT '',
                end_time TEXT DEFAULT '',
                room TEXT DEFAULT '',
                professor_name TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS modules (
                id TEXT PRIMARY KEY,
                course_code TEXT DEFAULT 'GEN',
                title TEXT NOT NULL,
                file_name TEXT NOT NULL,
                version INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS quizzes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                course_code TEXT DEFAULT 'GEN',
                source TEXT NOT NULL DEFAULT 'student',
                created_by TEXT DEFAULT 'Block Bot',
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS questions (
                id TEXT PRIMARY KEY,
                quiz_id TEXT NOT NULL,
                prompt TEXT NOT NULL,
                options_json TEXT NOT NULL,
                correct_index INTEGER NOT NULL,
                explanation TEXT DEFAULT '',
                FOREIGN KEY (quiz_id) REFERENCES quizzes(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS attempts (
                client_attempt_id TEXT PRIMARY KEY,
                quiz_id TEXT NOT NULL,
                member_name TEXT NOT NULL,
                score INTEGER NOT NULL,
                total INTEGER NOT NULL,
                submitted_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS push_subscriptions (
                endpoint TEXT PRIMARY KEY,
                subscription_json TEXT NOT NULL,
                member_name TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );
            """
        )

        # Safe column upgrades for older block.db files
        cols = [r["name"] for r in conn.execute("PRAGMA table_info(tasks)").fetchall()]
        for col_name in ("content_hash", "source_url", "posted_at"):
            if col_name not in cols:
                conn.execute(f"ALTER TABLE tasks ADD COLUMN {col_name} TEXT DEFAULT ''")

        # Repair existing tasks whose title/kind/source_url/posted_at live inside external_id
        rows = conn.execute(
            "SELECT external_id, kind, title, course_code, due_at, body, source_url, posted_at FROM tasks"
        ).fetchall()
        for r in rows:
            if r["title"].strip().lower() in PLACEHOLDER_TITLES or (not r["source_url"] and "|" in r["external_id"]):
                new_kind, new_title, new_course, new_url, new_posted = parse_task_metadata(
                    r["external_id"], r["kind"], r["title"], r["course_code"], r["source_url"], r["posted_at"]
                )
                if (new_kind, new_title, new_course, new_url, new_posted) != (
                    r["kind"],
                    r["title"],
                    r["course_code"],
                    r["source_url"],
                    r["posted_at"],
                ):
                    new_hash = hashlib.sha256(
                        f"{new_kind}|{new_title}|{r['due_at']}|{r['body']}".encode("utf-8")
                    ).hexdigest()
                    conn.execute(
                        """
                        UPDATE tasks
                        SET kind = ?, title = ?, course_code = ?, source_url = ?, posted_at = ?, content_hash = ?
                        WHERE external_id = ?
                        """,
                        (new_kind, new_title, new_course, new_url, new_posted, new_hash, r["external_id"]),
                    )

        # Seed per-lesson quizzes from seed_quizzes/*.json (idempotent by quiz id)
        seed_quizzes_from_files(conn)


def seed_quizzes_from_files(conn):
    if not SEED_QUIZZES_DIR.exists():
        return
    for json_path in sorted(SEED_QUIZZES_DIR.glob("*.json")):
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("Skipping invalid seed quiz file %s: %s", json_path.name, exc)
            continue

        modules = data.get("modules")
        if not isinstance(modules, list):
            continue

        course_code = str(data.get("course_code") or "IT 2210").strip()
        prefix = re.sub(r"[^a-z0-9]+", "", course_code.lower()) or json_path.stem.lower()
        for mod in modules:
            mod_id = mod.get("moduleId", "")
            for lesson in mod.get("lessons", []):
                lesson_id = str(lesson.get("lessonId") or "").strip()
                lesson_title = str(lesson.get("title") or "").strip()
                questions = lesson.get("questions") or []
                if not lesson_id or not lesson_title or not questions:
                    continue

                qid = f"{prefix}-{lesson_id}"
                if conn.execute("SELECT 1 FROM quizzes WHERE id = ?", (qid,)).fetchone():
                    continue

                full_title = f"M{mod_id} · {lesson_title}" if mod_id != "" else lesson_title
                conn.execute(
                    "INSERT INTO quizzes (id, title, course_code, source, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (qid, full_title, course_code, "bot", "2Byte Quiz Bank", now_iso()),
                )
                for q in questions:
                    prompt = str(q.get("question") or q.get("prompt") or "").strip()
                    options = q.get("options") or []
                    if not prompt or len(options) < 2:
                        continue
                    correct_idx = int(q.get("correctIndex", q.get("correct_index", 0)))
                    if correct_idx < 0 or correct_idx >= len(options):
                        continue
                    explanation = str(q.get("explanation") or "").strip()
                    q_row_id = f"{qid}-{q.get('id') or uuid.uuid4()}"
                    conn.execute(
                        "INSERT OR IGNORE INTO questions (id, quiz_id, prompt, options_json, correct_index, explanation) VALUES (?, ?, ?, ?, ?, ?)",
                        (q_row_id, qid, prompt, json.dumps(options), correct_idx, explanation),
                    )


def send_push_to_all(title, body, url="/"):
    if not VAPID_KEYS.get("private_pem"):
        return
    with get_db() as conn:
        rows = conn.execute("SELECT endpoint, subscription_json FROM push_subscriptions").fetchall()
    if not rows:
        return
    payload = json.dumps({"title": title, "body": body, "url": url})
    stale = []
    for r in rows:
        try:
            webpush(
                subscription_info=json.loads(r["subscription_json"]),
                data=payload,
                vapid_private_key=VAPID_KEYS["private_pem"],
                vapid_claims={"sub": VAPID_KEYS["subject"]},
                ttl=3600,
                timeout=5,
            )
        except WebPushException as exc:
            if exc.response is not None and exc.response.status_code in (404, 410):
                stale.append(r["endpoint"])
            else:
                logger.warning("Push delivery failed for %s: %s", r["endpoint"][:48], exc)
        except Exception as exc:
            logger.warning("Push error for %s: %s", r["endpoint"][:48], exc)
    if stale:
        with get_db() as conn:
            conn.executemany("DELETE FROM push_subscriptions WHERE endpoint = ?", [(e,) for e in stale])


@app.errorhandler(RequestEntityTooLarge)
def handle_file_too_large(_exc):
    return jsonify({"error": "File is too large (max 25 MB)."}), 413


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/favicon.ico")
def favicon():
    return send_from_directory("static", "icon-192.png", mimetype="image/png")


@app.route("/sw.js")
def service_worker():
    resp = send_from_directory("static", "sw.js", mimetype="application/javascript")
    resp.headers["Cache-Control"] = "no-cache"
    return resp


@app.route("/modules/<path:file_name>")
def download_module(file_name):
    return send_from_directory(MODULES_DIR, file_name, as_attachment=True)


@app.route("/api/health")
def health():
    return jsonify({"status": "ok", "time": now_iso()})


@app.route("/api/admin/status", methods=["GET"])
def admin_status():
    return jsonify({"configured": bool(ADMIN_PASSWORD), "is_admin": is_admin_session()})


@app.route("/api/admin/login", methods=["POST"])
def admin_login():
    if not ADMIN_PASSWORD:
        return jsonify({"error": "ADMIN_PASSWORD is not configured on the server."}), 503
    data = get_json_body()
    password = str(data.get("password") or "")
    if not hmac.compare_digest(password, ADMIN_PASSWORD):
        return jsonify({"error": "Incorrect admin password."}), 401
    session["is_admin"] = True
    return jsonify({"status": "ok", "is_admin": True})


@app.route("/api/admin/logout", methods=["POST"])
def admin_logout():
    session.pop("is_admin", None)
    return jsonify({"status": "ok", "is_admin": False})


@app.route("/api/admin/stats", methods=["GET"])
def admin_stats():
    denied = require_admin()
    if denied:
        return denied
    with get_db() as conn:
        counts = {
            table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("members", "push_subscriptions", "tasks", "schedule", "modules", "quizzes", "attempts")
        }
        members = [
            dict(r)
            for r in conn.execute("SELECT id, display_name, created_at FROM members ORDER BY created_at DESC LIMIT 50").fetchall()
        ]
    return jsonify({"counts": counts, "members": members})


@app.route("/api/admin/tasks/<path:external_id>", methods=["DELETE"])
def admin_delete_task(external_id):
    denied = require_admin()
    if denied:
        return denied
    with get_db() as conn:
        cur = conn.execute("DELETE FROM tasks WHERE external_id = ?", (external_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Task not found."}), 404
    return jsonify({"status": "deleted"})


@app.route("/api/admin/modules/<module_id>", methods=["DELETE"])
def admin_delete_module(module_id):
    denied = require_admin()
    if denied:
        return denied
    with get_db() as conn:
        row = conn.execute("SELECT file_name FROM modules WHERE id = ?", (module_id,)).fetchone()
        if not row:
            return jsonify({"error": "Module not found."}), 404
        conn.execute("DELETE FROM modules WHERE id = ?", (module_id,))
    file_path = MODULES_DIR / row["file_name"]
    if file_path.exists():
        file_path.unlink(missing_ok=True)
    return jsonify({"status": "deleted"})


@app.route("/api/admin/quizzes/<quiz_id>", methods=["DELETE"])
def admin_delete_quiz(quiz_id):
    denied = require_admin()
    if denied:
        return denied
    with get_db() as conn:
        cur = conn.execute("DELETE FROM quizzes WHERE id = ?", (quiz_id,))
        conn.execute("DELETE FROM attempts WHERE quiz_id = ?", (quiz_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Quiz not found."}), 404
    return jsonify({"status": "deleted"})


@app.route("/api/modules/upload", methods=["POST"])
def upload_module():
    f = request.files.get("file")
    if not f or not f.filename:
        return jsonify({"error": "No file selected"}), 400
    safe_name = sanitize_filename(f.filename)
    mod_id = str(uuid.uuid4())
    stored_name = f"{mod_id[:8]}_{safe_name}"
    target = MODULES_DIR / stored_name
    f.save(target)

    title = (request.form.get("title") or safe_name).strip()
    course_code = (request.form.get("course_code") or "SD-2B").strip()
    ts = now_iso()
    with get_db() as conn:
        conn.execute(
            "INSERT INTO modules (id, course_code, title, file_name, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)",
            (mod_id, course_code, title, stored_name, ts),
        )
    send_push_to_all("New Module", f"{course_code}: {title}", "/")
    return jsonify(
        {
            "id": mod_id,
            "file_name": stored_name,
            "title": title,
            "course_code": course_code,
            "size_bytes": target.stat().st_size if target.exists() else 0,
        }
    )


@app.route("/api/push/vapid-key")
def vapid_key():
    return jsonify({"public_key": VAPID_KEYS.get("public_key", "")})


@app.route("/api/push/subscribe", methods=["POST"])
def push_subscribe():
    data = get_json_body()
    sub = data.get("subscription") or {}
    endpoint = sub.get("endpoint")
    if not endpoint:
        return jsonify({"error": "Missing endpoint"}), 400
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO push_subscriptions (endpoint, subscription_json, member_name, created_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(endpoint) DO UPDATE SET
                subscription_json = excluded.subscription_json,
                member_name = excluded.member_name
            """,
            (endpoint, json.dumps(sub), (data.get("member_name") or "").strip(), now_iso()),
        )
    return jsonify({"status": "subscribed"})


@app.route("/api/member", methods=["POST"])
def register_member():
    data = get_json_body()
    name = (data.get("display_name") or "").strip()
    if not name:
        return jsonify({"error": "Name is required"}), 400
    if len(name) > 80:
        return jsonify({"error": "Name is too long"}), 400

    requested_id = (data.get("id") or "").strip()
    with get_db() as conn:
        if requested_id:
            conn.execute(
                """
                INSERT INTO members (id, display_name, created_at) VALUES (?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name
                """,
                (requested_id, name, now_iso()),
            )
            return jsonify({"id": requested_id, "display_name": name})

        existing = conn.execute(
            "SELECT id, display_name FROM members WHERE LOWER(display_name) = LOWER(?) LIMIT 1",
            (name,),
        ).fetchone()
        if existing:
            return jsonify({"id": existing["id"], "display_name": existing["display_name"]})

        member_id = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO members (id, display_name, created_at) VALUES (?, ?, ?)",
            (member_id, name, now_iso()),
        )
    return jsonify({"id": member_id, "display_name": name})


@app.route("/api/sync", methods=["GET"])
def sync_pull():
    with get_db() as conn:
        task_rows = conn.execute("SELECT * FROM tasks ORDER BY updated_at DESC").fetchall()
        tasks = [dict(r) for r in task_rows]
        course_names = extract_course_names(task_rows)

        schedule_rows = conn.execute("SELECT * FROM schedule ORDER BY id ASC").fetchall()
        schedule = []
        for r in schedule_rows:
            item = dict(r)
            if not item.get("course_name"):
                norm_code = re.sub(r"\s+", " ", (item.get("course_code") or "")).strip().upper()
                item["course_name"] = course_names.get(norm_code, "")
            schedule.append(item)
        schedule.sort(
            key=lambda s: (
                DAY_ORDER.get((s.get("day_of_week") or "").strip().upper(), 99),
                s.get("start_time") or "",
                s.get("course_code") or "",
            )
        )

        modules = []
        for r in conn.execute("SELECT * FROM modules ORDER BY updated_at DESC").fetchall():
            m = dict(r)
            file_path = MODULES_DIR / m["file_name"]
            m["size_bytes"] = file_path.stat().st_size if file_path.exists() else None
            modules.append(m)

        quizzes_raw = [
            dict(r)
            for r in conn.execute(
                """
                SELECT * FROM quizzes
                ORDER BY CASE WHEN source = 'bot' THEN 1 ELSE 0 END ASC,
                         course_code ASC,
                         id ASC
                """
            ).fetchall()
        ]
        quizzes = []
        for q in quizzes_raw:
            qs = conn.execute(
                "SELECT id, prompt, options_json, correct_index, explanation FROM questions WHERE quiz_id = ?",
                (q["id"],),
            ).fetchall()
            q["questions"] = [
                {
                    "id": row["id"],
                    "prompt": row["prompt"],
                    "options": json.loads(row["options_json"]),
                    "correct_index": row["correct_index"],
                    "explanation": row["explanation"],
                }
                for row in qs
            ]
            quizzes.append(q)

        attempts = [
            dict(r)
            for r in conn.execute(
                """
                SELECT a.client_attempt_id, a.quiz_id, a.member_name, a.score, a.total, a.submitted_at,
                       COALESCE(q.title, 'Quiz') AS quiz_title
                FROM attempts a
                LEFT JOIN quizzes q ON q.id = a.quiz_id
                ORDER BY a.submitted_at DESC
                LIMIT 100
                """
            ).fetchall()
        ]

    return jsonify(
        {
            "synced_at": now_iso(),
            "tasks": tasks,
            "schedule": schedule,
            "modules": modules,
            "quizzes": quizzes,
            "attempts": attempts,
        }
    )


@app.route("/api/sync/push", methods=["POST"])
def sync_push():
    payload = get_json_body()
    incoming_attempts = payload.get("attempts")
    incoming_quizzes = payload.get("quizzes")
    if not isinstance(incoming_attempts, list):
        incoming_attempts = []
    if not isinstance(incoming_quizzes, list):
        incoming_quizzes = []

    saved_attempts = 0
    saved_quizzes = 0
    accepted_attempt_ids = []
    accepted_quiz_ids = []

    with get_db() as conn:
        for att in incoming_attempts:
            if not isinstance(att, dict):
                continue
            att_id = str(att.get("client_attempt_id") or "").strip()
            quiz_id = str(att.get("quiz_id") or "").strip()
            if not att_id or not quiz_id:
                continue
            try:
                score = int(att["score"])
                total = int(att["total"])
            except (KeyError, TypeError, ValueError):
                continue
            if total <= 0 or score < 0 or score > total:
                continue
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO attempts
                (client_attempt_id, quiz_id, member_name, score, total, submitted_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    att_id,
                    quiz_id,
                    (str(att.get("member_name") or "Anonymous")).strip()[:80] or "Anonymous",
                    score,
                    total,
                    str(att.get("submitted_at") or now_iso()),
                ),
            )
            saved_attempts += cur.rowcount
            accepted_attempt_ids.append(att_id)

        for q in incoming_quizzes:
            if not isinstance(q, dict):
                continue
            title = str(q.get("title") or "").strip()
            raw_questions = q.get("questions")
            if not title or not isinstance(raw_questions, list) or not raw_questions:
                continue

            valid_questions = []
            for item in raw_questions:
                if not isinstance(item, dict):
                    continue
                prompt = str(item.get("prompt") or "").strip()
                options = item.get("options")
                if not prompt or not isinstance(options, list):
                    continue
                clean_opts = [str(o).strip() for o in options if str(o).strip()]
                if len(clean_opts) < 2:
                    continue
                try:
                    correct_idx = int(item.get("correct_index", 0))
                except (TypeError, ValueError):
                    continue
                if correct_idx < 0 or correct_idx >= len(clean_opts):
                    continue
                valid_questions.append((prompt, clean_opts, correct_idx, str(item.get("explanation") or "").strip()))

            if not valid_questions:
                continue

            qid = str(q.get("id") or uuid.uuid4()).strip()
            if conn.execute("SELECT 1 FROM quizzes WHERE id = ?", (qid,)).fetchone():
                accepted_quiz_ids.append(qid)
                continue

            conn.execute(
                "INSERT INTO quizzes (id, title, course_code, source, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    qid,
                    title[:140],
                    (str(q.get("course_code") or "SD-2B")).strip()[:40] or "SD-2B",
                    "student",
                    (str(q.get("created_by") or "Classmate")).strip()[:80] or "Classmate",
                    now_iso(),
                ),
            )
            for prompt, clean_opts, correct_idx, explanation in valid_questions:
                conn.execute(
                    "INSERT INTO questions (id, quiz_id, prompt, options_json, correct_index, explanation) VALUES (?, ?, ?, ?, ?, ?)",
                    (str(uuid.uuid4()), qid, prompt, json.dumps(clean_opts), correct_idx, explanation),
                )
            saved_quizzes += 1
            accepted_quiz_ids.append(qid)

    return jsonify(
        {
            "saved_attempts": saved_attempts,
            "saved_quizzes": saved_quizzes,
            "accepted_attempt_ids": accepted_attempt_ids,
            "accepted_quiz_ids": accepted_quiz_ids,
        }
    )


@app.route("/api/ingest", methods=["POST"])
def ingest_from_scraper():
    if INGEST_TOKEN and request.headers.get("X-Ingest-Token", "") != INGEST_TOKEN:
        return jsonify({"error": "Unauthorized"}), 401
    payload = get_json_body()
    tasks = payload.get("tasks") if isinstance(payload.get("tasks"), list) else []
    schedule = payload.get("schedule") if isinstance(payload.get("schedule"), list) else []
    alerted = []

    with get_db() as conn:
        for t in tasks:
            if not isinstance(t, dict):
                continue
            ext_id = str(t.get("external_id") or t.get("id") or uuid.uuid4())
            due_at = str(t.get("due_at") or "").strip()
            body = str(t.get("body") or "").strip()
            kind, title, course_code, source_url, posted_at = parse_task_metadata(
                ext_id,
                t.get("kind", "task"),
                t.get("title", ""),
                t.get("course_code", ""),
                t.get("source_url", ""),
                t.get("posted_at", ""),
            )
            new_hash = hashlib.sha256(f"{kind}|{title}|{due_at}|{body}".encode("utf-8")).hexdigest()

            prev = conn.execute("SELECT content_hash FROM tasks WHERE external_id = ?", (ext_id,)).fetchone()
            changed = prev is None or prev["content_hash"] != new_hash

            conn.execute(
                """
                INSERT INTO tasks (external_id, kind, title, course_code, due_at, body, source_url, posted_at, content_hash, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(external_id) DO UPDATE SET
                    kind = excluded.kind,
                    title = excluded.title,
                    course_code = excluded.course_code,
                    due_at = excluded.due_at,
                    body = excluded.body,
                    source_url = excluded.source_url,
                    posted_at = excluded.posted_at,
                    content_hash = excluded.content_hash,
                    updated_at = excluded.updated_at
                """,
                (ext_id, kind, title, course_code, due_at, body, source_url, posted_at, new_hash, now_iso()),
            )
            if changed:
                alerted.append((course_code, title, due_at))

        if schedule:
            conn.execute("DELETE FROM schedule")
            for s in schedule:
                if not isinstance(s, dict):
                    continue
                conn.execute(
                    """
                    INSERT INTO schedule (course_code, course_name, day_of_week, start_time, end_time, room, professor_name)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        str(s.get("course_code") or "").strip(),
                        str(s.get("course_name") or "").strip(),
                        str(s.get("day_of_week") or "").strip(),
                        str(s.get("start_time") or "").strip(),
                        str(s.get("end_time") or "").strip(),
                        str(s.get("room") or "").strip(),
                        str(s.get("professor_name") or "").strip(),
                    ),
                )

    for course_code, title, due_at in alerted[:3]:
        detail = f"{course_code} · Due {due_at}" if due_at else course_code
        send_push_to_all("iLearnU Update", f"{title} ({detail})".strip(), "/")

    return jsonify(
        {
            "status": "ok",
            "tasks_ingested": len(tasks),
            "schedule_ingested": len(schedule),
            "alerts_sent": len(alerted),
        }
    )


init_db()

if __name__ == "__main__":
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "5000"))
    debug = os.environ.get("FLASK_DEBUG", "").lower() in ("1", "true", "yes")
    app.run(host=host, port=port, debug=debug)
