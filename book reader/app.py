from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from flask import (
    Flask,
    abort,
    jsonify,
    render_template,
    request,
    send_file,
)

import db

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 250 * 1024 * 1024  # 250 MB max PDF upload

SAFE_FILENAME_RE = re.compile(r"^[a-f0-9]{32}\.(pdf|png|webp)$")
MAX_THUMB_BYTES = 2 * 1024 * 1024  # 2 MB max thumbnail

db.init_db()


def _safe_path(base_dir: Path, filename: str) -> Path | None:
    if not filename or not SAFE_FILENAME_RE.match(filename):
        return None
    resolved_base = base_dir.resolve()
    target = (resolved_base / filename).resolve()
    try:
        if not target.is_relative_to(resolved_base):
            return None
    except AttributeError:
        if str(resolved_base) not in str(target):
            return None
    return target


def _clean_title(raw_title: str | None, fallback_filename: str) -> str:
    if raw_title and raw_title.strip():
        return raw_title.strip()[:200]
    stem = Path(fallback_filename).stem
    stem = re.sub(r"[_]+", " ", stem)
    stem = re.sub(r"\s+", " ", stem).strip()
    return (stem or "Untitled PDF")[:200]


def _detect_thumb_ext(header: bytes) -> str | None:
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return ".webp"
    return None


def _save_thumbnail_file(file_storage) -> str | None:
    if file_storage is None or not file_storage.filename:
        return None
    data = file_storage.read(MAX_THUMB_BYTES + 1)
    if not data or len(data) > MAX_THUMB_BYTES:
        return None
    ext = _detect_thumb_ext(data[:16])
    if ext is None:
        return None
    thumb_name = f"{uuid.uuid4().hex}{ext}"
    target = _safe_path(db.THUMBS_DIR, thumb_name)
    if target is None:
        return None
    target.write_bytes(data)
    return thumb_name


def _remove_file_quietly(base_dir: Path, filename: str | None) -> None:
    if not filename:
        return
    target = _safe_path(base_dir, filename)
    if target is None:
        return
    try:
        if target.exists() and target.is_file():
            target.unlink()
    except OSError:
        pass


def _parse_json_body() -> dict[str, Any]:
    parsed = request.get_json(silent=True)
    if isinstance(parsed, dict):
        return parsed
    raw = request.get_data(as_text=True)
    if not raw:
        return {}
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else {}
    except (ValueError, TypeError):
        return {}


