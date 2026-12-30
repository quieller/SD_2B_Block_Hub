"""Shared iLearnU feeds. Only the hub administrator controls block provisioning."""
from collections import defaultdict
import hashlib
import block_subjects as courses
import io
import json
import os
from pathlib import Path
import re
import secrets
import time
from urllib.parse import urlsplit
from zipfile import ZipFile, ZIP_DEFLATED


def initialize(db):
    # Preserve memberships and snapshots when upgrading from student-owned feeds.
    # Retire all old upload keys. The administrator pairs each operator explicitly.
    db.execute("BEGIN IMMEDIATE")
    previous = any(c["name"] == "owner" for c in db.execute("PRAGMA table_info(ilearn_blocks)"))
    if previous:
        db.execute("ALTER TABLE ilearn_members RENAME TO old_ilearn_members")
        db.execute("ALTER TABLE ilearn_blocks RENAME TO old_ilearn_blocks")
    db.execute("""CREATE TABLE IF NOT EXISTS ilearn_blocks (
        id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        code TEXT NOT NULL UNIQUE, upload_hash TEXT UNIQUE,
        pair_hash TEXT UNIQUE, pair_until INTEGER, paused INTEGER NOT NULL DEFAULT 0,
        last_check TEXT, updated_at TEXT, posts TEXT NOT NULL DEFAULT '[]'
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS ilearn_members (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        block_id TEXT NOT NULL REFERENCES ilearn_blocks(id) ON DELETE CASCADE,
        is_admin INTEGER NOT NULL DEFAULT 0
    )""")
    if not any(c["name"] == "is_admin" for c in db.execute("PRAGMA table_info(ilearn_members)")):
        db.execute("ALTER TABLE ilearn_members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0")
    if not any(c["name"] == "block_id" for c in db.execute("PRAGMA table_info(admin_messages)")):
        db.execute("ALTER TABLE admin_messages ADD COLUMN block_id TEXT")
    if previous:
        db.execute("""INSERT INTO ilearn_blocks(id,name,code,updated_at,posts)
            SELECT id,'Block ' || code,code,updated_at,posts FROM old_ilearn_blocks""")
        db.execute("INSERT INTO ilearn_members(user_id,block_id) SELECT user_id,block_id FROM old_ilearn_members")
        db.execute("DROP TABLE old_ilearn_members")
        db.execute("DROP TABLE old_ilearn_blocks")
    db.execute("CREATE INDEX IF NOT EXISTS ilearn_by_block ON ilearn_members(block_id)")


def code(length=10):
    return "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(length))


def normalize(value):
    return re.sub(r"[\s-]", "", str(value)).upper()


def digest(key):
    return hashlib.sha256(key.encode()).hexdigest()


def issue_setup(db, bid):
    # One-use private setup codes have a different length from public join codes.
    setup = code(16)
    db.execute("""UPDATE ilearn_blocks SET upload_hash=NULL, last_check=NULL,
                  pair_hash=?, pair_until=? WHERE id=?""", (digest(setup), int(time.time())+86400, bid))
    return setup


def revoke(db, bid):
    db.execute("""UPDATE ilearn_blocks SET upload_hash=NULL, pair_hash=NULL,
                  pair_until=NULL,last_check=NULL WHERE id=?""", (bid,))


def is_manager(db, uid, bid):
    return bool(db.execute("""SELECT 1 FROM ilearn_members m JOIN users u ON m.user_id=u.id
        WHERE m.user_id=? AND m.block_id=? AND m.is_admin=1 AND u.is_banned=0""", (uid,bid)).fetchone())


def overview(db, scope=None):
    members = defaultdict(list)
    for row in db.execute("""SELECT m.block_id,m.is_admin,u.id,u.role,u.username,u.display_name FROM ilearn_members m
                              JOIN users u ON u.id=m.user_id WHERE (? IS NULL OR m.block_id=?)
                              ORDER BY u.username""", (scope,scope)):
        role = "super_admin" if row["role"]=="admin" else "block_admin" if row["is_admin"] else "student"
        members[row["block_id"]].append(dict(id=row["id"], username=row["username"],
                                             name=row["display_name"], role=role))
    return [dict(row, members=members[row["id"]], **courses.classroom(db,row["id"])) for row in db.execute("""
        SELECT id,name,code,paused,last_check,updated_at,upload_hash IS NOT NULL AS paired,
               CASE WHEN pair_until>? THEN pair_until END AS waiting_until,
               json_array_length(posts) AS count
        FROM ilearn_blocks WHERE (? IS NULL OR id=?) ORDER BY name""", (time.time(),scope,scope))]


def package(local_origin):
    # Never take the public pairing destination from an arbitrary HTTP Host header.
    origin = os.environ.get("PUBLIC_URL", "").strip().rstrip("/")
    if not origin and os.environ.get("RAILWAY_PUBLIC_DOMAIN"):
        origin = "https://" + os.environ["RAILWAY_PUBLIC_DOMAIN"]
    if not origin and re.fullmatch(r"http://(127\.0\.0\.1|localhost)(:\d+)?", local_origin):
        origin = local_origin
    parsed = urlsplit(origin)
    if (not re.fullmatch(r"https?://[A-Za-z0-9.-]+(:\d+)?", origin) or
            (parsed.scheme != "https" and parsed.hostname not in ("127.0.0.1", "localhost"))):
        raise ValueError("Set PUBLIC_URL to the hub's HTTPS origin.")
    folder = Path(__file__).parent / "windows_scraper"
    buf = io.BytesIO()
    with ZipFile(buf, "w", ZIP_DEFLATED) as archive:
        archive.writestr("Start.cmd", (folder / "Start.cmd").read_text(encoding="utf-8").replace("\n", "\r\n"))
        for name in ("client.py", "reader.py"):
            archive.write(folder / name, name)
        archive.writestr("server.json", json.dumps({"origin": origin}))
    buf.seek(0)
    return buf
