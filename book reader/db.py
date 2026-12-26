from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
THUMBS_DIR = DATA_DIR / "thumbs"
DB_PATH = DATA_DIR / "library.db"

VALID_CATEGORIES = ("book", "module")
VALID_FIT_MODES = ("auto", "width", "page", "custom")
VALID_VIEW_MODES = ("continuous", "single")
VALID_THEMES = ("paper", "white", "night")


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def ensure_directories() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    THUMBS_DIR.mkdir(parents=True, exist_ok=True)


def get_connection() -> sqlite3.Connection:
    ensure_directories()
    conn = sqlite3.connect(DB_PATH, timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


def init_db() -> None:
    ensure_directories()
    with get_connection() as conn:
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS documents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                filename TEXT NOT NULL UNIQUE,
                thumbnail_path TEXT,
                category TEXT NOT NULL DEFAULT 'book' CHECK (category IN ('book', 'module')),
                page_count INTEGER NOT NULL DEFAULT 0,
                current_page INTEGER NOT NULL DEFAULT 1,
                scroll_ratio REAL NOT NULL DEFAULT 0.0,
                zoom REAL NOT NULL DEFAULT 1.0,
                fit_mode TEXT NOT NULL DEFAULT 'auto' CHECK (fit_mode IN ('auto', 'width', 'page', 'custom')),
                view_mode TEXT NOT NULL DEFAULT 'continuous' CHECK (view_mode IN ('continuous', 'single')),
                theme TEXT NOT NULL DEFAULT 'paper' CHECK (theme IN ('paper', 'white', 'night')),
                night_invert INTEGER NOT NULL DEFAULT 0 CHECK (night_invert IN (0, 1)),
                file_size INTEGER NOT NULL DEFAULT 0,
                added_at TEXT NOT NULL,
                last_opened_at TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS bookmarks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                document_id INTEGER NOT NULL,
                page_number INTEGER NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                FOREIGN KEY (document_id) REFERENCES documents (id) ON DELETE CASCADE,
                UNIQUE (document_id, page_number)
            )
            """
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_last_opened ON documents (last_opened_at DESC)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_category ON documents (category)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_bookmarks_doc_page ON bookmarks (document_id, page_number)"
        )
        conn.commit()


def default_prefs_for_category(category: str) -> dict[str, Any]:
    if category == "module":
        return {
            "fit_mode": "width",
            "view_mode": "continuous",
            "theme": "white",
            "zoom": 1.0,
            "night_invert": 0,
        }
    return {
        "fit_mode": "auto",
        "view_mode": "continuous",
        "theme": "paper",
        "zoom": 1.0,
        "night_invert": 0,
    }


def _row_to_doc(row: sqlite3.Row | None) -> dict[str, Any] | None:
    if row is None:
        return None
    d = dict(row)
    d["night_invert"] = bool(d.get("night_invert", 0))
    page_count = int(d.get("page_count") or 0)
    current_page = int(d.get("current_page") or 1)
    scroll_ratio = float(d.get("scroll_ratio") or 0.0)
    if page_count > 0:
        if current_page >= page_count and scroll_ratio >= 0.9:
            pct = 100.0
        elif current_page <= 1 and scroll_ratio <= 0.01 and not d.get("last_opened_at"):
            pct = 0.0
        else:
            pct = ((current_page - 1) + max(0.0, min(1.0, scroll_ratio))) / page_count * 100.0
            if d.get("last_opened_at") and pct < 1.0 and page_count > 1:
                pct = max(pct, (current_page / page_count) * 100.0)
    else:
        pct = 0.0
    d["progress_pct"] = round(max(0.0, min(100.0, pct)), 1)
    d["thumbnail_url"] = f"/thumbs/{d['thumbnail_path']}" if d.get("thumbnail_path") else None
    d["file_url"] = f"/files/{d['filename']}"
    return d


def list_documents(
    category: str | None = None,
    query: str | None = None,
    sort: str = "recent",
) -> list[dict[str, Any]]:
    clauses: list[str] = []
    params: list[Any] = []

    if category in VALID_CATEGORIES:
        clauses.append("category = ?")
        params.append(category)

    if query and query.strip():
        clauses.append("LOWER(title) LIKE ?")
        params.append(f"%{query.strip().lower()}%")

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

    if sort == "title":
        order_sql = "ORDER BY LOWER(title) ASC, id DESC"
    elif sort == "added":
        order_sql = "ORDER BY added_at DESC, id DESC"
    elif sort == "progress":
        order_sql = (
            "ORDER BY "
            "CASE WHEN page_count > 0 AND last_opened_at IS NOT NULL "
            "THEN (CAST(current_page - 1 AS REAL) + scroll_ratio) / page_count "
            "ELSE -1.0 END DESC, "
            "COALESCE(last_opened_at, added_at) DESC"
        )
    else:
        order_sql = (
            "ORDER BY CASE WHEN last_opened_at IS NULL THEN 1 ELSE 0 END ASC, "
            "last_opened_at DESC, added_at DESC, id DESC"
        )

    with get_connection() as conn:
        rows = conn.execute(f"SELECT * FROM documents {where_sql} {order_sql}", params).fetchall()
    return [_row_to_doc(r) for r in rows if r is not None]


def get_continue_reading() -> dict[str, Any] | None:
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT * FROM documents
            WHERE last_opened_at IS NOT NULL
            ORDER BY last_opened_at DESC, id DESC
            LIMIT 1
            """
        ).fetchone()
    return _row_to_doc(row)