@app.template_filter("reltime")
def format_reltime(iso_str: str | None) -> str:
    if not iso_str:
        return ""
    try:
        dt = datetime.fromisoformat(iso_str.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        now = datetime.now(timezone.utc)
        seconds = int((now - dt).total_seconds())
        if seconds < 45:
            return "just now"
        if seconds < 3600:
            return f"{max(1, seconds // 60)}m ago"
        if seconds < 86400:
            return f"{seconds // 3600}h ago"
        days = seconds // 86400
        if days < 14:
            return f"{days}d ago"
        return dt.strftime("%b %d").replace(" 0", " ")
    except ValueError:
        return ""


@app.template_filter("filesize")
def format_filesize(size_bytes: int | None) -> str:
    size = max(0, int(size_bytes or 0))
    if size < 1024:
        return f"{size} B"
    if size < 1024 * 1024:
        return f"{size / 1024:.0f} KB"
    return f"{size / (1024 * 1024):.1f} MB"


@app.errorhandler(413)
def handle_too_large(_err):
    if request.path.startswith("/api/"):
        return jsonify({"error": "File exceeds the 250 MB upload limit."}), 413
    return "File too large (max 250 MB).", 413


# ---------------------------------------------------------------------------
# Pages
# ---------------------------------------------------------------------------

@app.get("/")
def index():
    documents = db.list_documents(sort="recent")
    continue_reading = db.get_continue_reading()
    return render_template(
        "index.html",
        documents=documents,
        continue_reading=continue_reading,
    )


@app.get("/read/<int:doc_id>")
def reader(doc_id: int):
    doc = db.mark_document_opened(doc_id)
    if doc is None:
        abort(404)
    bookmarks = db.list_bookmarks(doc_id)
    other_docs = db.list_other_documents(doc_id)
    return render_template(
        "reader.html",
        doc=doc,
        bookmarks=bookmarks,
        other_docs=other_docs,
    )


# ---------------------------------------------------------------------------
# Static Runtime Files (Range-enabled PDFs & Thumbnails)
# ---------------------------------------------------------------------------

@app.get("/files/<filename>")
def serve_pdf(filename: str):
    if not filename.endswith(".pdf"):
        abort(404)
    target = _safe_path(db.UPLOADS_DIR, filename)
    if target is None or not target.is_file():
        abort(404)
    response = send_file(
        target,
        mimetype="application/pdf",
        conditional=True,
        etag=True,
        download_name=filename,
    )
    response.headers["Accept-Ranges"] = "bytes"
    response.headers["Cache-Control"] = "private, max-age=3600"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.get("/thumbs/<filename>")
def serve_thumbnail(filename: str):
    if not (filename.endswith(".png") or filename.endswith(".webp")):
        abort(404)
    target = _safe_path(db.THUMBS_DIR, filename)
    if target is None or not target.is_file():
        abort(404)
    mimetype = "image/webp" if filename.endswith(".webp") else "image/png"
    response = send_file(target, mimetype=mimetype, conditional=True, etag=True)
    response.headers["Cache-Control"] = "public, max-age=86400, immutable"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


# ---------------------------------------------------------------------------
# Documents API
# ---------------------------------------------------------------------------

@app.get("/api/documents")
def api_list_documents():
    category = request.args.get("category")
    query = request.args.get("q")
    sort = request.args.get("sort", "recent")
    docs = db.list_documents(category=category, query=query, sort=sort)
    return jsonify(
        {
            "documents": docs,
            "continue_reading": db.get_continue_reading(),
        }
    )


@app.post("/api/documents")
def api_upload_document():
    if "file" not in request.files:
        return jsonify({"error": "No PDF file provided."}), 400

    uploaded = request.files["file"]
    original_name = uploaded.filename or ""
    if not original_name.lower().endswith(".pdf"):
        return jsonify({"error": "Only .pdf files are supported."}), 400

    header = uploaded.stream.read(5)
    uploaded.stream.seek(0)
    if header != b"%PDF-":
        return jsonify({"error": "File is not a valid PDF (missing %PDF- header)."}), 400

    safe_name = f"{uuid.uuid4().hex}.pdf"
    target = _safe_path(db.UPLOADS_DIR, safe_name)
    if target is None:
        return jsonify({"error": "Could not prepare storage path."}), 500

    uploaded.save(target)
    file_size = target.stat().st_size

    thumb_name = _save_thumbnail_file(request.files.get("thumbnail"))

    category = (request.form.get("category") or "book").strip().lower()
    if category not in db.VALID_CATEGORIES:
        category = "book"

    try:
        page_count = max(0, int(request.form.get("page_count") or 0))
    except (TypeError, ValueError):
        page_count = 0

    title = _clean_title(request.form.get("title"), original_name)

    doc = db.create_document(
        title=title,
        filename=safe_name,
        thumbnail_path=thumb_name,
        category=category,
        page_count=page_count,
        file_size=file_size,
    )
    return jsonify({"document": doc}), 201


@app.get("/api/documents/<int:doc_id>")
def api_get_document(doc_id: int):
    doc = db.get_document(doc_id)
    if doc is None:
        return jsonify({"error": "Document not found."}), 404
    return jsonify({"document": doc})


@app.patch("/api/documents/<int:doc_id>")
def api_update_document(doc_id: int):
    data = _parse_json_body()
    title = data.get("title") if "title" in data else None
    category = data.get("category") if "category" in data else None

    if title is not None and not str(title).strip():
        return jsonify({"error": "Title cannot be empty."}), 400
    if category is not None and category not in db.VALID_CATEGORIES:
        return jsonify({"error": "Category must be 'book' or 'module'."}), 400

    doc = db.update_document_meta(
        doc_id,
        title=str(title) if title is not None else None,
        category=category,
    )
    if doc is None:
        return jsonify({"error": "Document not found."}), 404
    return jsonify({"document": doc, "continue_reading": db.get_continue_reading()})


@app.post("/api/documents/<int:doc_id>/thumbnail")
def api_upload_thumbnail(doc_id: int):
    if db.get_document(doc_id) is None:
        return jsonify({"error": "Document not found."}), 404
    thumb_name = _save_thumbnail_file(request.files.get("thumbnail"))
    if thumb_name is None:
        return jsonify({"error": "Invalid thumbnail image."}), 400
    old_thumb = db.set_document_thumbnail(doc_id, thumb_name)
    if old_thumb:
        _remove_file_quietly(db.THUMBS_DIR, old_thumb)
    return jsonify({"thumbnail_url": f"/thumbs/{thumb_name}"})


@app.post("/api/documents/<int:doc_id>/progress")
def api_save_progress(doc_id: int):
    payload = _parse_json_body()
    doc = db.update_document_progress(doc_id, payload)
    if doc is None:
        return jsonify({"error": "Document not found."}), 404
    return jsonify({"ok": True, "document": doc})


@app.post("/api/documents/<int:doc_id>/reset")
def api_reset_progress(doc_id: int):
    doc = db.reset_document_progress(doc_id)
    if doc is None:
        return jsonify({"error": "Document not found."}), 404
    return jsonify({"document": doc, "continue_reading": db.get_continue_reading()})


@app.delete("/api/documents/<int:doc_id>")
def api_delete_document(doc_id: int):
    removed = db.delete_document(doc_id)
    if removed is None:
        return jsonify({"error": "Document not found."}), 404
    _remove_file_quietly(db.UPLOADS_DIR, removed.get("filename"))
    _remove_file_quietly(db.THUMBS_DIR, removed.get("thumbnail_path"))
    return jsonify({"ok": True, "continue_reading": db.get_continue_reading()})


@app.get("/api/documents/<int:doc_id>/others")
def api_list_others(doc_id: int):
    if db.get_document(doc_id) is None:
        return jsonify({"error": "Document not found."}), 404
    return jsonify({"documents": db.list_other_documents(doc_id)})


# ---------------------------------------------------------------------------
# Bookmarks API
# ---------------------------------------------------------------------------

@app.get("/api/documents/<int:doc_id>/bookmarks")
def api_list_bookmarks(doc_id: int):
    if db.get_document(doc_id) is None:
        return jsonify({"error": "Document not found."}), 404
    return jsonify({"bookmarks": db.list_bookmarks(doc_id)})


@app.post("/api/documents/<int:doc_id>/bookmarks")
def api_create_bookmark(doc_id: int):
    payload = _parse_json_body()
    try:
        page_number = int(payload.get("page_number"))
    except (TypeError, ValueError):
        return jsonify({"error": "Valid page_number is required."}), 400
    note = str(payload.get("note") or "")

    if payload.get("action") == "toggle":
        existing = [b for b in db.list_bookmarks(doc_id) if b["page_number"] == page_number]
        if existing:
            db.delete_bookmark_by_page(doc_id, page_number)
            return jsonify({"bookmarked": False, "bookmarks": db.list_bookmarks(doc_id)})

    bm = db.upsert_bookmark(doc_id, page_number, note)
    if bm is None:
        return jsonify({"error": "Document not found."}), 404
    return jsonify({"bookmarked": True, "bookmark": bm, "bookmarks": db.list_bookmarks(doc_id)}), 201


@app.patch("/api/documents/<int:doc_id>/bookmarks/<int:bookmark_id>")
def api_update_bookmark(doc_id: int, bookmark_id: int):
    payload = _parse_json_body()
    note = str(payload.get("note") or "")
    bm = db.update_bookmark_note(doc_id, bookmark_id, note)
    if bm is None:
        return jsonify({"error": "Bookmark not found."}), 404
    return jsonify({"bookmark": bm})


@app.delete("/api/documents/<int:doc_id>/bookmarks/<int:bookmark_id>")
def api_delete_bookmark(doc_id: int, bookmark_id: int):
    deleted = db.delete_bookmark(doc_id, bookmark_id)
    if not deleted:
        return jsonify({"error": "Bookmark not found."}), 404
    return jsonify({"ok": True, "bookmarks": db.list_bookmarks(doc_id)})


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
