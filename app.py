import base64
from contextlib import contextmanager
import hashlib
import hmac
import json
import ilearn_blocks as blocks
import original_block
import block_subjects as courses
from urllib.parse import quote
import logging
import os
import re
import secrets
import socket
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import click
from itsdangerous import BadData, URLSafeTimedSerializer
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from dotenv import load_dotenv
from flask import Flask, g, jsonify, redirect, render_template, request, send_file, send_from_directory, session
from py_vapid import Vapid
from pywebpush import WebPushException, webpush
from werkzeug.exceptions import RequestEntityTooLarge
from werkzeug.security import check_password_hash, generate_password_hash

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024  # 25 MB max module upload

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("sd2b")

BASE_DIR = Path(__file__).parent
load_dotenv(BASE_DIR / ".env", override=False)
SEED_QUIZZES_DIR = BASE_DIR / "seed_quizzes"
DATA_DIR = Path(os.environ.get("DATA_DIR") or BASE_DIR)
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "block.db"
MODULES_DIR = DATA_DIR / "modules_store"
VAPID_FILE = DATA_DIR / "vapid_keys.json"
INGEST_TOKEN = os.environ.get("INGEST_TOKEN", "").strip()
MODULES_DIR.mkdir(parents=True, exist_ok=True)

ARENA_LOCK = threading.Lock()
ARENA_ROOMS = {}
ARENA_QUESTION_SECONDS = 20
ARENA_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

PRESENCE_LOCK = threading.Lock()
PRESENCE_USERS = {}
PRESENCE_TTL_SECONDS = 75


def _prune_presence(now: float | None = None):
    ts = time.time() if now is None else now
    stale = [uid for uid, info in PRESENCE_USERS.items() if ts - info["last_seen"] > PRESENCE_TTL_SECONDS]
    for uid in stale:
        PRESENCE_USERS.pop(uid, None)


def _set_user_presence(user: dict, activity: str):
    clean_activity = re.sub(r"\s+", " ", str(activity or "").strip())[:80] or "Browsing Hub"
    now = time.time()
    with PRESENCE_LOCK:
        _prune_presence(now)
        PRESENCE_USERS[user["id"]] = {
            "id": user["id"],
            "username": user["username"],
            "display_name": user["display_name"],
            "activity": clean_activity,
            "last_seen": now,
            "last_seen_iso": now_iso(),
        }
        return len(PRESENCE_USERS)


def _clear_user_presence(user_id: str):
    if not user_id:
        return
    with PRESENCE_LOCK:
        PRESENCE_USERS.pop(user_id, None)


def _get_online_snapshot():
    now = time.time()
    with PRESENCE_LOCK:
        _prune_presence(now)
        items = sorted(PRESENCE_USERS.values(), key=lambda x: x["last_seen"], reverse=True)
        return [
            {
                "id": p["id"],
                "username": p["username"],
                "display_name": p["display_name"],
                "activity": p["activity"],
                "last_seen": p["last_seen_iso"],
            }
            for p in items
        ]

PH_TZ = timezone(timedelta(hours=8))

CLASS_REMINDER_LEAD_MINUTES = 15
_reminder_thread_started = False


def _time_to_minutes(time_str: str) -> int:
    s = str(time_str or "").strip().upper()
    m = re.match(r"^(\d{1,2}):(\d{2})\s*(AM|PM)$", s)
    if not m:
        return 9999
    hour = int(m.group(1)) % 12
    minute = int(m.group(2))
    if m.group(3) == "PM":
        hour += 12
    return hour * 60 + minute


def _dedupe_tasks_and_quizzes(conn):
    # Separate posts can share a title within the same course.
    rows = conn.execute(
        "SELECT external_id, kind, course_code, title, source_url FROM tasks ORDER BY updated_at DESC"
    ).fetchall()
    seen_tasks = {}
    dup_task_map = []
    for r in rows:
        key = (
            str(r["kind"] or "task").strip().lower(),
            re.sub(r"\s+", " ", str(r["course_code"] or "").strip().lower()),
            re.sub(r"\s+", " ", str(r["title"] or "").strip().lower()),
            r["source_url"] or "",
        )
        if not key[2]:
            continue
        if key in seen_tasks:
            dup_task_map.append((r["external_id"], seen_tasks[key]))
        else:
            seen_tasks[key] = r["external_id"]
    for old_id, keep_id in dup_task_map:
        try:
            conn.execute(
                "INSERT OR IGNORE INTO task_completions (user_id, task_external_id, done_at, state) "
                "SELECT user_id, ?, done_at, state FROM task_completions WHERE task_external_id = ?",
                (keep_id, old_id),
            )
            conn.execute("DELETE FROM task_completions WHERE task_external_id = ?", (old_id,))
        except Exception:
            pass
        conn.execute("DELETE FROM tasks WHERE external_id = ?", (old_id,))

    # Only merge duplicate seed titles within a course. Students can reuse quiz names.
    qrows = conn.execute(
        "SELECT id, course_code, title, updated_at, block_id FROM quizzes WHERE source='bot' ORDER BY "
        "CASE WHEN UPPER(TRIM(course_code)) = 'IT 2210' THEN 0 ELSE 1 END, updated_at DESC"
    ).fetchall()
    seen_quizzes = {}
    dup_quiz_map = []
    for q in qrows:
        norm_title = re.sub(r"\s+", " ", str(q["title"] or "").strip().lower())
        if not norm_title:
            continue
        norm_title = (q["block_id"], normalize_course_code(q["course_code"]), norm_title)
        if norm_title in seen_quizzes:
            dup_quiz_map.append((q["id"], seen_quizzes[norm_title]))
        else:
            seen_quizzes[norm_title] = q["id"]
    for old_qid, keep_qid in dup_quiz_map:
        conn.execute("UPDATE attempts SET quiz_id = ? WHERE quiz_id = ?", (keep_qid, old_qid))
        conn.execute("DELETE FROM questions WHERE quiz_id = ?", (old_qid,))
        conn.execute("DELETE FROM quizzes WHERE id = ?", (old_qid,))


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


def load_or_create_vapid():
    if VAPID_FILE.exists():
        keys = json.loads(VAPID_FILE.read_text(encoding="utf-8"))
        # Apple Push (iOS) and strict push services reject .local mailto subjects
        subj = str(keys.get("subject") or "").strip()
        if not subj or subj.endswith(".local"):
            keys["subject"] = os.environ.get("VAPID_SUBJECT", "mailto:admin@sd2b.app")
            try:
                VAPID_FILE.write_text(json.dumps(keys), encoding="utf-8")
            except Exception:
                pass
        return keys

    env_priv = os.environ.get("VAPID_PRIVATE_PEM", "").strip().replace("\\n", "\n")
    env_pub = os.environ.get("VAPID_PUBLIC_KEY", "").strip()
    if env_priv and env_pub:
        keys = {
            "private_pem": env_priv,
            "public_key": env_pub,
            "subject": os.environ.get("VAPID_SUBJECT", "mailto:admin@sd2b.app"),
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
        "subject": os.environ.get("VAPID_SUBJECT", "mailto:admin@sd2b.app"),
    }
    VAPID_FILE.write_text(json.dumps(keys), encoding="utf-8")
    return keys


SECRET_FILE = DATA_DIR / ".session_secret_v2"


def _load_or_create_secret_key() -> str:
    env_key = os.environ.get("SECRET_KEY", "").strip()
    if env_key:
        return env_key
    if SECRET_FILE.exists():
        stored = SECRET_FILE.read_text(encoding="utf-8").strip()
        if len(stored) >= 32:
            return stored
    generated = secrets.token_hex(32)
    try:
        SECRET_FILE.write_text(generated, encoding="utf-8")
        try:
            os.chmod(SECRET_FILE, 0o600)
        except Exception:
            pass
    except Exception:
        pass
    return generated


VAPID_KEYS = load_or_create_vapid()
app.secret_key = _load_or_create_secret_key()
test_links = URLSafeTimedSerializer(app.secret_key, salt="class-preview")
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
app.config["SESSION_COOKIE_SECURE"] = os.environ.get("COOKIE_SECURE", "").strip() in ("1", "true", "yes") or bool(
    os.environ.get("RAILWAY_ENVIRONMENT")
)

_RATE_LOCK = threading.Lock()
_RATE_BUCKETS = {}


def _client_ip() -> str:
    fwd = (request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
    return fwd or request.remote_addr or "unknown"


def _check_rate_limit(bucket: str, max_hits: int, window_seconds: int):
    now = time.time()
    key = f"{bucket}:{_client_ip()}"
    with _RATE_LOCK:
        hits = [t for t in _RATE_BUCKETS.get(key, []) if now - t < window_seconds]
        if len(hits) >= max_hits:
            _RATE_BUCKETS[key] = hits
            retry_after = max(1, int(window_seconds - (now - hits[0])))
            return (
                jsonify({"error": f"Too many attempts. Try again in {retry_after}s."}),
                429,
            )
        hits.append(now)
        _RATE_BUCKETS[key] = hits
    return None


@app.after_request
def apply_security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(self), microphone=(), geolocation=()")
    # Only the local OCR worker needs to compile WebAssembly.
    if request.path == "/static/ocr/worker.min.js":
        response.headers["Content-Security-Policy"] = (
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'"
        )
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "img-src 'self' data: blob:; "
        "connect-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self';",
    )
    if request.path.startswith(("/api/", "/modules/")):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, private"
        response.headers["Pragma"] = "no-cache"
    return response


@app.before_request
def check_access():
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.headers.get("Sec-Fetch-Site") == "cross-site":
        return jsonify(error="Cross-site request rejected."), 403
    if not request.path.startswith(("/api/", "/modules/")):
        return
    if request.endpoint in {"health", "auth_register", "auth_login", "auth_logout",
                            "auth_me", "complete_reset", "pair_ilearn_scraper", "legacy_ingest", "ingest_from_scraper",
                            "start_ilearn_block"}:
        return
    g.user = _get_session_user()
    if not g.user:
        return jsonify(error="Sign in to continue."), 401
    if request.path.startswith("/api/admin/") or request.endpoint == "get_presence":
        if g.user["role"] == "super_admin":
            return
        # Block administrators have an explicit allowlist, never general admin access.
        if g.user["role"] == "block_admin" and request.endpoint in {
            "admin_panel", "admin_script", "admin_ilearn_blocks", "admin_block_message"
        }:
            return
        return jsonify(error="Admin access required."), 403


@app.cli.command("bootstrap-block")
@click.argument("name")
def bootstrap_block(name):
    """Issue the first invite on a brand-new, empty hub."""
    name = " ".join(name.split())
    if not 1 <= len(name) <= 48:
        raise click.ClickException("Choose a name with 1 to 48 characters.")
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("SELECT 1 FROM users UNION ALL SELECT 1 FROM ilearn_blocks LIMIT 1").fetchone():
            raise click.ClickException("Use the super admin panel on an existing hub.")
        code = blocks.code()
        conn.execute("INSERT INTO ilearn_blocks(id,name,code) VALUES(?,?,?)", (uuid.uuid4().hex,name,code))
    click.echo(f"First block invite for {name} is {code[:5]}-{code[5:]}")


@app.cli.command("set-role")
@click.argument("username")
@click.argument("role", type=click.Choice(["student", "super_admin", "admin"]))
def set_role(username, role):
    """Change the hub role. The original database stores super admins as 'admin'."""
    role = "admin" if role == "super_admin" else role
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        previous = conn.execute("""SELECT block_id FROM ilearn_members m JOIN users u ON m.user_id=u.id
                                   WHERE u.username=? AND m.is_admin=1""", (username,)).fetchone()
        if previous:
            blocks.revoke(conn, previous["block_id"])
            conn.execute("UPDATE ilearn_members SET is_admin=0 WHERE user_id=(SELECT id FROM users WHERE username=?)", (username,))
        result = conn.execute(
            "UPDATE users SET role=?, session_version=session_version+1, "
            "reset_token_hash=NULL, reset_expires_at=NULL WHERE username=?",
            (role, username),
        )
        if not result.rowcount:
            raise click.ClickException("No such account.")
    label = "super_admin" if role == "admin" else "student"
    click.echo(f"Updated @{username} to {label}. Sign in again.")


def _file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _delete_seeded_quiz_ids(conn, quiz_ids):
    if not quiz_ids:
        return
    placeholders = ",".join("?" for _ in quiz_ids)
    conn.execute(f"DELETE FROM questions WHERE quiz_id IN ({placeholders})", quiz_ids)
    conn.execute(
        f"DELETE FROM quizzes WHERE id IN ({placeholders}) AND source = 'bot'",
        quiz_ids,
    )


