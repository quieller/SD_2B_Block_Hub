"""Shared iLearnU feeds. Only the hub administrator controls block provisioning."""
from collections import defaultdict
import hashlib
import block_subjects as courses
import json
import re
import secrets
import time


def initialize(db):
    # Preserve memberships and snapshots when upgrading from student-owned feeds.
    # Retire all old upload keys. The administrator pairs each operator explicitly.
    db.execute("BEGIN IMMEDIATE")
    existing = {c["name"] for c in db.execute("PRAGMA table_info(ilearn_blocks)")}
    previous = "owner" in existing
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
    columns = {c["name"] for c in db.execute("PRAGMA table_info(ilearn_blocks)")}
    for column,definition in (("grant_operator","INTEGER NOT NULL DEFAULT 0"),("claim_hash","TEXT"),
                              ("claim_until","INTEGER"),("operator_id","TEXT")):
        if column not in columns:
            db.execute(f"ALTER TABLE ilearn_blocks ADD COLUMN {column} {definition}")
    db.execute("CREATE UNIQUE INDEX IF NOT EXISTS operator_claim ON ilearn_blocks(claim_hash)")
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
    return not existing


def code(length=10):
    return "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(length))


def normalize(value):
    return re.sub(r"[\s-]", "", str(value)).upper()


def digest(key):
    return hashlib.sha256(key.encode()).hexdigest()


def issue_setup(db, bid, *, grant_operator=False):
    # One-use private setup codes have a different length from public join codes.
    setup = code(16)
    db.execute("""UPDATE ilearn_blocks SET upload_hash=NULL, last_check=NULL,
                  claim_hash=NULL,claim_until=NULL,grant_operator=?,
                  pair_hash=?, pair_until=? WHERE id=?""", (int(grant_operator),digest(setup), int(time.time())+86400, bid))
    return setup


def revoke(db, bid):
    db.execute("""UPDATE ilearn_blocks SET upload_hash=NULL, pair_hash=NULL,
                  pair_until=NULL,last_check=NULL,claim_hash=NULL,claim_until=NULL,grant_operator=0 WHERE id=?""", (bid,))


def invitation(db, value):
    """Operator claims apply only to the newly created or explicitly paired block."""
    token = normalize(value)
    if len(token)==10:
        row = db.execute("SELECT id FROM ilearn_blocks WHERE code=? AND paused=0",(token,)).fetchone()
        if row:
            return row["id"],False
    if len(token)==16:
        row = db.execute("""SELECT id FROM ilearn_blocks WHERE claim_hash=? AND claim_until>?
                            AND upload_hash IS NOT NULL AND paused=0""",(digest(token),time.time())).fetchone()
        if row:
            return row["id"],True
    return None


def enroll(db, uid, invitation):
    # Called in the same write transaction as invitation lookup. An existing
    # membership must already be in the target block. Public codes never promote.
    bid,operator = invitation
    db.execute("INSERT OR IGNORE INTO ilearn_members(user_id,block_id) VALUES(?,?)",(uid,bid))
    if operator:
        row = db.execute("SELECT operator_id FROM ilearn_blocks WHERE id=?", (bid,)).fetchone()
        if row["operator_id"] and row["operator_id"]!=uid:
            db.execute("UPDATE ilearn_members SET is_admin=0 WHERE user_id=? AND block_id=?",
                       (row["operator_id"],bid))
        db.execute("UPDATE users SET reset_token_hash=NULL,reset_expires_at=NULL WHERE id=?", (uid,))
        db.execute("""UPDATE ilearn_members SET is_admin=1 WHERE user_id=? AND block_id=?
                      AND user_id IN (SELECT id FROM users WHERE role='student' AND is_banned=0)""",(uid,bid))
        db.execute("UPDATE ilearn_blocks SET operator_id=?,claim_hash=NULL,claim_until=NULL WHERE id=?",(uid,bid))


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
    result = []
    for row in db.execute("""
        SELECT id,name,code,paused,last_check,updated_at,upload_hash IS NOT NULL AS paired,
               claim_until>CAST(strftime('%s','now') AS INTEGER) AS awaiting_operator,
               CASE WHEN pair_until>? THEN pair_until END AS waiting_until,
               posts
        FROM ilearn_blocks WHERE (? IS NULL OR id=?) ORDER BY name""", (time.time(),scope,scope)):
        bid = row["id"]
        item = dict(row)
        posts = courses.visible_posts(db,bid,json.loads(item.pop("posts")))
        item.update(members=members[bid],count=len(posts),**courses.classroom(db,bid,posts))
        if scope is None:
            item["removed_subjects"] = [dict(code=k,name=v) for k,v in courses.removed(db,bid).items()]
        result.append(item)
    return result