def get_document(doc_id: int) -> dict[str, Any] | None:
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return _row_to_doc(row)


def list_other_documents(exclude_id: int) -> list[dict[str, Any]]:
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT * FROM documents
            WHERE id != ?
            ORDER BY CASE WHEN last_opened_at IS NULL THEN 1 ELSE 0 END ASC,
                     last_opened_at DESC, added_at DESC, id DESC
            """,
            (exclude_id,),
        ).fetchall()
    return [_row_to_doc(r) for r in rows if r is not None]


def create_document(
    *,
    title: str,
    filename: str,
    thumbnail_path: str | None,
    category: str,
    page_count: int,
    file_size: int,
) -> dict[str, Any]:
    cat = category if category in VALID_CATEGORIES else "book"
    prefs = default_prefs_for_category(cat)
    now = utc_now_iso()

    with get_connection() as conn:
        cur = conn.execute(
            """
            INSERT INTO documents (
                title, filename, thumbnail_path, category, page_count,
                current_page, scroll_ratio, zoom, fit_mode, view_mode,
                theme, night_invert, file_size, added_at, last_opened_at
            ) VALUES (?, ?, ?, ?, ?, 1, 0.0, ?, ?, ?, ?, ?, ?, ?, NULL)
            """,
            (
                title.strip(),
                filename,
                thumbnail_path,
                cat,
                max(0, int(page_count or 0)),
                prefs["zoom"],
                prefs["fit_mode"],
                prefs["view_mode"],
                prefs["theme"],
                prefs["night_invert"],
                max(0, int(file_size or 0)),
                now,
            ),
        )
        doc_id = cur.lastrowid
        conn.commit()
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return _row_to_doc(row)  # type: ignore[return-value]


def update_document_meta(
    doc_id: int,
    *,
    title: str | None = None,
    category: str | None = None,
) -> dict[str, Any] | None:
    with get_connection() as conn:
        existing = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if existing is None:
            return None

        updates: list[str] = []
        params: list[Any] = []

        if title is not None and title.strip():
            updates.append("title = ?")
            params.append(title.strip()[:200])

        if category in VALID_CATEGORIES and category != existing["category"]:
            updates.append("category = ?")
            params.append(category)
            # Only switch reader defaults automatically if the document has never been opened.
            if existing["last_opened_at"] is None:
                prefs = default_prefs_for_category(category)
                updates.extend(["fit_mode = ?", "theme = ?", "zoom = ?"])
                params.extend([prefs["fit_mode"], prefs["theme"], prefs["zoom"]])

        if updates:
            params.append(doc_id)
            conn.execute(f"UPDATE documents SET {', '.join(updates)} WHERE id = ?", params)
            conn.commit()

        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return _row_to_doc(row)


def set_document_thumbnail(doc_id: int, thumbnail_path: str) -> str | None:
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT thumbnail_path FROM documents WHERE id = ?", (doc_id,)
        ).fetchone()
        if existing is None:
            return None
        old_thumb = existing["thumbnail_path"]
        conn.execute(
            "UPDATE documents SET thumbnail_path = ? WHERE id = ?",
            (thumbnail_path, doc_id),
        )
        conn.commit()
    return old_thumb


def mark_document_opened(doc_id: int) -> dict[str, Any] | None:
    now = utc_now_iso()
    with get_connection() as conn:
        cur = conn.execute(
            "UPDATE documents SET last_opened_at = ? WHERE id = ?",
            (now, doc_id),
        )
        if cur.rowcount == 0:
            return None
        conn.commit()
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return _row_to_doc(row)


def update_document_progress(doc_id: int, payload: dict[str, Any]) -> dict[str, Any] | None:
    with get_connection() as conn:
        existing = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if existing is None:
            return None

        updates: list[str] = []
        params: list[Any] = []

        page_count = existing["page_count"]
        if "page_count" in payload and payload["page_count"] is not None:
            try:
                pc = int(payload["page_count"])
                if pc > 0:
                    page_count = pc
                    updates.append("page_count = ?")
                    params.append(pc)
            except (TypeError, ValueError):
                pass

        if "current_page" in payload and payload["current_page"] is not None:
            try:
                cp = int(payload["current_page"])
                cp = max(1, cp)
                if page_count > 0:
                    cp = min(cp, page_count)
                updates.append("current_page = ?")
                params.append(cp)
            except (TypeError, ValueError):
                pass

        if "scroll_ratio" in payload and payload["scroll_ratio"] is not None:
            try:
                sr = float(payload["scroll_ratio"])
                if sr == sr:  # guard against NaN
                    sr = max(0.0, min(1.0, sr))
                    updates.append("scroll_ratio = ?")
                    params.append(round(sr, 5))
            except (TypeError, ValueError):
                pass

        if "zoom" in payload and payload["zoom"] is not None:
            try:
                z = float(payload["zoom"])
                if z == z:
                    z = max(0.35, min(4.0, z))
                    updates.append("zoom = ?")
                    params.append(round(z, 3))
            except (TypeError, ValueError):
                pass

        if payload.get("fit_mode") in VALID_FIT_MODES:
            updates.append("fit_mode = ?")
            params.append(payload["fit_mode"])

        if payload.get("view_mode") in VALID_VIEW_MODES:
            updates.append("view_mode = ?")
            params.append(payload["view_mode"])

        if payload.get("theme") in VALID_THEMES:
            updates.append("theme = ?")
            params.append(payload["theme"])

        if "night_invert" in payload and payload["night_invert"] is not None:
            updates.append("night_invert = ?")
            params.append(1 if payload["night_invert"] else 0)

        updates.append("last_opened_at = ?")
        params.append(utc_now_iso())

        params.append(doc_id)
        conn.execute(f"UPDATE documents SET {', '.join(updates)} WHERE id = ?", params)
        conn.commit()
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return _row_to_doc(row)


def reset_document_progress(doc_id: int) -> dict[str, Any] | None:
    with get_connection() as conn:
        cur = conn.execute(
            """
            UPDATE documents
            SET current_page = 1, scroll_ratio = 0.0, last_opened_at = NULL
            WHERE id = ?
            """,
            (doc_id,),
        )
        if cur.rowcount == 0:
            return None
        conn.commit()
        row = conn.execute("SELECT * FROM documents WHERE id = ?", (doc_id,)).fetchone()
    return _row_to_doc(row)


def delete_document(doc_id: int) -> dict[str, Any] | None:
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT id, filename, thumbnail_path FROM documents WHERE id = ?",
            (doc_id,),
        ).fetchone()
        if existing is None:
            return None
        conn.execute("DELETE FROM documents WHERE id = ?", (doc_id,))
        conn.commit()
    return dict(existing)


def list_bookmarks(doc_id: int) -> list[dict[str, Any]]:
    with get_connection() as conn:
        rows = conn.execute(
            """
            SELECT id, document_id, page_number, note, created_at
            FROM bookmarks
            WHERE document_id = ?
            ORDER BY page_number ASC, id ASC
            """,
            (doc_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def upsert_bookmark(doc_id: int, page_number: int, note: str = "") -> dict[str, Any] | None:
    clean_note = (note or "").strip()[:240]
    page = max(1, int(page_number))
    now = utc_now_iso()
    with get_connection() as conn:
        doc = conn.execute("SELECT id, page_count FROM documents WHERE id = ?", (doc_id,)).fetchone()
        if doc is None:
            return None
        if doc["page_count"] and doc["page_count"] > 0:
            page = min(page, int(doc["page_count"]))

        existing = conn.execute(
            "SELECT id FROM bookmarks WHERE document_id = ? AND page_number = ?",
            (doc_id, page),
        ).fetchone()

        if existing:
            conn.execute(
                "UPDATE bookmarks SET note = ? WHERE id = ?",
                (clean_note, existing["id"]),
            )
            bookmark_id = existing["id"]
        else:
            cur = conn.execute(
                """
                INSERT INTO bookmarks (document_id, page_number, note, created_at)
                VALUES (?, ?, ?, ?)
                """,
                (doc_id, page, clean_note, now),
            )
            bookmark_id = cur.lastrowid

        conn.commit()
        row = conn.execute(
            "SELECT id, document_id, page_number, note, created_at FROM bookmarks WHERE id = ?",
            (bookmark_id,),
        ).fetchone()
    return dict(row) if row else None


def update_bookmark_note(doc_id: int, bookmark_id: int, note: str) -> dict[str, Any] | None:
    clean_note = (note or "").strip()[:240]
    with get_connection() as conn:
        cur = conn.execute(
            "UPDATE bookmarks SET note = ? WHERE id = ? AND document_id = ?",
            (clean_note, bookmark_id, doc_id),
        )
        if cur.rowcount == 0:
            return None
        conn.commit()
        row = conn.execute(
            "SELECT id, document_id, page_number, note, created_at FROM bookmarks WHERE id = ?",
            (bookmark_id,),
        ).fetchone()
    return dict(row) if row else None


def delete_bookmark(doc_id: int, bookmark_id: int) -> bool:
    with get_connection() as conn:
        cur = conn.execute(
            "DELETE FROM bookmarks WHERE id = ? AND document_id = ?",
            (bookmark_id, doc_id),
        )
        conn.commit()
        return cur.rowcount > 0


def delete_bookmark_by_page(doc_id: int, page_number: int) -> bool:
    with get_connection() as conn:
        cur = conn.execute(
            "DELETE FROM bookmarks WHERE document_id = ? AND page_number = ?",
            (doc_id, int(page_number)),
        )
        conn.commit()
        return cur.rowcount > 0