def init_db():
    with get_db() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS seed_files (
            filename TEXT PRIMARY KEY,
            sha256 TEXT NOT NULL,
            course_code TEXT NOT NULL,
            quiz_ids_json TEXT NOT NULL DEFAULT '[]',
            updated_at TEXT NOT NULL
             );
            CREATE TABLE IF NOT EXISTS members (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                display_name TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                is_banned INTEGER NOT NULL DEFAULT 0,
                ban_reason TEXT DEFAULT '',
                session_version INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS admin_messages (
                id TEXT PRIMARY KEY,
                target_user_id TEXT DEFAULT '',
                title TEXT NOT NULL,
                body TEXT NOT NULL,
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

            CREATE TABLE IF NOT EXISTS android_devices (
                token TEXT PRIMARY KEY, user_id TEXT NOT NULL, version INTEGER NOT NULL, updated INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS android_class_tests (
                user_id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                expires REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS push_subscriptions (
                endpoint TEXT PRIMARY KEY,
                subscription_json TEXT NOT NULL,
                member_name TEXT DEFAULT '',
                user_id TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS task_completions (
                user_id TEXT NOT NULL,
                task_external_id TEXT NOT NULL,
                done_at TEXT NOT NULL,
                PRIMARY KEY (user_id, task_external_id)
            );

            CREATE TABLE IF NOT EXISTS class_settings (
                id INTEGER PRIMARY KEY CHECK(id=1),
                paused INTEGER NOT NULL DEFAULT 0,
                resume_on TEXT NOT NULL DEFAULT '',
                links TEXT NOT NULL DEFAULT '{}'
            );
            INSERT OR IGNORE INTO class_settings (id) VALUES (1);

            CREATE TABLE IF NOT EXISTS class_reminder_log (
                reminder_key TEXT PRIMARY KEY,
                sent_at TEXT NOT NULL
            );
            """)

        original = blocks.initialize(conn)
        courses.initialize(conn)

        if "class_alerts" not in {r["name"] for r in conn.execute("PRAGMA table_info(android_devices)")}:
            conn.execute("ALTER TABLE android_devices ADD COLUMN class_alerts INTEGER NOT NULL DEFAULT 0")

        # Existing check marks mean done, never evidence of an official submission.
        if "state" not in {r["name"] for r in conn.execute("PRAGMA table_info(task_completions)")}:
            conn.execute("ALTER TABLE task_completions ADD COLUMN state TEXT NOT NULL DEFAULT 'done'")

        push_cols = [r["name"] for r in conn.execute("PRAGMA table_info(push_subscriptions)").fetchall()]
        if "user_id" not in push_cols:
            conn.execute("ALTER TABLE push_subscriptions ADD COLUMN user_id TEXT DEFAULT ''")

        user_cols = [r["name"] for r in conn.execute("PRAGMA table_info(users)").fetchall()]
        if "is_banned" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN is_banned INTEGER NOT NULL DEFAULT 0")
        if "ban_reason" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN ban_reason TEXT DEFAULT ''")
        if "session_version" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 1")

        for column, definition in (
            ("role", "TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student','admin'))"),
            ("reset_token_hash", "TEXT"),
            ("reset_expires_at", "TEXT"),
        ):
            if column not in user_cols:
                conn.execute(f"ALTER TABLE users ADD COLUMN {column} {definition}")
        if "user_id" not in {r["name"] for r in conn.execute("PRAGMA table_info(attempts)")}:
            conn.execute("ALTER TABLE attempts ADD COLUMN user_id TEXT REFERENCES users(id)")
        conn.execute("CREATE INDEX IF NOT EXISTS attempts_user ON attempts(user_id)")

        if "kind" not in {r["name"] for r in conn.execute("PRAGMA table_info(questions)")}:
            conn.execute("ALTER TABLE questions ADD COLUMN kind TEXT NOT NULL DEFAULT 'choice'")
        if "term" not in {r["name"] for r in conn.execute("PRAGMA table_info(modules)")}:
            conn.execute("ALTER TABLE modules ADD COLUMN term TEXT NOT NULL DEFAULT ''")
        for column in ("note_text", "note_author"):
            if column not in {r["name"] for r in conn.execute("PRAGMA table_info(modules)")}:
                conn.execute(f"ALTER TABLE modules ADD COLUMN {column} TEXT")

        cols = [r["name"] for r in conn.execute("PRAGMA table_info(tasks)").fetchall()]
        for col_name in ("content_hash", "source_url", "posted_at"):
            if col_name not in cols:
                conn.execute(f"ALTER TABLE tasks ADD COLUMN {col_name} TEXT DEFAULT ''")

        rows = conn.execute(
            "SELECT external_id, kind, title, course_code, due_at, body, source_url, posted_at FROM tasks"
        ).fetchall()
        for r in rows:
            if r["title"].strip().lower() in PLACEHOLDER_TITLES or (
                not r["source_url"] and "|" in r["external_id"]
            ):
                new_kind, new_title, new_course, new_url, new_posted = (
                    parse_task_metadata(
                        r["external_id"],
                        r["kind"],
                        r["title"],
                        r["course_code"],
                        r["source_url"],
                        r["posted_at"],
                    )
                )
                if (new_kind, new_title, new_course, new_url, new_posted) != (
                    r["kind"],
                    r["title"],
                    r["course_code"],
                    r["source_url"],
                    r["posted_at"],
                ):
                    new_hash = hashlib.sha256(
                        f"{new_kind}|{new_title}|{r['due_at']}|{r['body']}".encode(
                            "utf-8"
                        )
                    ).hexdigest()
                    conn.execute(
                        """
                        UPDATE tasks
                        SET kind = ?, title = ?, course_code = ?, source_url = ?, posted_at = ?, content_hash = ?
                        WHERE external_id = ?
                        """,
                        (
                            new_kind,
                            new_title,
                            new_course,
                            new_url,
                            new_posted,
                            new_hash,
                            r["external_id"],
                        ),
                    )

        _dedupe_tasks_and_quizzes(conn)
        seed_quizzes_from_files(conn)
        if original:
            original_block.upgrade(conn)


def _extract_course_code(data: dict, fallback_stem: str) -> str:
    direct = str(data.get("course_code") or "").strip()
    if direct:
        return direct

    course_val = data.get("course")
    if isinstance(course_val, dict):
        code = str(course_val.get("code") or "").strip()
        if code:
            return re.sub(r"\s+", " ", code).upper()
        course_str = str(course_val.get("title") or "").strip()
    else:
        course_str = str(course_val or "").strip()

    if course_str:
        head = course_str.split("-", 1)[0].strip()
        match = re.match(r"^([A-Za-z]{2,}\s*\d+[A-Za-z0-9]*)", head)
        if match:
            return re.sub(r"\s+", " ", match.group(1)).upper()
        if head:
            return head
    return re.sub(r"[^A-Za-z0-9]+", " ", fallback_stem).strip().upper() or "GEN"


def _upsert_quiz_questions(conn, qid, title, course_code, created_by, questions, ts):
    conn.execute(
        """
        INSERT INTO quizzes (id, title, course_code, source, created_by, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            course_code = excluded.course_code
        """,
        (qid, title, course_code, "bot", created_by, ts),
    )

    answer_pool = [
        str(item.get("answer") or "").strip()
        for item in questions
        if str(item.get("answer") or "").strip()
    ]

    for q in questions:
        prompt = str(q.get("question") or q.get("prompt") or "").strip()
        if not prompt:
            continue

        raw_options = q.get("options")
        if isinstance(raw_options, list) and len(raw_options) >= 2:
            options = [str(o).strip() for o in raw_options if str(o).strip()]
            if len(options) < 2:
                continue
            try:
                correct_idx = int(q.get("correctIndex", q.get("correct_index", 0)))
            except (TypeError, ValueError):
                continue
            if correct_idx < 0 or correct_idx >= len(options):
                continue
            explanation = str(q.get("explanation") or "").strip()
        else:
            answer = str(q.get("answer") or "").strip()
            if not answer:
                continue
            distractors = [a for a in answer_pool if a != answer][:3]
            options = [answer] + distractors
            if len(options) < 2:
                options.append("Review module notes")
            correct_idx = 0
            explanation = f"Model answer: {answer}"

        q_row_id = f"{qid}-{q.get('id') or uuid.uuid4()}"
        conn.execute(
            """
            INSERT OR IGNORE INTO questions
            (id, quiz_id, prompt, options_json, correct_index, explanation)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                q_row_id,
                qid,
                prompt,
                json.dumps(options, ensure_ascii=False),
                correct_idx,
                explanation,
            ),
        )

def seed_quizzes_from_files(conn):
    if not SEED_QUIZZES_DIR.exists():
        return

    current_files = {p.name: p for p in sorted(SEED_QUIZZES_DIR.glob("*.json"))}

    # Optional: remove bot quizzes from deleted seed files
    manifest_rows = conn.execute(
        "SELECT filename, sha256, course_code, quiz_ids_json FROM seed_files"
    ).fetchall()
    manifest_map = {r["filename"]: r for r in manifest_rows}

    for old_name, row in manifest_map.items():
        if old_name not in current_files:
            try:
                old_ids = json.loads(row["quiz_ids_json"] or "[]")
            except Exception:
                old_ids = []
            _delete_seeded_quiz_ids(conn, old_ids)
            conn.execute("DELETE FROM seed_files WHERE filename = ?", (old_name,))

    for filename, json_path in current_files.items():
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("Skipping invalid seed quiz file %s: %s", json_path.name, exc)
            continue

        modules = data.get("modules")
        if not isinstance(modules, list):
            continue

        digest = _file_sha256(json_path)
        course_code = _extract_course_code(data, json_path.stem)
        prev = manifest_map.get(filename)

        if prev and prev["sha256"] == digest:
            continue

        # 1. Delete previous quizzes from this same filename
        if prev:
            try:
                prev_ids = json.loads(prev["quiz_ids_json"] or "[]")
            except Exception:
                prev_ids = []
            _delete_seeded_quiz_ids(conn, prev_ids)

        # 2. First-time migration safety: clear stale bot quizzes for this course_code
        #    (e.g., upgrading from v2 -> v3 before seed_files has history)
        stale_course_quizzes = conn.execute(
            "SELECT id FROM quizzes WHERE UPPER(course_code) = UPPER(?) AND source = 'bot'",
            (course_code,),
        ).fetchall()
        _delete_seeded_quiz_ids(conn, [r["id"] for r in stale_course_quizzes])

        prefix = re.sub(r"[^a-z0-9]+", "", course_code.lower()) or json_path.stem.lower()
        ts = now_iso()
        seeded_quiz_ids = []

        for mod in modules:
            mod_id = mod.get("moduleId", mod.get("module", ""))
            mod_title = str(mod.get("title") or "").strip()
            lessons = mod.get("lessons")

            if isinstance(lessons, list) and lessons:
                for lesson in lessons:
                    lesson_id = str(lesson.get("lessonId") or "").strip()
                    lesson_title = str(lesson.get("title") or "").strip()
                    questions = lesson.get("questions") or []
                    if not lesson_id or not lesson_title or not questions:
                        continue
                    qid = f"{prefix}-{lesson_id}"
                    full_title = f"M{mod_id} · {lesson_title}" if mod_id != "" else lesson_title
                    _upsert_quiz_questions(conn, qid, full_title, course_code, "2BYTE quiz bank", questions, ts)
                    seeded_quiz_ids.append(qid)
            else:
                questions = mod.get("questions") or []
                if not questions or mod_id == "":
                    continue
                qid = f"{prefix}-m{mod_id}"
                full_title = f"M{mod_id} · {mod_title}" if mod_title else f"Module {mod_id}"
                _upsert_quiz_questions(conn, qid, full_title, course_code, "2BYTE reviewer bank", questions, ts)
                seeded_quiz_ids.append(qid)

        conn.execute(
            """
            INSERT INTO seed_files (filename, sha256, course_code, quiz_ids_json, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(filename) DO UPDATE SET
                sha256 = excluded.sha256,
                course_code = excluded.course_code,
                quiz_ids_json = excluded.quiz_ids_json,
                updated_at = excluded.updated_at
            """,
            (filename, digest, course_code, json.dumps(seeded_quiz_ids), ts),
        )


def _get_vapid_instance():
    raw_priv = str(VAPID_KEYS.get("private_pem") or "").strip().replace("\\n", "\n")
    if not raw_priv:
        return None
    if "BEGIN " in raw_priv:
        return Vapid.from_pem(raw_priv.encode("utf-8"))
    return Vapid.from_string(raw_priv)


def send_push_to_all_detailed(title, body, url="/", target_user_id="", *, tag="", expires_at=None, device_endpoint=None, exact_account=False, block_id=None):
    try:
        vapid_obj = _get_vapid_instance()
    except Exception as exc:
        logger.warning("Failed to load VAPID private key: %s", exc)
        return {"sent": 0, "total": 0, "errors": [f"VAPID key error: {exc}"]}
    if vapid_obj is None:
        return {"sent": 0, "total": 0, "errors": ["VAPID private key is missing."]}

    with get_db() as conn:
        if block_id is not None:
            rows = conn.execute("""SELECT p.endpoint,p.subscription_json FROM push_subscriptions p
                JOIN ilearn_members m ON m.user_id=p.user_id JOIN users u ON u.id=m.user_id
                WHERE m.block_id=? AND u.is_banned=0""", (block_id,)).fetchall()
        elif device_endpoint is not None:
            # A test must never fall back to a display name or a broadcast.
            rows = conn.execute(
                "SELECT endpoint, subscription_json FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
                (target_user_id, device_endpoint),
            ).fetchall()
        elif target_user_id:
            rows = conn.execute(
                "SELECT endpoint, subscription_json FROM push_subscriptions WHERE user_id = ?",
                (target_user_id,),
            ).fetchall()
            if not rows and not exact_account:
                u = conn.execute(
                    "SELECT display_name, username FROM users WHERE id = ?",
                    (target_user_id,),
                ).fetchone()
                if u:
                    names = {
                        str(u["display_name"] or "").strip().lower(),
                        str(u["username"] or "").strip().lower(),
                    } - {""}
                    if names:
                        placeholders = ",".join("?" for _ in names)
                        rows = conn.execute(
                            f"SELECT endpoint, subscription_json FROM push_subscriptions WHERE LOWER(TRIM(member_name)) IN ({placeholders})",
                            tuple(names),
                        ).fetchall()
        else:
            rows = conn.execute(
                "SELECT endpoint, subscription_json FROM push_subscriptions"
            ).fetchall()
    total = len(rows)
    if not rows:
        return {"sent": 0, "total": 0, "errors": []}

    payload = json.dumps({"title": title, "body": body, "url": url, "tag": tag,
                          "expiresAt": int(expires_at * 1000) if expires_at else None})
    subject = str(VAPID_KEYS.get("subject") or "mailto:admin@sd2b.app").strip()
    if not subject or subject.endswith(".local"):
        subject = "mailto:admin@sd2b.app"
    stale = []
    errors = []
    sent = 0
    for r in rows:
        try:
            ttl = int(expires_at - time.time()) if expires_at else 86400
            if ttl <= 0:
                break
            webpush(
                subscription_info=json.loads(r["subscription_json"]),
                data=payload,
                vapid_private_key=vapid_obj,
                vapid_claims={"sub": subject},
                headers={"Urgency": "high"},
                ttl=ttl,
                timeout=10,
            )
            sent += 1
        except WebPushException as exc:
            status = exc.response.status_code if exc.response is not None else None
            if status in (404, 410):
                stale.append(r["endpoint"])
                errors.append(f"Removed expired subscription (HTTP {status}).")
            else:
                msg = f"HTTP {status}: {str(exc)[:140]}" if status else str(exc)[:140]
                errors.append(msg)
                logger.warning(
                    "Push delivery failed for %s: %s", r["endpoint"][:48], msg
                )
        except Exception as exc:
            msg = str(exc)[:140]
            errors.append(msg)
            logger.warning("Push error for %s: %s", r["endpoint"][:48], msg)
    if stale:
        with get_db() as conn:
            conn.executemany(
                "DELETE FROM push_subscriptions WHERE endpoint = ?",
                [(e,) for e in stale],
            )
    return {"sent": sent, "total": total, "errors": errors[:5]}


def send_push_to_all(title, body, url="/"):
    result = send_push_to_all_detailed(title, body, url)
    return result["sent"]


@app.errorhandler(RequestEntityTooLarge)
def handle_file_too_large(_exc):
    return jsonify({"error": "File is too large (max 25 MB)."}), 413


@app.route("/")
def index():
    public_url = os.environ.get("PUBLIC_URL") or request.url_root
    return render_template("index.html", public_url=public_url.rstrip("/"))


@app.get("/downloads/2BYTE-1.0.0-preview.apk")
def android_preview():
    return send_from_directory(
        BASE_DIR / "static" / "android", "2BYTE-18.apk", as_attachment=True,
        mimetype="application/vnd.android.package-archive",
    )


@app.route("/favicon.ico")
def favicon():
    return send_from_directory("static", "icon-192.png", mimetype="image/png")


@app.route("/sw.js")
def service_worker():
    resp = send_from_directory("static", "sw.js", mimetype="application/javascript")
    resp.headers["Cache-Control"] = "no-cache"
    resp.headers["Service-Worker-Allowed"] = "/"
    return resp


@app.route("/modules/<path:file_name>")
def download_module(file_name):
    with get_db() as conn:
        note = conn.execute("SELECT note_text,block_id,course_code FROM modules WHERE file_name=?",
                            (file_name,)).fetchone()
        if not course_visible(conn,note):
            return "File unavailable",404
        if note["note_text"] is not None:
            return app.response_class(note["note_text"], mimetype="text/plain", headers={
                "Content-Disposition": f'attachment; filename="{file_name}"'
            })
    return send_from_directory(MODULES_DIR, file_name, as_attachment=True)


@app.route("/api/health")
def health():
    return jsonify({"status": "ok", "time": now_iso()})


def _detect_lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return "127.0.0.1"


@app.route("/api/lan-info", methods=["GET"])
def lan_info():
    ip = _detect_lan_ip()
    port = os.environ.get("PORT", "5000")
    is_local = request.host.startswith(
        ("127.0.0.1", "localhost", "192.168.", "10.", "172.")
    )
    join_url = (
        f"http://{ip}:{port}"
        if is_local and ip != "127.0.0.1"
        else request.host_url.rstrip("/")
    )
    return jsonify({"ip": ip, "port": port, "join_url": join_url, "is_local": is_local})


@app.route("/api/leaderboard", methods=["GET"])
def get_leaderboard():
    quiz_id = (request.args.get("quiz_id") or "").strip()
    with get_db() as conn:
        rows = conn.execute(
            """SELECT u.display_name AS member_name, u.username, u.id AS user_id,
                      COUNT(*) AS attempts_count, SUM(score) AS total_score,
                      SUM(total) AS total_questions, MAX(score) AS best_score,
                      MAX(submitted_at) AS last_played, MAX(score) AS best
               FROM attempts a JOIN users u ON u.id=a.user_id
               WHERE (?='' OR a.quiz_id=?) GROUP BY u.id""",
            (quiz_id, quiz_id),
        ).fetchall()

    board = []
    for r in rows:
        total_q = int(r["total_questions"] or 0)
        total_s = int(r["total_score"] or 0)
        attempts_cnt = int(r["attempts_count"] or 0)
        accuracy = round((total_s / total_q) * 100) if total_q > 0 else 0
        xp = (total_s * 100) + (attempts_cnt * 20)
        level = max(1, (xp // 500) + 1)
        board.append(
            {
                "member_name": r["member_name"],
                "username": r["username"], "user_id": r["user_id"],
                "attempts_count": attempts_cnt,
                "total_score": total_s,
                "total_questions": total_q,
                "best_score": int(r["best_score"] or 0),
                "accuracy": accuracy,
                "xp": xp,
                "level": level,
                "last_played": r["last_played"],
            }
        )
    board.sort(
        key=lambda x: (
            -x["xp"],
            -x["accuracy"],
            -x["total_score"],
            x["member_name"].lower(),
        )
    )
    return jsonify({"leaderboard": board[:5]})


def _cleanup_stale_rooms(now_ts):
    stale = [
        code for code, room in ARENA_ROOMS.items() if now_ts - room["updated_at"] > 7200
    ]
    for code in stale:
        ARENA_ROOMS.pop(code, None)


def _generate_room_code():
    for _ in range(50):
        code = "".join(secrets.choice(ARENA_ALPHABET) for _ in range(4))
        if code not in ARENA_ROOMS:
            return code
    return "".join(secrets.choice(ARENA_ALPHABET) for _ in range(5))


def _matches_answer(value, expected):
    def normalize(text):
        return " ".join(str(text).split()).casefold()
    return normalize(value) == normalize(expected)


def _parse_question(item):
    if not isinstance(item, dict):
        return None
    prompt = str(item.get("prompt") or item.get("question") or "").strip()
    explanation = str(item.get("explanation") or "").strip()
    kind = item.get("kind", "choice")
    if not prompt or kind not in ("choice", "boolean", "identification"):
        return None
    if kind == "identification":
        answer = str(item.get("answer") or "").strip()
        if not answer or len(answer) > 500:
            return None
        # Store the short answer in slot zero, never included in unanswered questions.
        return prompt, kind, json.dumps([answer]), 0, explanation
    options = ["True", "False"] if kind == "boolean" else item.get("options")
    if not isinstance(options, list) or len(options) < 2:
        return None
    options = [str(opt).strip() for opt in options]
    try:
        index = int(item.get("correct_index", item.get("correctIndex", 0)))
    except (TypeError, ValueError):
        return None
    if not all(options) or not 0 <= index < len(options):
        return None
    return prompt, kind, json.dumps(options, ensure_ascii=False), index, explanation


def _insert_questions(conn, qid, questions):
    conn.executemany(
        """INSERT INTO questions (id, quiz_id, prompt, kind, options_json, correct_index, explanation)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        [(str(uuid.uuid4()), qid, *q) for q in questions],
    )


def _load_quiz_for_arena(quiz_id):
    with get_db() as conn:
        q = conn.execute(
            "SELECT id, title, course_code, block_id FROM quizzes WHERE id = ?", (quiz_id,)
        ).fetchone()
        if not course_visible(conn,q):
            return None
        qs = conn.execute(
            "SELECT id, prompt, kind, options_json, correct_index, explanation FROM questions WHERE quiz_id = ?",
            (quiz_id,),
        ).fetchall()
    questions = [
        {
            "id": row["id"],
            "prompt": row["prompt"], "kind": row["kind"],
            "options": json.loads(row["options_json"]),
            "correct_index": int(row["correct_index"]),
            "explanation": row["explanation"] or "",
        }
        for row in qs
    ]
    if not questions:
        return None
    return {
        "id": q["id"],
        "title": q["title"],
        "course_code": q["course_code"],
        "questions": questions,
    }


def _record_arena_attempts(room):
    if room.get("attempts_recorded") or room.get("local_copy"):
        return
    room["attempts_recorded"] = True
    total_q = len(room["questions"])
    if total_q == 0:
        return
    ts = now_iso()
    with get_db() as conn:
        for p in room["players"].values():
            att_id = f"arena-{uuid.uuid4()}"
            conn.execute(
                """
                INSERT OR IGNORE INTO attempts
                (client_attempt_id, quiz_id, user_id, member_name, score, total, submitted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    att_id,
                    room["quiz_id"],
                    p["id"], p["name"],
                    int(p["correct_count"]),
                    total_q,
                    ts,
                ),
            )


def _serialize_room(room, viewer_id=""):
    now_ts = time.time()
    total_q = len(room["questions"])
    q_idx = room["question_index"]
    players_sorted = sorted(
        room["players"].values(),
        key=lambda p: (-p["points"], -p["correct_count"], p["joined_at"]),
    )

    if room["status"] == "playing" and room["question_started_at"]:
        elapsed = now_ts - room["question_started_at"]
        if elapsed >= room["question_seconds"]:
            room["status"] = "reveal"
            room["updated_at"] = now_ts

    current_question = None
    remaining = 0
    answered_count = 0
    viewer_answer = None

    if room["status"] in ("playing", "reveal") and 0 <= q_idx < total_q:
        q = room["questions"][q_idx]
        elapsed = max(0.0, now_ts - (room["question_started_at"] or now_ts))
        remaining = (
            max(0, int(round(room["question_seconds"] - elapsed)))
            if room["status"] == "playing"
            else 0
        )
        current_question = {
            "index": q_idx,
            "total": total_q,
            "prompt": q["prompt"],
            "kind": q["kind"],
            "options": [] if q["kind"] == "identification" else q["options"],
        }
        if room["status"] == "reveal":
            if q["kind"] == "identification":
                current_question["answer"] = q["options"][0]
            current_question["correct_index"] = q["correct_index"]
            current_question["explanation"] = q["explanation"]
        answered_count = sum(
            1 for p in room["players"].values() if q_idx in p["answers"]
        )
        if viewer_id and viewer_id in room["players"]:
            viewer_answer = room["players"][viewer_id]["answers"].get(q_idx)

    return {
        "code": room["code"],
        "status": room["status"],
        "quiz_id": room["quiz_id"],
        "quiz_title": room["quiz_title"],
        "course_code": room["course_code"],
        "host_id": room["host_id"],
        "is_host": viewer_id == room["host_id"],
        "question_index": q_idx,
        "total_questions": total_q,
        "question_seconds": room["question_seconds"],
        "remaining_seconds": remaining,
        "answered_count": answered_count,
        "player_count": len(room["players"]),
        "current_question": current_question,
        "viewer_answer": viewer_answer,
        "players": [
            {
                "id": p["id"],
                "name": p["name"], "username": p["username"],
                "points": p["points"],
                "correct_count": p["correct_count"],
                "streak": p["streak"],
                "is_host": p["id"] == room["host_id"],
                "answered_current": (
                    q_idx in p["answers"]
                    if room["status"] in ("playing", "reveal")
                    else False
                ),
            }
            for p in players_sorted
        ],
    }


@app.get("/api/arena/activity")
def arena_activity():
    classmates = [{"username": u["username"], "display_name": u["display_name"]}
                  for u in _get_online_snapshot() if u["id"] != g.user["id"]]
    with ARENA_LOCK:
        _cleanup_stale_rooms(time.time())
        lobbies = [
            {"code": r["code"], "title": r["quiz_title"], "count": len(r["players"]),
             "host": r["players"][r["host_id"]]["username"]}
            for r in ARENA_ROOMS.values()
            if r["block_id"] == g.user["block_id"] and r["status"] == "lobby" and len(r["players"]) < 40
            and time.time() - r["updated_at"] < 90
        ]
    return jsonify(classmates=classmates, lobbies=lobbies)


def _scanned_room_quiz(copy):
    """Validate a private room deck without publishing it to the block's library."""
    if not isinstance(copy, dict) or not g.user["block_id"]:
        return None
    title, course, rows = (copy.get(key) for key in ("title","course_code","questions"))
    if not (isinstance(title,str) and title.strip() and len(title)<=400 and
            isinstance(course,str) and isinstance(rows,list) and 1<=len(rows)<=250):
        return None
    course = courses.normalize(course)
    with get_db() as conn:
        if course not in {s["code"] for s in courses.catalogue(conn,g.user["block_id"])}:
            return None
    questions = []
    for row in rows:
        if not isinstance(row,dict) or row.get("kind") not in ("multiple_choice","identification"):
            return None
        short = row["kind"]=="identification"
        if not short:
            options = row.get("options")
            if not (isinstance(options,list) and 2<=len(options)<=6 and
                    all(isinstance(o,str) and len(o)<=1000 for o in options) and
                    type(row.get("correct_index")) is int):
                return None
        elif not isinstance(row.get("answer"),str):
            return None
        parsed = _parse_question(dict(row,kind="identification" if short else "choice"))
        if not parsed or len(parsed[0])>4000 or len(parsed[4])>4000:
            return None
        prompt,kind,options,index,explanation = parsed
        questions.append(dict(prompt=prompt,kind=kind,options=json.loads(options),
                              correct_index=index,explanation=explanation))
    return dict(id="qr-"+uuid.uuid4().hex,title=title,course_code=course,questions=questions)


@app.route("/api/arena/create", methods=["POST"])
def arena_create():
    data = get_json_body()
    quiz_id = str(data.get("quiz_id") or "").strip()
    host_name = g.user["display_name"]
    host_id = g.user["id"]
    scanned = "copy" in data
    if scanned:
        limited = _check_rate_limit("scan-room-"+host_id, 10, 60)
        if limited:
            return limited
        quiz = _scanned_room_quiz(data["copy"])
        if not quiz:
            return jsonify(error="Check the scanned quiz and its subject in your current block."),400
    else:
        quiz = _load_quiz_for_arena(quiz_id)
    if not quiz:
        return jsonify({"error": "Quiz not found or has no questions."}), 404

    now_ts = time.time()
    with ARENA_LOCK:
        _cleanup_stale_rooms(now_ts)
        code = _generate_room_code()
        room = {
            "code": code,
            "status": "lobby",
            "quiz_id": quiz["id"],
            "quiz_title": quiz["title"],
            "local_copy": scanned,
            "block_id": g.user["block_id"],
            "course_code": quiz["course_code"],
            "questions": quiz["questions"],
            "host_id": host_id,
            "question_index": 0,
            "question_seconds": ARENA_QUESTION_SECONDS,
            "question_started_at": None,
            "attempts_recorded": False,
            "created_at": now_ts,
            "updated_at": now_ts,
            "players": {
                host_id: {
                    "id": host_id,
                    "name": host_name, "username": g.user["username"],
                    "points": 0,
                    "correct_count": 0,
                    "streak": 0,
                    "answers": {},
                    "joined_at": now_ts,
                }
            },
        }
        ARENA_ROOMS[code] = room
        return jsonify({"room": _serialize_room(room, host_id), "player_id": host_id})


@app.route("/api/arena/join", methods=["POST"])
def arena_join():
    data = get_json_body()
    code = str(data.get("code") or "").strip().upper()
    player_name = g.user["display_name"]
    player_id = g.user["id"]

    now_ts = time.time()
    with ARENA_LOCK:
        _cleanup_stale_rooms(now_ts)
        room = ARENA_ROOMS.get(code)
        if room and room["block_id"] != g.user["block_id"]:
            room = None
        if not room:
            return jsonify({"error": "Room not found. Check the 4-letter code."}), 404
        if player_id not in room["players"]:
            if room["status"] != "lobby":
                return jsonify({"error": "Match already started in this room."}), 409
            if len(room["players"]) >= 40:
                return jsonify({"error": "Room is full."}), 409
            room["players"][player_id] = {
                "id": player_id,
                "name": player_name, "username": g.user["username"],
                "points": 0,
                "correct_count": 0,
                "streak": 0,
                "answers": {},
                "joined_at": now_ts,
            }
        else:
            room["players"][player_id]["name"] = player_name
        room["updated_at"] = now_ts
        return jsonify(
            {"room": _serialize_room(room, player_id), "player_id": player_id}
        )


@app.route("/api/arena/<code>", methods=["GET"])
def arena_state(code):
    code = code.strip().upper()
    viewer_id = g.user["id"]
    with ARENA_LOCK:
        room = ARENA_ROOMS.get(code)
        if room and room["block_id"] != g.user["block_id"]:
            room = None
        if not room:
            return jsonify({"error": "Room expired or not found."}), 404
        if viewer_id not in room["players"]:
            return jsonify(error="Join this room first."), 403
        if room["host_id"] == viewer_id and room["status"] == "lobby":
            room["updated_at"] = time.time()
        return jsonify({"room": _serialize_room(room, viewer_id)})


@app.route("/api/arena/<code>/start", methods=["POST"])
def arena_start(code):
    code = code.strip().upper()
    player_id = g.user["id"]
    now_ts = time.time()
    with ARENA_LOCK:
        room = ARENA_ROOMS.get(code)
        if room and room["block_id"] != g.user["block_id"]:
            room = None
        if not room:
            return jsonify({"error": "Room not found."}), 404
        if room["host_id"] != player_id:
            return jsonify({"error": "Only the host can start the match."}), 403
        room["status"] = "playing"
        room["question_index"] = 0
        room["question_started_at"] = now_ts
        room["attempts_recorded"] = False
        room["updated_at"] = now_ts
        for p in room["players"].values():
            p["points"] = 0
            p["correct_count"] = 0
            p["streak"] = 0
            p["answers"] = {}
        return jsonify({"room": _serialize_room(room, player_id)})


@app.route("/api/arena/<code>/answer", methods=["POST"])
def arena_answer(code):
    code = code.strip().upper()
    data = get_json_body()
    player_id = g.user["id"]
    try:
        choice_idx = int(data.get("choice_index", -1))
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid choice."}), 400

    now_ts = time.time()
    with ARENA_LOCK:
        room = ARENA_ROOMS.get(code)
        if room and room["block_id"] != g.user["block_id"]:
            room = None
        if not room:
            return jsonify({"error": "Room not found."}), 404
        player = room["players"].get(player_id)
        if not player:
            return jsonify({"error": "Player not in room."}), 404
        if room["status"] != "playing":
            return jsonify({"room": _serialize_room(room, player_id)})

        q_idx = room["question_index"]
        if q_idx in player["answers"]:
            return jsonify({"room": _serialize_room(room, player_id)})

        q = room["questions"][q_idx]
        elapsed = max(0.0, now_ts - (room["question_started_at"] or now_ts))
        if elapsed >= room["question_seconds"]:
            return jsonify(room=_serialize_room(room, player_id))
        if q["kind"] == "identification":
            is_correct = _matches_answer(data.get("answer", ""), q["options"][0])
        else:
            if not 0 <= choice_idx < len(q["options"]):
                return jsonify(error="Invalid choice."), 400
            is_correct = choice_idx == q["correct_index"]
        points_earned = 0
        if is_correct:
            speed_ratio = max(0.0, 1.0 - (elapsed / room["question_seconds"]))
            speed_bonus = int(round(speed_ratio * 50))
            streak_bonus = min(60, player["streak"] * 15)
            points_earned = 100 + speed_bonus + streak_bonus
            player["points"] += points_earned
            player["correct_count"] += 1
            player["streak"] += 1
        else:
            player["streak"] = 0

        player["answers"][q_idx] = {
            "choice_index": choice_idx,
            "is_correct": is_correct,
            "points_earned": points_earned,
        }
        room["updated_at"] = now_ts

        if all(q_idx in p["answers"] for p in room["players"].values()):
            room["status"] = "reveal"

        return jsonify({"room": _serialize_room(room, player_id)})


@app.route("/api/arena/<code>/next", methods=["POST"])
def arena_next(code):
    code = code.strip().upper()
    player_id = g.user["id"]
    now_ts = time.time()
    with ARENA_LOCK:
        room = ARENA_ROOMS.get(code)
        if room and room["block_id"] != g.user["block_id"]:
            room = None
        if not room:
            return jsonify({"error": "Room not found."}), 404
        if room["host_id"] != player_id:
            return jsonify({"error": "Only the host can advance."}), 403
        if room["status"] != "reveal":
            return jsonify(error="Wait for the reveal."), 409
        next_idx = room["question_index"] + 1
        if next_idx >= len(room["questions"]):
            room["status"] = "finished"
            room["updated_at"] = now_ts
            _record_arena_attempts(room)
        else:
            room["question_index"] = next_idx
            room["status"] = "playing"
            room["question_started_at"] = now_ts
            room["updated_at"] = now_ts
        return jsonify({"room": _serialize_room(room, player_id)})


@app.route("/api/arena/<code>/leave", methods=["POST"])
def arena_leave(code):
    code = code.strip().upper()
    player_id = g.user["id"]
    with ARENA_LOCK:
        room = ARENA_ROOMS.get(code)
        if room and room["block_id"] != g.user["block_id"]:
            room = None
        if room:
            room["players"].pop(player_id, None)
            if not room["players"]:
                ARENA_ROOMS.pop(code, None)
            elif room["host_id"] == player_id:
                room["host_id"] = next(iter(room["players"].keys()))
    return jsonify({"status": "left"})


@app.get("/api/admin/panel")
def admin_panel():
    return render_template("admin.html", super_admin=g.user["role"]=="super_admin")


@app.get("/api/admin/panel.js")
def admin_script():
    return send_from_directory(BASE_DIR / "templates", "admin.js", mimetype="application/javascript")


@app.post("/api/admin/users/<user_id>/reset")
def issue_reset(user_id):
    code = secrets.token_urlsafe(18)
    expires = (datetime.now(timezone.utc) + timedelta(minutes=15)).isoformat()
    with get_db() as conn:
        changed = conn.execute(
            "UPDATE users SET reset_token_hash=?, reset_expires_at=? WHERE id=? AND role='student'",
            (hashlib.sha256(code.encode()).hexdigest(), expires, user_id),
        )
        if not changed.rowcount:
            return jsonify(error="Select a student account."), 400
    return jsonify(code=code, expires_at=expires)


@app.post("/api/auth/reset")
def complete_reset():
    limited = _check_rate_limit("reset", 8, 300)
    if limited:
        return limited
    data = get_json_body()
    code = str(data.get("code") or "").strip()
    password = str(data.get("password") or "")
    if not code or len(code) > 64:
        return jsonify(error="Invalid reset code."), 400
    if not 6 <= len(password) <= 128:
        return jsonify(error="Use 6–128 characters for your password."), 400
    with get_db() as conn:
        changed = conn.execute(
            """UPDATE users SET password_hash=?, reset_token_hash=NULL, reset_expires_at=NULL,
               session_version=session_version+1 WHERE username=? AND reset_token_hash=?
               AND reset_expires_at>? AND role='student'""",
            (generate_password_hash(password), str(data.get("username") or "").strip(),
             hashlib.sha256(code.encode()).hexdigest(), now_iso()),
        )
        if not changed.rowcount:
            return jsonify(error="Invalid or expired reset code."), 400
    session.clear()
    return jsonify(status="ok")


@app.route("/api/admin/stats", methods=["GET"])
def admin_stats():
    with get_db() as conn:
        counts = {
            table: conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in (
                "members",
                "push_subscriptions",
                "schedule",
                "modules",
                "quizzes",
                "attempts",
            )
        }
        members = [
            dict(r)
            for r in conn.execute(
                "SELECT id, display_name, created_at FROM members ORDER BY created_at DESC LIMIT 200"
            ).fetchall()
        ]
        online_list = _get_online_snapshot()
        online_by_id = {p["id"]: p for p in online_list}
        users = []
        for r in conn.execute(
            """SELECT u.id,u.username,u.display_name,u.is_banned,u.ban_reason,u.created_at,
                      CASE WHEN u.role='admin' THEN 'super_admin'
                           WHEN m.is_admin=1 THEN 'block_admin' ELSE 'student' END AS role,
                      b.name AS block_name
               FROM users u LEFT JOIN ilearn_members m ON u.id=m.user_id
               LEFT JOIN ilearn_blocks b ON b.id=m.block_id ORDER BY u.created_at DESC LIMIT 200"""
        ).fetchall():
            u = dict(r)
            pres = online_by_id.get(u["id"])
            u["is_online"] = bool(pres)
            u["activity"] = pres["activity"] if pres else ""
            u["last_seen"] = pres["last_seen"] if pres else ""
            users.append(u)
        counts["online"] = len(online_list)
        messages = [
            dict(r)
            for r in conn.execute(
                "SELECT id, target_user_id, title, body, created_at,block_id FROM admin_messages ORDER BY created_at DESC LIMIT 30"
            ).fetchall()
        ]
    return jsonify({"counts": counts, "members": members, "users": users, "messages": messages, "online": online_list})


@app.route("/api/presence", methods=["GET"])
def get_presence():
    online = _get_online_snapshot()
    return jsonify({"online": online, "count": len(online)})


@app.route("/api/presence", methods=["POST"])
def update_presence():
    user = g.user
    data = get_json_body()
    activity = str(data.get("activity") or "Browsing Hub")
    _set_user_presence(user, activity)
    if data.get("android_reminders") is True:
        # Read-only so every signed-in phone can receive the same short-lived test.
        with get_db() as conn:
            row = conn.execute(
                "SELECT payload FROM android_class_tests WHERE user_id=? AND expires>?",
                (user["id"], time.time()),
            ).fetchone()
        return jsonify(status="ok", reminder=json.loads(row["payload"]) if row else None)
    return jsonify({"status": "ok"})


@app.route("/api/admin/users/<user_id>/kick", methods=["POST"])
def admin_kick_user(user_id):
    with get_db() as conn:
        cur = conn.execute(
            "UPDATE users SET session_version = session_version + 1 WHERE id = ?",
            (user_id,),
        )
    if cur.rowcount == 0:
        return jsonify({"error": "User not found."}), 404
    _clear_user_presence(user_id)
    return jsonify({"status": "kicked"})


@app.route("/api/admin/users/<user_id>/ban", methods=["POST"])
def admin_ban_user(user_id):
    data = get_json_body()
    reason = str(data.get("reason") or "").strip()[:200]
    with get_db() as conn:
        cur = conn.execute(
            "UPDATE users SET is_banned = 1, ban_reason = ?, session_version = session_version + 1 WHERE id = ?",
            (reason, user_id),
        )
        admin = conn.execute("SELECT block_id FROM ilearn_members WHERE user_id=? AND is_admin=1", (user_id,)).fetchone()
        if admin:
            blocks.revoke(conn,admin["block_id"])
            conn.execute("UPDATE ilearn_members SET is_admin=0 WHERE user_id=?", (user_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "User not found."}), 404
    _clear_user_presence(user_id)
    return jsonify({"status": "banned"})


@app.route("/api/admin/users/<user_id>/unban", methods=["POST"])
def admin_unban_user(user_id):
    with get_db() as conn:
        cur = conn.execute(
            "UPDATE users SET is_banned = 0, ban_reason = '' WHERE id = ?",
            (user_id,),
        )
    if cur.rowcount == 0:
        return jsonify({"error": "User not found."}), 404
    return jsonify({"status": "unbanned"})


@app.route("/api/admin/messages", methods=["POST"])
def admin_send_message():
    data = get_json_body()
    target_user_id = str(data.get("target_user_id") or "").strip()
    title = str(data.get("title") or "Message from Admin").strip()[:120]
    body = str(data.get("body") or "").strip()[:1000]
    if not body:
        return jsonify({"error": "Message body is required."}), 400
    msg_id = str(uuid.uuid4())
    ts = now_iso()
    with get_db() as conn:
        conn.execute(
            "INSERT INTO admin_messages (id, target_user_id, title, body, created_at) VALUES (?, ?, ?, ?, ?)",
            (msg_id, target_user_id, title, body, ts),
        )
    android = wake_android(target_user_id)
    push_result = {"sent": 0, "total": 0, "errors": []}
    try:
        push_result = send_push_to_all_detailed(
            title, body[:180], "/", target_user_id=target_user_id
        )
    except Exception as exc:
        push_result["errors"] = [str(exc)[:140]]
    return jsonify(
        {
            "status": "sent",
            "android": android,
            "push_sent": push_result["sent"],
            "push_total": push_result["total"],
            "push_errors": push_result["errors"],
            "message": {
                "id": msg_id,
                "target_user_id": target_user_id,
                "title": title,
                "body": body,
                "created_at": ts,
            },
        }
    )


@app.route("/api/admin/quizzes/import", methods=["POST"])
def admin_import_quizzes():
    data = request.get_json(silent=True)
    if not data:
        return jsonify({"error": "Invalid JSON payload."}), 400

    quizzes_to_import = []
    if isinstance(data, list):
        quizzes_to_import = data
    elif isinstance(data, dict) and isinstance(data.get("modules"), list):
        course_info = data.get("course") if isinstance(data.get("course"), dict) else {}
        course_code = str(course_info.get("code") or data.get("course_code") or "General").strip()
        for mod in data.get("modules", []):
            if not isinstance(mod, dict):
                continue
            if mod.get("questions"):
                quizzes_to_import.append({**mod, "course_code": course_code,
                                          "title": mod.get("title") or f"Module {mod.get('module', '')}"})
            mod_label = str(mod.get("module") or mod.get("title") or "").strip()
            for lesson in mod.get("lessons") or []:
                if not isinstance(lesson, dict):
                    continue
                l_title = str(lesson.get("title") or "Lesson Quiz").strip()
                full_title = f"{mod_label} · {l_title}".strip(" ·") if mod_label else l_title
                quizzes_to_import.append(
                    {
                        "id": lesson.get("id") or "",
                        "course_code": course_code,
                        "title": full_title,
                        "questions": lesson.get("questions") or [],
                    }
                )
    elif isinstance(data, dict) and isinstance(data.get("questions"), list):
        quizzes_to_import = [data]
    else:
        return jsonify({"error": "Unrecognized quiz JSON format."}), 400

    imported_q = 0
    imported_qs = 0
    ts = now_iso()
    with get_db() as conn:
        for q in quizzes_to_import:
            if not isinstance(q, dict):
                continue
            title = str(q.get("title") or "").strip()[:140]
            course_code = str(q.get("course_code") or q.get("course") or "General").strip()[:40]
            questions = q.get("questions") or []
            if not title or not isinstance(questions, list) or not questions:
                continue
            parsed = []
            for item in questions:
                if isinstance(item, dict) and item.get("answer") and not item.get("options"):
                    item = {**item, "kind": "identification"}
                parsed.append(_parse_question(item))
            if not all(parsed):
                continue
            qid = str(q.get("id") or "").strip() or f"admin-{uuid.uuid4().hex[:10]}"
            conn.execute(
                """
                INSERT INTO quizzes (id, title, course_code, source, created_by, updated_at)
                VALUES (?, ?, ?, 'bot', 'Admin', ?)
                ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    course_code = excluded.course_code,
                    updated_at = excluded.updated_at
                """,
                (qid, title, course_code, ts),
            )
            conn.execute("DELETE FROM questions WHERE quiz_id = ?", (qid,))
            _insert_questions(conn, qid, parsed)
            imported_qs += len(parsed)
            imported_q += 1
        _dedupe_tasks_and_quizzes(conn)

    if imported_q == 0:
        return jsonify({"error": "No valid quizzes found in JSON."}), 400
    return jsonify(
        {
            "status": "ok",
            "imported_quizzes": imported_q,
            "imported_questions": imported_qs,
        }
    )


@app.route("/api/admin/push/test", methods=["POST"])
def admin_test_push():
    data = get_json_body()
    endpoint = data.get("endpoint")
    target = g.user["id"]
    direct = data.get("android_device") is True
    if direct and ("endpoint" in data or "target_user_id" in data):
        return jsonify(error="Choose one destination."), 400
    if "target_user_id" in data:
        target = data["target_user_id"]
        if "endpoint" in data or not isinstance(target, str) or not target.strip():
            return jsonify(error="Choose one account."), 400
        with get_db() as conn:
            if not conn.execute("SELECT 1 FROM users WHERE id=? AND is_banned=0", (target,)).fetchone():
                return jsonify(error="This account is unavailable."), 404
    elif not direct and (not isinstance(endpoint, str) or not endpoint.strip()):
        return jsonify(error="Enable push alerts on this device first."), 400
    with get_db() as conn:
        bid = block_for(conn,target)
        if not bid or bid!=block_for(conn,g.user["id"]):
            return jsonify(error="Choose someone in your current block."),400
        settings = class_settings(conn,bid=bid)
    lesson = next((s for s in settings["lessons"] if s["course_code"] == data.get("course")
                   and s["day_of_week"] == data.get("day") and s["id"]==data.get("lesson_id",s["id"])), None)
    phase = data.get("phase")
    if not lesson or phase not in ("early", "live") or (phase == "live" and lesson["room"] != "OL"):
        return jsonify(error="Choose a valid class and reminder time."), 400
    diff = 0 if phase == "live" else CLASS_REMINDER_LEAD_MINUTES
    title, body, url = class_notification(lesson, diff, settings)
    expires = time.time() + (300 if direct else 3600)
    if direct or endpoint is None:
        reminder = dict(id=uuid.uuid4().hex, owner=target, title="Test · " + title, body=body,
                        expires=int(expires), meet=settings["links"].get(lesson["course_code"]) if url != "/" else None)
        if direct:
            return jsonify(status="ok", reminder=reminder)
        # Mirror the single class-test notification tag. Newer tests supersede older ones.
        with get_db() as conn:
            conn.execute("DELETE FROM android_class_tests WHERE expires<=?", (time.time(),))
            conn.execute("INSERT OR REPLACE INTO android_class_tests VALUES(?,?,?)",
                         (target, json.dumps(reminder), expires))
    if url != "/":
        url += "?test=" + test_links.dumps([target, lesson["course_code"]])
    result = send_push_to_all_detailed(
        "Test · " + title, body, url, target_user_id=target, device_endpoint=endpoint, exact_account=True,
        tag="class-test", expires_at=time.time() + 300,
    )
    if endpoint is None:
        return jsonify(status="ok", sent=result["sent"], total=result["total"],
                       android_queued=True, android=wake_android(target), browser_error=bool(result["errors"]))
    if not result["sent"]:
        if result["errors"]:
            return jsonify(error="Push failed. Check push setup and try again."), 502
        return jsonify(error="Enable push alerts on this device first." if endpoint else
                       "That account has no devices with push alerts enabled."), 409
    return jsonify(status="ok", sent=result["sent"], total=result["total"])


@app.route("/api/admin/messages/<msg_id>", methods=["DELETE"])
def admin_delete_message(msg_id):
    with get_db() as conn:
        cur = conn.execute("DELETE FROM admin_messages WHERE id = ?", (msg_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Message not found."}), 404
    return jsonify({"status": "deleted"})


@app.route("/api/messages", methods=["GET"])
def get_user_messages():
    user_id = g.user["id"]
    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT id, target_user_id, title, body, created_at, block_id
            FROM admin_messages
            WHERE (target_user_id = '' OR target_user_id = ?)
            AND (block_id IS NULL OR block_id IN (SELECT block_id FROM ilearn_members WHERE user_id=?))
            ORDER BY created_at DESC
            LIMIT 20
            """,
            (user_id,user_id),
        ).fetchall()
    return jsonify({"owner_id": user_id, "messages": [dict(r) for r in rows]})


@app.post("/api/admin/modules/<module_id>/term")
def change_module_term(module_id):
    term = get_json_body().get("term")
    if term not in ("", "Prelim", "Midterm", "Finals"):
        return jsonify(error="Invalid term."), 400
    with get_db() as conn:
        if not conn.execute("UPDATE modules SET term=? WHERE id=?", (term, module_id)).rowcount:
            return jsonify(error="Module not found."), 404
    return jsonify(status="ok")


@app.route("/api/admin/modules/<module_id>", methods=["DELETE"])
def admin_delete_module(module_id):
    with get_db() as conn:
        row = conn.execute(
            "SELECT file_name FROM modules WHERE id = ?", (module_id,)
        ).fetchone()
        if not row:
            return jsonify({"error": "Module not found."}), 404
        conn.execute("DELETE FROM modules WHERE id = ?", (module_id,))
    file_path = MODULES_DIR / row["file_name"]
    if file_path.exists():
        file_path.unlink(missing_ok=True)
    return jsonify({"status": "deleted"})


def normalize_course_code(course_code):
    return courses.normalize(course_code) or "General"


@app.route("/api/admin/quizzes/<quiz_id>", methods=["DELETE"])
def admin_delete_quiz(quiz_id):
    with get_db() as conn:
        cur = conn.execute("DELETE FROM quizzes WHERE id = ?", (quiz_id,))
        conn.execute("DELETE FROM attempts WHERE quiz_id = ?", (quiz_id,))
    if cur.rowcount == 0:
        return jsonify({"error": "Quiz not found."}), 404
    return jsonify({"status": "deleted"})


@app.route("/api/admin/quiz-folders", methods=["DELETE"])
def admin_delete_quiz_folder():
    data = get_json_body()
    course_code = str(data.get("course_code") or "").strip()
    module_prefix = str(data.get("module_prefix") or "").strip().upper()
    if not course_code:
        return jsonify({"error": "Course folder is required."}), 400
    with get_db() as conn:
        target_code = normalize_course_code(course_code)
        rows = conn.execute("SELECT id, title, course_code FROM quizzes WHERE block_id IS NULL OR block_id=?",
                            (block_for(conn,g.user["id"]),)).fetchall()
        rows = [r for r in rows if normalize_course_code(r["course_code"]) == target_code]
        if module_prefix:
            pattern = re.compile(rf"^{re.escape(module_prefix)}\s*[·\-:]", re.IGNORECASE)
            quiz_ids = [r["id"] for r in rows if pattern.match(str(r["title"] or "").strip())]
        else:
            quiz_ids = [r["id"] for r in rows]
        if not quiz_ids:
            return jsonify({"error": "Quiz folder not found."}), 404
        placeholders = ",".join("?" for _ in quiz_ids)
        conn.execute(f"DELETE FROM attempts WHERE quiz_id IN ({placeholders})", quiz_ids)
        conn.execute(f"DELETE FROM questions WHERE quiz_id IN ({placeholders})", quiz_ids)
        conn.execute(f"DELETE FROM quizzes WHERE id IN ({placeholders})", quiz_ids)
    return jsonify({"status": "deleted", "deleted_count": len(quiz_ids)})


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
    user = g.user
    user_id = user["id"]
    member_name = (
        (user.get("display_name") if user else "")
        or (data.get("member_name") or "")
    ).strip()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO push_subscriptions (endpoint, subscription_json, member_name, user_id, created_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(endpoint) DO UPDATE SET
                subscription_json = excluded.subscription_json,
                member_name = CASE WHEN excluded.member_name != '' THEN excluded.member_name ELSE push_subscriptions.member_name END,
                user_id = CASE WHEN excluded.user_id != '' THEN excluded.user_id ELSE push_subscriptions.user_id END
            """,
            (
                endpoint,
                json.dumps(sub),
                member_name,
                user_id,
                now_iso(),
            ),
        )
    return jsonify({"status": "subscribed"})


USERNAME_RE = re.compile(r"^[A-Za-z0-9._-]{3,32}$")


def _get_session_user():
    user_id = session.get("user_id")
    if not user_id:
        return None
    sess_ver = session.get("session_version")
    with get_db() as conn:
        row = conn.execute(
            """SELECT id,username,display_name,role,is_banned,ban_reason,session_version,created_at,
                      (SELECT block_id FROM ilearn_members WHERE user_id=users.id) AS block_id,
                      (SELECT block_id FROM ilearn_members WHERE user_id=users.id AND is_admin=1) AS admin_block
               FROM users WHERE id=?""",
            (user_id,),
        ).fetchone()
    if not row:
        session.pop("user_id", None)
        session.pop("session_version", None)
        return None
    if row["is_banned"]:
        session.pop("user_id", None)
        session.pop("session_version", None)
        return None
    if sess_ver != row["session_version"]:
        session.pop("user_id", None)
        session.pop("session_version", None)
        return None
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "role": "super_admin" if row["role"]=="admin" else "block_admin" if row["admin_block"] else "student",
        "admin_block": row["admin_block"],
        "block_id": row["block_id"],
        "created_at": row["created_at"],
    }


@app.route("/api/auth/me", methods=["GET"])
def auth_me():
    user = _get_session_user()
    if not user:
        return jsonify({"authenticated": False, "user": None})
    return jsonify({"authenticated": True, "user": user})


@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    limited = _check_rate_limit("auth_register", max_hits=5, window_seconds=600)
    if limited:
        return limited
    data = get_json_body()
    invite = str(data.get("invite_code") or "").strip()
    with get_db() as conn:
        if not blocks.invitation(conn,invite):
            return jsonify(error="Invalid or expired invite. Ask your block admin."),403
    display_name = re.sub(r"\s+", " ", str(data.get("display_name") or "").strip())
    username = str(data.get("username") or "").strip().lower()
    password = str(data.get("password") or "")

    if len(display_name) < 2 or len(display_name) > 80:
        return jsonify({"error": "Enter a display name (2–80 characters)."}), 400
    if not USERNAME_RE.match(username):
        return (
            jsonify(
                {
                    "error": "Username must be 3–32 characters (letters, numbers, ., _, -)."
                }
            ),
            400,
        )
    if len(password) < 6 or len(password) > 128:
        return jsonify({"error": "Password must be at least 6 characters."}), 400

    pw_hash = generate_password_hash(password)
    user_id = str(uuid.uuid4())
    ts = now_iso()

    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        membership = blocks.invitation(conn,invite)
        if not membership:
            return jsonify(error="Invite no longer valid."),403
        existing = conn.execute(
            "SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1",
            (username,),
        ).fetchone()
        if existing:
            return jsonify({"error": "That username is already taken."}), 409

        conn.execute(
            "INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
            (user_id, username, display_name, pw_hash, ts),
        )
        conn.execute(
            """
            INSERT INTO members (id, display_name, created_at) VALUES (?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name
            """,
            (user_id, display_name, ts),
        )

        blocks.enroll(conn,user_id,membership)

    session.clear()
    session["user_id"] = user_id
    session["session_version"] = 1
    return (
        jsonify(
            {
                "status": "ok",
                "user": {
                    "id": user_id,
                    "username": username,
                    "display_name": display_name,
                },
            }
        ),
        201,
    )


@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    limited = _check_rate_limit("auth_login", max_hits=10, window_seconds=300)
    if limited:
        return limited
    data = get_json_body()
    username = str(data.get("username") or "").strip().lower()
    password = str(data.get("password") or "")

    if not username or not password:
        return jsonify({"error": "Enter your username and password."}), 400

    with get_db() as conn:
        row = conn.execute(
            "SELECT id, username, display_name, password_hash, is_banned, ban_reason, session_version FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1",
            (username,),
        ).fetchone()

    if not row or not check_password_hash(row["password_hash"], password):
        return jsonify({"error": "Invalid username or password."}), 401
    if row["is_banned"]:
        msg = "Your account has been banned."
        if row["ban_reason"]:
            msg += f" Reason: {row['ban_reason']}"
        return jsonify({"error": msg}), 403

    session.clear()
    session["user_id"] = row["id"]
    session["session_version"] = int(row["session_version"] or 1)
    return jsonify(
        {
            "status": "ok",
            "user": {
                "id": row["id"],
                "username": row["username"],
                "display_name": row["display_name"],
            },
        }
    )


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    uid = session.get("user_id")
    session.clear()
    if uid:
        endpoint = get_json_body().get("endpoint")
        if endpoint:
            with get_db() as conn:
                conn.execute("DELETE FROM push_subscriptions WHERE endpoint=? AND user_id=?", (endpoint, uid))
        _clear_user_presence(uid)
    return jsonify({"status": "ok"})


@app.route("/api/member", methods=["POST"])
def register_member():
    data = get_json_body()
    name = (data.get("display_name") or "").strip()
    if not name:
        return jsonify({"error": "Name is required"}), 400
    if not 2 <= len(name) <= 80:
        return jsonify(error="Use 2–80 characters."), 400

    uid = g.user["id"]
    with get_db() as conn:
        conn.execute("UPDATE users SET display_name=? WHERE id=?", (name, uid))
        conn.execute(
            """INSERT INTO members (id, display_name, created_at) VALUES (?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name""",
            (uid, name, now_iso()),
        )
    return jsonify(id=uid, display_name=name)


@app.route("/api/quizzes/<quiz_id>/flashcards", methods=["GET"])
def get_quiz_flashcards(quiz_id):
    with get_db() as conn:
        quiz = conn.execute(
            "SELECT id, title, course_code, block_id FROM quizzes WHERE id = ?",
            (quiz_id,),
        ).fetchone()
        if not course_visible(conn,quiz):
            return jsonify({"error": "Quiz not found."}), 404
        rows = conn.execute(
            "SELECT id, prompt, kind, options_json, correct_index, explanation FROM questions WHERE quiz_id = ?",
            (quiz_id,),
        ).fetchall()
    cards = []
    for row in rows:
        opts = json.loads(row["options_json"] or "[]")
        idx = int(row["correct_index"] or 0)
        correct_text = opts[idx] if 0 <= idx < len(opts) else ""
        cards.append(
            {
                "id": row["id"],
                "prompt": row["prompt"],
                "options": opts,
                "correct_index": idx,
                "correct_answer": correct_text,
                "explanation": row["explanation"] or "",
            }
        )
    return jsonify(
        {
            "quiz_id": quiz["id"],
            "title": quiz["title"],
            "course_code": quiz["course_code"] or "",
            "cards": cards,
        }
    )


@app.route("/api/quizzes/<quiz_id>/answer", methods=["POST"])
def check_solo_answer(quiz_id):
    data = get_json_body()
    question_id = str(data.get("question_id") or "").strip()
    try:
        choice_index = int(data.get("choice_index", -1))
    except (TypeError, ValueError):
        return jsonify({"error": "Invalid choice."}), 400
    if not question_id:
        return jsonify({"error": "Question ID required."}), 400

    with get_db() as conn:
        row = conn.execute(
            """SELECT correct_index, explanation, kind, options_json, q.course_code, q.block_id
               FROM questions x JOIN quizzes q ON q.id=x.quiz_id WHERE quiz_id=? AND x.id=?""",
            (quiz_id, question_id),
        ).fetchone()
        if not course_visible(conn,row):
            return jsonify({"error": "Question not found."}), 404

    if row["kind"] == "identification":
        answer = json.loads(row["options_json"])[0]
        return jsonify(is_correct=_matches_answer(data.get("answer", ""), answer),
                       answer=answer, correct_index=0, explanation=row["explanation"])
    correct_index = int(row["correct_index"])
    return jsonify(
        {
            "is_correct": choice_index == correct_index,
            "correct_index": correct_index,
            "explanation": row["explanation"] or "",
        }
    )


@app.route("/api/sync", methods=["GET"])
def sync_pull():
    with get_db() as conn:
        block, tasks = ilearn_feed(conn, g.user["id"])
        bid = block["id"] if block else None
        classroom = courses.classroom(conn,bid,tasks)
        codes = {s["code"] for s in classroom["subjects"]}
        reminders = class_settings(conn, bid=bid, posts=tasks)

        schedule = classroom["schedule"]
        schedule.sort(
            key=lambda s: (
                DAY_ORDER.get((s.get("day_of_week") or "").strip().upper(), 99),
                _time_to_minutes(s.get("start_time") or ""),
                s.get("course_code") or "",
            )
        )

        modules = []
        for r in conn.execute(
            "SELECT id, course_code, title, file_name, version, updated_at, term, note_author,"
            " length(CAST(note_text AS BLOB)) AS size_bytes FROM modules "
            " WHERE block_id=? OR block_id IS NULL ORDER BY updated_at DESC", (bid,)
        ).fetchall():
            if normalize_course_code(r["course_code"]) not in codes:
                continue
            m = dict(r)
            file_path = MODULES_DIR / m["file_name"]
            if m["size_bytes"] is None:
                m["size_bytes"] = file_path.stat().st_size if file_path.exists() else None
            modules.append(m)

        quizzes_raw = []
        for r in conn.execute("""
                SELECT * FROM quizzes WHERE block_id=? OR block_id IS NULL
                ORDER BY CASE WHEN source = 'bot' THEN 1 ELSE 0 END ASC,
                         course_code ASC,
                         id ASC
                """,(bid,)).fetchall():
            if normalize_course_code(r["course_code"]) not in codes:
                continue
            q = dict(r)
            q["course_code"] = normalize_course_code(q.get("course_code"))
            quizzes_raw.append(q)
        quizzes = []
        for q in quizzes_raw:
            qs = conn.execute(
                "SELECT id, prompt, kind, options_json FROM questions WHERE quiz_id = ?",
                (q["id"],),
            ).fetchall()
            q["questions"] = [
                {
                    "id": row["id"],
                    "prompt": row["prompt"],
                    "kind": row["kind"],
                    "options": [] if row["kind"] == "identification" else json.loads(row["options_json"]),
                }
                for row in qs
            ]
            quizzes.append(q)

        study_days = [r[0] for r in conn.execute(
            "SELECT DISTINCT date(submitted_at, '+8 hours') FROM attempts WHERE user_id=?",
            (g.user["id"],),
        ) if r[0]]
        # Class activity is paged. Personal totals must not fall as classmates play.
        progress = [dict(r) for r in conn.execute("""
            SELECT quiz_id, COUNT(*) AS runs, SUM(score) AS score, SUM(total) AS total,
                   MAX(submitted_at) AS last_played, MAX(score) AS best
              FROM attempts WHERE user_id=? GROUP BY quiz_id ORDER BY last_played DESC
        """, (g.user["id"],))]
        task_states = _personal_task_states(conn, g.user["id"])
        attempts = [dict(r) for r in conn.execute("""
                SELECT a.client_attempt_id, a.quiz_id, a.user_id, u.username,
                       COALESCE(u.display_name, a.member_name) AS member_name, a.score, a.total, a.submitted_at,
                       COALESCE(q.title, 'Quiz') AS quiz_title
                FROM attempts a
                LEFT JOIN quizzes q ON q.id = a.quiz_id
                LEFT JOIN users u ON u.id=a.user_id
                WHERE q.block_id IS NULL OR q.block_id=?
                ORDER BY a.submitted_at DESC
                LIMIT 100
                """,(bid,)).fetchall()]

    return jsonify(
        {
            "synced_at": now_iso(),
            "owner_id": g.user["id"],
            "role": g.user["role"],
            "task_states": task_states,
            "progress": progress,
            "ilearn_block": block,
            "tasks": tasks,
            "subjects": classroom["subjects"],
            "schedule": schedule,
            "class_reminders": reminders,
            "modules": modules,
            "quizzes": quizzes,
            "attempts": attempts,
            "study_days": study_days,
        }
    )


def block_for(conn,uid):
    member = conn.execute("SELECT block_id FROM ilearn_members WHERE user_id=?", (uid,)).fetchone()
    return member["block_id"] if member else None


def course_visible(conn, row):
    if not row:
        return False
    bid = block_for(conn,g.user["id"])
    return bool(bid and row["block_id"] in (None,bid) and normalize_course_code(row["course_code"]) in
                {s["code"] for s in courses.catalogue(conn,bid)})


def save_lecture_notes(conn, notes, subjects, bid):
    accepted = []
    if not isinstance(notes, list) or not notes:
        return accepted
    for note in notes[:20]:
        if not isinstance(note, dict):
            continue
        fields = [note.get(k) for k in ("id", "title", "course", "term", "text")]
        if not all(isinstance(value, str) for value in fields):
            continue
        client_id, title, course, term, text = (value.strip() for value in fields)
        if (not 0 < len(client_id) <= 100 or not 0 < len(title) <= 140 or len(course) > 40
                or term not in ("", "Prelim", "Midterm", "Finals") or note.get("block_id",bid)!=bid
                or not 0 < len(text) <= 50000 or "\x00" in text):
            continue
        if course not in subjects:
            continue
        # Retries, including a lost acknowledgement, must not create duplicate files.
        key = json.dumps([bid,g.user["id"], title, course, term, text]).encode()
        mid = "lecture-" + hashlib.sha256(key).hexdigest()[:32]
        conn.execute(
            "INSERT OR IGNORE INTO modules (id, course_code, title, file_name, updated_at, term, note_text, note_author, block_id)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (mid, course, title, mid + ".txt", now_iso(), term, text, g.user["username"],bid),
        )
        accepted.append(client_id)
    return accepted


@app.route("/api/sync/push", methods=["POST"])
def sync_push():
    payload = get_json_body()
    if payload.get("owner_id") != g.user["id"]:
        return jsonify(error="Sign in to the account that saved these items."), 409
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
        conn.execute("BEGIN IMMEDIATE")
        bid = block_for(conn,g.user["id"])
        subjects = {s["code"] for s in courses.catalogue(conn,bid)}
        accepted_note_ids = save_lecture_notes(conn, payload.get("notes"), subjects, bid)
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
                (client_attempt_id, quiz_id, user_id, member_name, score, total, submitted_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    att_id,
                    quiz_id,
                    g.user["id"], g.user["display_name"],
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

            valid_questions = [_parse_question(item) for item in raw_questions]
            if not all(valid_questions):
                continue

            qid = str(q.get("id") or uuid.uuid4()).strip()
            course = str(q.get("course_code") or "").strip()
            if course not in subjects or q.get("block_id",bid)!=bid:
                continue
            existing = conn.execute("SELECT block_id FROM quizzes WHERE id=?", (qid,)).fetchone()
            if existing:
                if existing["block_id"]==bid:
                    accepted_quiz_ids.append(qid)
                continue

            conn.execute(
                "INSERT INTO quizzes (id, title, course_code, source, created_by, updated_at, block_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    qid,
                    title[:140],
                    course,
                    "student",
                    g.user["display_name"],
                    now_iso(),bid,
                ),
            )
            _insert_questions(conn, qid, valid_questions)
            saved_quizzes += 1
            accepted_quiz_ids.append(qid)

    return jsonify(
        {
            "saved_attempts": saved_attempts,
            "saved_quizzes": saved_quizzes,
            "accepted_attempt_ids": accepted_attempt_ids,
            "accepted_quiz_ids": accepted_quiz_ids,
            "accepted_note_ids": accepted_note_ids,
        }
    )


def ilearn_feed(conn, uid):
    row = conn.execute("""SELECT b.id,b.name,b.updated_at,b.paused,b.posts,m.is_admin FROM ilearn_blocks b
        JOIN ilearn_members m ON m.block_id=b.id WHERE m.user_id=?""", (uid,)).fetchone()
    if not row:
        return None, []
    info = dict(id=row["id"], name=row["name"], admin=bool(row["is_admin"]), paused=bool(row["paused"]), updated_at=row["updated_at"])
    if row["paused"]:
        return info, []
    return info, courses.visible_posts(conn,row["id"],json.loads(row["posts"]))


@app.get("/downloads/2BYTE-scraper.zip")
def scraper_download():
    return redirect("/downloads/2BYTE-Sync.exe")


@app.get("/downloads/2BYTE-Sync.exe")
def windows_sync():
    return redirect("https://github.com/quieller/IlearnU-Scraper/releases/latest/download/2BYTE-Sync.exe")


@app.route("/api/admin/ilearn/blocks", methods=["GET","POST"])
def admin_ilearn_blocks():
    # Authorization for /api/admin/ is checked on every request in check_access.
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE" if request.method == "POST" else "BEGIN")
        scope = None if g.user["role"]=="super_admin" else g.user["admin_block"]
        if g.user["role"]!="super_admin" and (not scope or not blocks.is_manager(conn,g.user["id"],scope)):
            return jsonify(error="Block access changed."), 403
        if request.method == "GET":
            return jsonify(blocks=blocks.overview(conn,scope))
        data = get_json_body()
        if data.get("owner_id") != g.user["id"]:
            return jsonify(error="Account changed. Reload first."), 409
        action = data.get("action")
        bid = data.get("block_id")
        setup = None
        subject_actions = ("save_subject","remove_subject","add_class","remove_class")
        if scope:
            if bid != scope or action not in ("rotate","remove","rekey","disconnect",*subject_actions):
                return jsonify(error="This action requires the super admin."), 403
            if conn.execute("SELECT paused FROM ilearn_blocks WHERE id=?", (scope,)).fetchone()[0]:
                return jsonify(error="The super admin has paused this block."), 403
        if action == "create":
            name = data.get("name")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 48:
                return jsonify(error="Enter a block name up to 48 characters."), 400
            name = " ".join(name.split())
            if conn.execute("SELECT 1 FROM ilearn_blocks WHERE name=?", (name,)).fetchone():
                return jsonify(error="That block name is already in use."), 409
            bid = uuid.uuid4().hex
            conn.execute("INSERT INTO ilearn_blocks(id,name,code) VALUES(?,?,?)", (bid,name,blocks.code()))
            if data.get("setup_scraper") is True:
                setup = blocks.issue_setup(conn, bid, grant_operator=True)
        elif not isinstance(bid, str) or not conn.execute(
                "SELECT 1 FROM ilearn_blocks WHERE id=?", (bid,)).fetchone():
            return jsonify(error="Block no longer exists. Refresh and try again."), 404
        elif bid==original_block.ID and action in ("delete","rekey","disconnect"):
            return jsonify(error="The original SD-2B uploader is fixed to this block. Pause its feed instead."),403
        elif action in subject_actions or action in ("archive_subject","restore_subject"):
            # Only the super admin reaches the archive actions. The scoped
            # block-admin allowlist above still applies to manual changes.
            error = courses.change(conn,bid,action,data)
            if error:
                return jsonify(error=error),400
        elif action == "rekey":
            setup = blocks.issue_setup(conn, bid, grant_operator=scope is None)
        elif action == "disconnect":
            blocks.revoke(conn,bid)
        elif action in ("pause","resume"):
            conn.execute("UPDATE ilearn_blocks SET paused=? WHERE id=?", (int(action=="pause"),bid))
        elif action == "rotate":
            conn.execute("UPDATE ilearn_blocks SET code=? WHERE id=?", (blocks.code(),bid))
        elif action in ("remove","promote","demote"):
            member = data.get("user_id")
            target = conn.execute("""SELECT m.is_admin,u.role,u.is_banned FROM ilearn_members m
                JOIN users u ON m.user_id=u.id WHERE user_id=? AND block_id=?""",
                (member,bid)).fetchone() if isinstance(member,str) else None
            if not target:
                return jsonify(error="Member is no longer in this block."), 404
            if target["role"]=="admin" or (scope and target["is_admin"]):
                return jsonify(error="You cannot modify this administrator."), 403
            if action == "promote" and target["is_banned"]:
                return jsonify(error="This account is suspended."), 409
            if action == "promote":
                # An outstanding student recovery code must not grant an elevated role.
                conn.execute("UPDATE users SET reset_token_hash=NULL,reset_expires_at=NULL WHERE id=?", (member,))
            if action == "remove":
                conn.execute("DELETE FROM ilearn_members WHERE user_id=? AND block_id=?", (member,bid))
                conn.execute("UPDATE ilearn_blocks SET code=? WHERE id=?", (blocks.code(),bid))
            else:
                conn.execute("UPDATE ilearn_members SET is_admin=? WHERE user_id=? AND block_id=?",
                             (int(action=="promote"),member,bid))
            if target["is_admin"] and action != "promote":
                blocks.revoke(conn,bid)
        elif action == "delete":
            conn.execute("DELETE FROM admin_messages WHERE block_id=?", (bid,))
            conn.execute("DELETE FROM schedule WHERE block_id=?", (bid,))
            conn.execute("DELETE FROM ilearn_blocks WHERE id=?", (bid,))
        else:
            return jsonify(error="Unknown action."), 400
        return jsonify(blocks=blocks.overview(conn,scope), block_id=bid, setup=setup)


@app.post("/api/admin/ilearn/message")
def admin_block_message():
    data = get_json_body()
    uid = g.user["id"]
    if data.get("owner_id") != uid:
        return jsonify(error="Account changed. Reload first."), 409
    bid = data.get("block_id")
    body = data.get("body")
    if not isinstance(bid,str) or not isinstance(body,str) or not 1 <= len(body.strip()) <= 1000:
        return jsonify(error="Choose a block and enter a message up to 1,000 characters."), 400
    if "target_user_id" in data:
        return jsonify(error="Only block announcements are supported."), 400
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        if g.user["role"]!="super_admin" and not blocks.is_manager(conn,uid,bid):
            return jsonify(error="This is not your block."), 403
        row = conn.execute("SELECT name FROM ilearn_blocks WHERE id=? AND paused=0",(bid,)).fetchone()
        if not row:
            return jsonify(error="Block unavailable or paused."), 409
        limited = _check_rate_limit("block-msg-"+uid, 10, 300)
        if limited:
            return limited
        title = row["name"] + " · @" + g.user["username"]
        conn.execute("INSERT INTO admin_messages(id,block_id,title,body,created_at) VALUES(?,?,?,?,?)",
                     (uuid.uuid4().hex,bid,title,body.strip(),now_iso()))
    android = wake_android("",block_id=bid)
    result = send_push_to_all_detailed(title,body.strip()[:180],block_id=bid)
    return jsonify(status="sent",android=android,push_sent=result["sent"],push_total=result["total"])


@app.post("/api/ilearn/block")
def manage_ilearn_block():
    uid = g.user["id"]
    data = get_json_body()
    if data.get("owner_id") != uid:
        return jsonify(error="Account changed. Reload first."), 409
    limited = _check_rate_limit("ilearn-"+uid, 20, 300)
    if limited:
        return limited
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        current = conn.execute("SELECT block_id,is_admin FROM ilearn_members WHERE user_id=?", (uid,)).fetchone()
        if (current["block_id"] if current else None) != data.get("block_id"):
            return jsonify(error="Your block changed. Sync and try again."), 409
        if data.get("action") == "join":
            invite = blocks.invitation(conn,data.get("code",""))
            if not invite:
                return jsonify(error="Invite invalid, expired or already used. Check with your block admin."),404
            if current and (not invite[1] or current["block_id"]!=invite[0]):
                return jsonify(error="Leave your current block first."),409
            blocks.enroll(conn,uid,invite)
        elif current and data.get("action") == "leave":
            if current["is_admin"]:
                blocks.revoke(conn,current["block_id"])
            conn.execute("DELETE FROM ilearn_members WHERE user_id=?", (uid,))
        else:
            return jsonify(error="Only the hub administrator can manage blocks."), 403
        info, posts = ilearn_feed(conn, uid)
        bid = info["id"] if info else None
        return jsonify(owner_id=uid, ilearn_block=info, tasks=posts, synced_at=now_iso(), **courses.classroom(conn,bid,posts),
                       class_reminders=class_settings(conn, bid=bid, posts=posts))


@app.post("/api/ilearn/pair")
def pair_ilearn_scraper():
    limited = _check_rate_limit("ilearn-pair", 12, 300)
    if limited:
        return limited
    code = blocks.normalize(get_json_body().get("setup",""))
    if not re.fullmatch("[A-Z2-9]{16}", code):
        return jsonify(error="Enter the private 16-character setup code."), 400
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("""SELECT id,name,code,grant_operator FROM ilearn_blocks
            WHERE pair_hash=? AND pair_until>? AND paused=0""", (blocks.digest(code), time.time())).fetchone()
        if not row:
            return jsonify(error="Setup code expired, used or invalid, or the feed is paused."), 403
        key = secrets.token_urlsafe(32)
        # This proof goes only to the operator's PC, never the read-only class invite.
        claim = blocks.code(16) if row["grant_operator"] else None
        conn.execute("""UPDATE ilearn_blocks SET pair_hash=NULL,pair_until=NULL,upload_hash=?,
                        grant_operator=0,claim_hash=?,claim_until=? WHERE id=?""",
                     (blocks.digest(key),blocks.digest(claim) if claim else None,
                      int(time.time())+86400 if claim else None,row["id"]))
        return jsonify(upload_key=key,name=row["name"],code=row["code"],operator_code=claim)


@app.post("/api/ilearn/start")
def start_ilearn_block():
    # A new installation can provision only a fresh, isolated block.
    limited = _check_rate_limit("ilearn-start", 5, 3600)
    if limited:
        return limited
    if not request.is_json or not request.content_length or request.content_length > 1024*1024:
        return jsonify(error="Expected a JSON snapshot up to 1 MB."),413
    data = get_json_body()
    if (not isinstance(data,dict) or set(data)!={"courses","tasks"} or
            not data["courses"] or not isinstance(data["tasks"],list)):
        return jsonify(error="A complete class scan is required."),400
    key = secrets.token_urlsafe(32)
    claim = blocks.code(16)
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        bid = uuid.uuid4().hex
        name = "Block " + blocks.code(6)
        conn.execute("""INSERT INTO ilearn_blocks(id,name,code,upload_hash,claim_hash,claim_until)
            VALUES(?,?,?,?,?,?)""",(bid,name,blocks.code(),blocks.digest(key),blocks.digest(claim),int(time.time())+86400))
        block = conn.execute("SELECT * FROM ilearn_blocks WHERE id=?",(bid,)).fetchone()
        result = _store_ilearn_snapshot(conn,block,data)
        if isinstance(result,tuple):
            conn.rollback()
            return result
        return jsonify(name=name,code=block["code"],upload_key=key,operator_code=claim),201


@app.post("/api/ilearn/ingest")
def ingest_from_scraper():
    # Only the paired device can upload. No membership or admin rights come with the key.
    key = request.headers.get("X-Ingest-Token", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", key):
        return jsonify(error="Invalid scraper key."), 401
    if not request.content_length or request.content_length > 1024*1024:
        return jsonify(error="Expected a snapshot up to 1 MB."), 413
    data = get_json_body()
    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        block = conn.execute("SELECT * FROM ilearn_blocks WHERE upload_hash=?", (blocks.digest(key),)).fetchone()
        if not block:
            return jsonify(error="Invalid scraper key."), 401
        if data.get("check") is True:
            return jsonify(paused=bool(block["paused"]), code=block["code"], name=block["name"],
                           awaiting_operator=bool(block["claim_hash"] and block["claim_until"]>time.time()))
        if block["paused"]:
            return jsonify(error="Block is paused."), 409
        if data.get("unchanged") is True and block["updated_at"]:
            conn.execute("UPDATE ilearn_blocks SET last_check=? WHERE id=?", (now_iso(),block["id"]))
            return jsonify(changed=False)
        return _store_ilearn_snapshot(conn,block,data)


def _store_ilearn_snapshot(conn,block,data):
    items = data.get("tasks")
    labels = data.get("courses",[])
    if (not isinstance(labels,list) or len(labels)>150 or
            not all(isinstance(v,str) and courses.normalize(v) and len(v)<=300 for v in labels)):
        return jsonify(error="Invalid class list."),400
    if not isinstance(items,list) or len(items)>500 or (not items and not labels):
        return jsonify(error="Expected selected classes or up to 500 posts."),400
    posts = {}
    for item in items:
        if not isinstance(item,dict):
            return jsonify(error="Invalid post."), 400
        post = {k:item.get(k,"") for k in ("external_id","kind","course_code","title",
                                            "body","source_url","due_at","posted_at")}
        if not all(isinstance(v,str) for v in post.values()) or not all(
                post[k].strip() for k in ("external_id","title","course_code","kind")):
            return jsonify(error="Invalid post fields."), 400
        # Scope personal status to the block even if another class has the same assignment.
        pid = block["id"] + ":" + hashlib.sha256(post["external_id"].encode()).hexdigest()
        post["external_id"] = pid
        posts[pid] = post
    # New scrapers report every selected class, even those with no posts.
    # Preserve prior work on an empty scan, but never keep an unselected class.
    if not items:
        selected = {courses.normalize(label) for label in labels}
        posts = {p["external_id"]:p for p in json.loads(block["posts"])
                 if courses.normalize(p["course_code"]) in selected}
    imported = json.dumps(list(dict.fromkeys(labels)),ensure_ascii=False)
    snapshot = json.dumps(list(posts.values()), ensure_ascii=False)
    changed = block["posts"] != snapshot or block["imported_subjects"] != imported
    checked = now_iso()
    if changed:
        conn.execute("UPDATE ilearn_blocks SET posts=?,imported_subjects=?,updated_at=?,last_check=? WHERE id=?",
                     (snapshot,imported,checked,checked,block["id"]))
    else:
        conn.execute("UPDATE ilearn_blocks SET last_check=? WHERE id=?", (checked,block["id"]))
    return jsonify(tasks_ingested=len(posts), changed=changed, code=block["code"])


@app.route("/api/ingest", methods=["POST"])
def legacy_ingest():
    if not INGEST_TOKEN or not hmac.compare_digest(
        request.headers.get("X-Ingest-Token", "").encode(), INGEST_TOKEN.encode()
    ):
        return jsonify({"error": "Unauthorized"}), 401
    payload = get_json_body()
    tasks = payload.get("tasks") if isinstance(payload.get("tasks"), list) else []
    if ("block_id" in payload or not tasks or any(
            not isinstance(t,dict) or "block_id" in t or not (t.get("external_id") or t.get("id"))
            for t in tasks)):
        return jsonify(error="Expected SD-2B updates with stable post IDs."),400
    alerted = []

    with get_db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        original = conn.execute("SELECT paused FROM ilearn_blocks WHERE id=?", (original_block.ID,)).fetchone()
        if not original or original["paused"]:
            return jsonify(error="SD-2B feed unavailable."),409
        for t in tasks:
            ext_id = str(t.get("external_id") or t.get("id"))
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
            new_hash = hashlib.sha256(
                f"{kind}|{title}|{due_at}|{body}".encode("utf-8")
            ).hexdigest()

            prev = conn.execute(
                "SELECT content_hash FROM tasks WHERE external_id = ?", (ext_id,)
            ).fetchone()
            changed = prev is None or prev["content_hash"] != new_hash

            # Preserve completion records if the scraper changed a post's ID.
            if prev is None:
                prev = conn.execute(
                    "SELECT external_id, content_hash FROM tasks WHERE LOWER(TRIM(kind)) = LOWER(TRIM(?)) "
                    "AND LOWER(TRIM(course_code)) = LOWER(TRIM(?)) "
                    "AND LOWER(TRIM(title)) = LOWER(TRIM(?)) AND COALESCE(source_url, '') = ? LIMIT 1",
                    (kind, course_code, title, source_url),
                ).fetchone()
                if prev:
                    ext_id = prev["external_id"]
                    changed = prev["content_hash"] != new_hash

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
                (
                    ext_id,
                    kind,
                    title,
                    course_code,
                    due_at,
                    body,
                    source_url,
                    posted_at,
                    new_hash,
                    now_iso(),
                ),
            )
            if changed:
                alerted.append((course_code, title, due_at))

        original_block.snapshot(conn,now_iso())
        excluded = courses.removed(conn,original_block.ID)
        alerted = [a for a in alerted if courses.normalize(a[0]) not in excluded]

    for course_code, title, due_at in alerted[:3]:
        detail = f"{course_code} · Due {due_at}" if due_at else course_code
        send_push_to_all_detailed("iLearnU Update", f"{title} ({detail})".strip(), block_id=original_block.ID)

    return jsonify(
        {
            "status": "ok",
            "tasks_ingested": len(tasks),
            "schedule_ingested": 0,
            "alerts_sent": len(alerted),
        }
    )


def _personal_task_states(conn, user_id):
    return dict(conn.execute(
        """SELECT task_external_id,state FROM task_completions WHERE user_id=?
           AND (NOT EXISTS(SELECT 1 FROM tasks WHERE external_id=task_external_id)
                OR EXISTS(SELECT 1 FROM ilearn_members WHERE user_id=? AND block_id=?))""",
        (user_id,user_id,original_block.ID)
    ))


@app.route("/api/tasks/completed", methods=["GET"])
def get_completed_tasks():
    user = g.user
    with get_db() as conn:
        states = _personal_task_states(conn, user["id"])
    return jsonify(owner_id=user["id"], task_states=states,
                   completed_ids=[key for key, value in states.items() if value in ("done", "submitted")])


@app.route("/api/tasks/completed", methods=["POST"])
def toggle_completed_task():
    user = g.user
    data = get_json_body()
    if data.get("owner_id", user["id"]) != user["id"]:
        return jsonify({"error": "Account changed. Reload first."}), 409
    ext_id = str(data.get("external_id") or "").strip()
    if not ext_id:
        return jsonify({"error": "Missing external_id."}), 400
    # Remain compatible with previously installed clients that post only a boolean.
    if "state" in data:
        state = data["state"]
        if state not in ("pending", "prepared", "done", "submitted"):
            return jsonify(error="Unknown task state."), 400
    elif isinstance(data.get("done"), bool):
        state = "done" if data["done"] else "pending"
    else:
        return jsonify(error="Missing task state."), 400
    with get_db() as conn:
        if state != "pending":
            conn.execute(
                """
                INSERT INTO task_completions (user_id, task_external_id, done_at, state)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(user_id, task_external_id) DO UPDATE SET
                    done_at = excluded.done_at, state = excluded.state
                """,
                (user["id"], ext_id, now_iso(), state),
            )
        else:
            conn.execute(
                "DELETE FROM task_completions WHERE user_id = ? AND task_external_id = ?",
                (user["id"], ext_id),
            )
    return jsonify(status="ok", owner_id=user["id"], external_id=ext_id,
                   state=state, done=state in ("done", "submitted"))


# Meeting addresses stay in the authenticated app, never in a lock-screen payload.
MEET_URL = re.compile(
    r"https://meet\.google\.com/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup/[a-z0-9_-]{3,80})(?=$|[\s?#.,;!<>'\"\)])",
    re.I,
)


def class_settings(conn, today=None, *, bid=None, posts=None):
    row = conn.execute("SELECT * FROM class_settings WHERE id=1").fetchone()
    today = today or datetime.now(PH_TZ).date().isoformat()
    resume = row["resume_on"]
    paused = bool(row["paused"] and (not resume or today < resume))
    block = conn.execute("SELECT posts,paused,meet_links FROM ilearn_blocks WHERE id=?", (bid,)).fetchone()
    if posts is None:
        posts = json.loads(block["posts"]) if block and not block["paused"] else []
    classroom = courses.classroom(conn,bid,posts)
    names = {s["code"]:s["name"] or s["code"] for s in classroom["subjects"]}
    overrides = {k:v for k,v in json.loads(block["meet_links"]).items() if k in names} if block else {}
    found = {}
    for post in posts:
        if post["kind"] != "announcement":
            continue
        code = normalize_course_code(post["course_code"])
        if code not in names:
            continue
        for field in ("title", "body", "source_url"):
            for match in MEET_URL.finditer(post[field] or ""):
                found.setdefault(code, set()).add(match.group())
    # Conflicting announcements require an explicit choice by the administrator.
    detected = {code: next(iter(urls)) for code, urls in found.items() if len(urls) == 1}
    return {"paused": paused, "resume_on": resume if paused else "",
            "links": {**detected, **overrides}, "overrides": overrides, "detected": detected,
            "courses": names, "lessons":classroom["schedule"], "block_id":bid}


@app.post("/api/android/device")
def android_device():
    data = get_json_body()
    token = data.get("token")
    if not isinstance(token, str) or not re.fullmatch(r"[a-zA-Z0-9_:-]{30,4096}", token):
        return jsonify(error="Invalid device token"), 400
    with get_db() as conn:
        conn.execute("""INSERT OR REPLACE INTO android_devices(token,user_id,version,updated,class_alerts)
                        VALUES (?,?,?,?,?)""",
                     (token, g.user["id"], session["session_version"], int(time.time()), data.get("class_alerts") is True))
    return jsonify(ok=True)


def wake_android(target, *, block_id=None, classes=False):
    # Never include message contents, recipients or Meet URLs in the wake-up.
    with get_db() as conn:
        rows = conn.execute("""SELECT token FROM android_devices d JOIN users u ON u.id=d.user_id
            WHERE u.is_banned=0 AND u.session_version=d.version AND (?='' OR d.user_id=?)
            AND (? IS NULL OR d.user_id IN (SELECT user_id FROM ilearn_members WHERE block_id=?))
            AND (?=0 OR d.class_alerts=1)
            AND d.updated>?""", (target, target, block_id, block_id, classes, time.time()-30*86400)).fetchall()
    result = dict(devices=len(rows), accepted=0)
    if not rows or not os.environ.get("FCM_SERVICE_ACCOUNT_JSON"):
        return result
    try:
        from concurrent.futures import ThreadPoolExecutor
        import requests
        from google.oauth2 import service_account
        from google.auth.transport.requests import Request
        info = json.loads(os.environ["FCM_SERVICE_ACCOUNT_JSON"])
        creds = service_account.Credentials.from_service_account_info(
            info, scopes=["https://www.googleapis.com/auth/firebase.messaging"])
        creds.refresh(Request())
        url = f"https://fcm.googleapis.com/v1/projects/{info['project_id']}/messages:send"
        def send(row):
            try:
                response = requests.post(url, headers={"Authorization":"Bearer "+creds.token},
                    json={"message":{"token":row["token"], "data":{"refresh":"alerts"},
                          "android":{"priority":"HIGH","ttl":"3600s","collapse_key":"alerts"}}}, timeout=4)
                if response.ok:
                    return 1
                if response.status_code == 404 and any(
                        d.get("errorCode") == "UNREGISTERED" for d in response.json().get("error",{}).get("details",[])):
                    with get_db() as db:
                        db.execute("DELETE FROM android_devices WHERE token=?", (row["token"],))
            except Exception:
                logger.warning("Android push request failed")
            return 0
        with ThreadPoolExecutor(max_workers=8) as pool:
            result["accepted"] = sum(pool.map(send, rows))
    except Exception:
        logger.warning("Android push unavailable, using background checks")
    return result


@app.get("/api/android/today")
def android_today():
    """Small, read-only widget snapshot. Never send notes, post bodies, links or quiz data."""
    uid = g.user["id"]
    with get_db() as conn:
        block, posts = ilearn_feed(conn, uid)
        bid = block["id"] if block else ""
        room = courses.classroom(conn, bid, posts)
        states = _personal_task_states(conn, uid)
        feed = bool(block and block["updated_at"] and not block["paused"])
        items = []
        for post in posts if feed else []:
            notice = post["kind"] == "announcement"
            date = post.get("posted_at" if notice else "due_at")
            if not date:
                continue
            pid = post["external_id"]
            items.append(dict(id=pid, title=post["title"][:180], course=courses.normalize(post["course_code"]),
                              notice=notice, date=date[:120], done=states.get(pid) in ("done","submitted")))
        schedule = [{k:row[k] for k in ("day_of_week","start_time","end_time","course_code","course_name","room")}
                    for row in room["schedule"]]
        return jsonify(owner=uid, block=bid, feed=feed, schedule=schedule, posts=items,
                       stamp=int(time.time()*1000))


def _android_class_alerts(conn, uid, now):
    # The alarm, FCM and JobScheduler can all wake the same phone. Recompute
    # from the current timetable so a cancelled or paused lesson cannot replay.
    bid = block_for(conn, uid)
    if not bid:
        return []
    day = now.strftime("%a").upper()
    minute = now.hour * 60 + now.minute
    def window(lesson):
        start = _time_to_minutes(lesson["start_time"])
        due = start if lesson["room"] == "OL" else start - CLASS_REMINDER_LEAD_MINUTES
        return due, min(due + 45, _time_to_minutes(lesson["end_time"]))

    # Most background checks are between classes. Avoid reading the post feed then.
    rows = conn.execute("""SELECT room,start_time,end_time FROM schedule
                           WHERE block_id=? AND day_of_week=?""", (bid,day))
    if not any(first <= minute < last for first,last in map(window,rows)):
        return []
    today = now.date().isoformat()
    settings = class_settings(conn,today,bid=bid)
    if settings["paused"]:
        return []
    alerts = []
    for lesson in settings["lessons"]:
        first,last = window(lesson)
        if lesson["day_of_week"] != day or not first <= minute < last:
            continue
        code = lesson["course_code"]
        diff = _time_to_minutes(lesson["start_time"]) - minute
        title, body, _ = class_notification(lesson,diff,settings)
        if diff < 0:
            title = f"In progress · {code}"
        meet = settings["links"].get(code) if lesson["room"] == "OL" else None
        expires = now.replace(hour=last//60,minute=last%60,second=0,microsecond=0)
        event = f"{uid}|{bid}|{today}|{lesson['id']}|{first}"
        alerts.append(dict(id="class-"+hashlib.sha256(event.encode()).hexdigest(),owner=uid,
                           kind="class",title=title,body=body,meet=meet,expires=int(expires.timestamp())))
    return alerts


@app.get("/api/android/reminders")
def android_reminders():
    # Background jobs must not register closed apps as online in class presence.
    user_id = g.user["id"]
    with get_db() as conn:
        # Older clients have a separate alarm with no shared deduplication.
        alerts = (_android_class_alerts(conn,user_id,datetime.now(PH_TZ))
                  if request.args.get("classes") == "1" else [])
        row = conn.execute(
            "SELECT payload FROM android_class_tests WHERE user_id=? AND expires>?",
            (user_id, time.time()),
        ).fetchone()
        messages = conn.execute("""SELECT * FROM admin_messages
            WHERE (target_user_id='' OR target_user_id=?) AND created_at>=? AND created_at>=?
            AND (block_id IS NULL OR block_id IN (SELECT block_id FROM ilearn_members WHERE user_id=?))
            ORDER BY created_at DESC LIMIT 50""",
            (user_id, datetime.fromtimestamp(time.time()-3600,timezone.utc).isoformat(),
             g.user["created_at"],user_id)).fetchall()
    if row:
        alerts.append(json.loads(row["payload"]))
    for msg in messages:
        match = MEET_URL.search(msg["body"]) or MEET_URL.search(msg["title"])
        alerts.append(dict(id=msg["id"], owner=user_id, kind="message",
            title=MEET_URL.sub("Google Meet", msg["title"]),
            body=MEET_URL.sub("Google Meet", msg["body"])[:180],
            meet=match.group() if match else None,
            expires=int(datetime.fromisoformat(msg["created_at"]).timestamp())+3600))
    # Older APKs only understand a single reminder.
    alerts.sort(key=lambda a: a["expires"])
    return jsonify(owner=user_id, reminder=alerts[-1] if alerts else None, alerts=alerts)


@app.get("/api/class-reminders")
def get_class_reminders():
    with get_db() as conn:
        return jsonify(class_settings(conn,bid=block_for(conn,g.user["id"])))


@app.post("/api/admin/class-reminders")
def save_class_reminders():
    data = get_json_body()
    with get_db() as conn:
        if "paused" in data:
            if not isinstance(data["paused"], bool):
                return jsonify(error="Choose pause or resume."), 400
            resume = data.get("resume_on", "") if data["paused"] else ""
            if resume != "":
                try:
                    day = datetime.strptime(resume, "%Y-%m-%d").date()
                    if day.isoformat() != resume or day <= datetime.now(PH_TZ).date():
                        raise ValueError
                except (ValueError, TypeError):
                    return jsonify(error="Choose a future date in Philippine time."), 400
            conn.execute("UPDATE class_settings SET paused=?, resume_on=? WHERE id=1",
                         (int(data["paused"]), resume))
        elif isinstance(data.get("links"), dict):
            bid = block_for(conn,g.user["id"])
            if not bid or data.get("block_id",bid)!=bid:
                return jsonify(error="Join a block first."),400
            names = {s["code"] for s in courses.catalogue(conn,bid)}
            prior = json.loads(conn.execute("SELECT meet_links FROM ilearn_blocks WHERE id=?",(bid,)).fetchone()[0])
            links = {k:prior[k] for k in courses.removed(conn,bid) if k in prior}
            for code, value in data["links"].items():
                if code not in names or not isinstance(value, str):
                    return jsonify(error="Invalid subject or link."), 400
                value = value.strip()
                if not value:
                    continue
                link = value.split("?")[0].split("#")[0].rstrip("/")
                if not MEET_URL.fullmatch(link):
                    return jsonify(error=f"Enter a Google Meet link for {code}."), 400
                links[code] = link
            conn.execute("UPDATE ilearn_blocks SET meet_links=? WHERE id=?", (json.dumps(links),bid))
        else:
            return jsonify(error="Missing class settings."), 400
        return jsonify(class_settings(conn,bid=block_for(conn,g.user["id"])))


@app.get("/api/join/course/<path:number>")
@app.get("/join/course/<path:number>")
@app.get("/api/join/<int:number>")
@app.get("/join/<int:number>")
def join_online_class(number):
    # Both the Android handoff and the URL resolver require an active session.
    resolve = request.path.startswith("/api/")
    user = g.user if resolve else _get_session_user()
    if not user:
        return redirect("/")
    code = f"IT {number}" if isinstance(number,int) else number
    testing = "test" in request.args
    if testing:
        try:
            valid = test_links.loads(request.args["test"], max_age=300) == [user["id"], code]
        except BadData:
            valid = False
        if not valid:
            return (jsonify(error="Invalid test link."), 403) if resolve else redirect("/")
    with get_db() as conn:
        settings = class_settings(conn,bid=block_for(conn,user["id"]))
    url = settings["links"].get(code) if testing or not settings["paused"] else None
    if resolve:
        return jsonify(url=url)
    if url and request.args.get("android") == "1" and MEET_URL.fullmatch(url):
        response = app.make_response(render_template(
            "meet.html", url=url, code=code, subject=settings["courses"][code], lookup="/lookup/" in url.lower()
        ))
    else:
        response = redirect(url or "/")
    response.headers["Cache-Control"] = "private, no-store"
    return response


def class_notification(lesson, diff, settings):
    code = lesson["course_code"]
    online = lesson["room"] == "OL"
    live = diff <= 0
    can_join = online and code in settings["links"]
    room = "Online" if online else lesson["room"]
    title = f"{'Starting now' if live else 'Up next'} · {code}"
    if not live:
        title += f" · In {diff} min"
    body = (f"{settings['courses'][code]}\n{lesson['start_time']} – {lesson['end_time']} · "
            f"{room} · {lesson['professor_name']}")
    if can_join:
        body += "\nJoin Google Meet"
    path = f"/join/{code[-4:]}" if re.fullmatch(r"IT 22[0-9]{2}",code) else "/join/course/"+quote(code,safe="")
    return title, body, path if can_join else "/"


def _check_and_send_class_reminders(now_ph=None):
    now_ph = now_ph or datetime.now(PH_TZ)
    today = now_ph.date().isoformat()
    with get_db() as conn:
        bids = [r[0] for r in conn.execute("SELECT DISTINCT block_id FROM schedule WHERE block_id IS NOT NULL AND day_of_week=?",
                                         (now_ph.strftime("%a").upper(),))]
    for bid in bids:
        with get_db() as conn:
            settings = class_settings(conn,today,bid=bid)
        if not settings["paused"]:
            _send_block_reminders(now_ph,today,bid,settings)


def _send_block_reminders(now_ph,today,bid,settings):
    woke_android = False
    for lesson in settings["lessons"]:
        if lesson["day_of_week"] != now_ph.strftime("%a").upper():
            continue
        start = _time_to_minutes(lesson["start_time"])
        diff = start - (now_ph.hour * 60 + now_ph.minute)
        online = lesson["room"] == "OL"
        # One minute of grace for a worker that wakes just after the minute boundary.
        live = online and -1 <= diff <= 0
        if not live and not 1 <= diff <= CLASS_REMINDER_LEAD_MINUTES:
            continue
        code = lesson["course_code"]
        key = f"{bid}|{today}|{code}|{lesson['start_time']}"
        with get_db() as conn:
            claimed = conn.execute(
                "INSERT OR IGNORE INTO class_reminder_log (reminder_key, sent_at) VALUES (?, ?)",
                (key + ("|live" if live else ""), now_iso()),
            )
            if not claimed.rowcount:
                continue

        # One silent wake covers simultaneous lessons. Keep Android's existing
        # timing: in-person before class, online when the meeting starts.
        if not woke_android and (live or not online):
            try:
                wake_android("",block_id=bid,classes=True)
                woke_android = True
            except Exception:
                logger.warning("Android class wake failed, relying on background checks")
        title, body, url = class_notification(lesson, diff, settings)
        expiry = _time_to_minutes(lesson["end_time"]) if live else start
        expires_at = now_ph.replace(hour=expiry // 60, minute=expiry % 60, second=0, microsecond=0)
        try:
            send_push_to_all_detailed(title, body, url,
                                      tag="class-" + key, expires_at=expires_at.timestamp(),block_id=bid)
        except Exception as exc:
            logger.warning("Class reminder push error: %s", exc)


def _class_reminder_loop():
    while True:
        try:
            _check_and_send_class_reminders()
        except Exception as exc:
            logger.warning("Class reminder loop error: %s", exc)
        time.sleep(60 - time.time() % 60)


def _start_class_reminder_thread():
    global _reminder_thread_started
    if _reminder_thread_started:
        return
    _reminder_thread_started = True
    t = threading.Thread(target=_class_reminder_loop, daemon=True, name="class-reminders")
    t.start()


init_db()
_start_class_reminder_thread()

if __name__ == "__main__":
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "5000"))
    debug = os.environ.get("FLASK_DEBUG", "").lower() in ("1", "true", "yes")
    app.run(host=host, port=port, debug=debug)
