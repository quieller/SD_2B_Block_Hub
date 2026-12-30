"""One-way upgrade of the original single-class hub. No client chooses this feed."""
import json

from block_subjects import normalize
from ilearn_blocks import code

ID = "sd2b-original"
NAMES = {
    "IT 2206":"Database Management System",
    "IT 2207":"Object Oriented Programming (Java)",
    "IT 2208":"Quantitative Method (incl. Modeling and Simulation)",
    "IT 2209":"Social and Professional Issues",
    "IT 2210":"Human Computer Interaction 2",
    "IT 2211":"Integrative Programming and Technologies 2",
}


def snapshot(db, checked=None):
    # Preserve the legacy external IDs. Both the incremental desktop uploader
    # and students' offline check marks refer to them.
    posts = [dict(row) for row in db.execute("""
        SELECT external_id,kind,title,course_code,due_at,body,source_url,posted_at
        FROM tasks ORDER BY updated_at DESC,external_id""")]
    latest = db.execute("SELECT MAX(updated_at) FROM tasks").fetchone()[0]
    db.execute("""UPDATE ilearn_blocks SET posts=?,updated_at=?,last_check=COALESCE(?,last_check)
                  WHERE id=?""",(json.dumps(posts,ensure_ascii=False),latest,checked,ID))


def upgrade(db):
    # Called once under the same transaction as creation of the membership tables.
    if not any(db.execute("SELECT 1 FROM "+table+" LIMIT 1").fetchone()
               for table in ("users","tasks","schedule")):
        return
    links = db.execute("SELECT links FROM class_settings WHERE id=1").fetchone()[0]
    db.execute("INSERT INTO ilearn_blocks(id,name,code,meet_links) VALUES (?,?,?,?)",
               (ID,"SD - 2B",code(),links))
    db.execute("""INSERT INTO ilearn_members(user_id,block_id)
                  SELECT id,? FROM users WHERE role='admin' AND is_banned=0""",(ID,))
    for table in ("schedule","modules","quizzes","admin_messages"):
        db.execute("UPDATE "+table+" SET block_id=? WHERE block_id IS NULL",(ID,))
    db.execute("DELETE FROM android_class_tests")
    db.execute("UPDATE class_settings SET links='{}' WHERE id=1")
    for row in db.execute("SELECT DISTINCT course_code,course_name FROM schedule WHERE block_id=?",(ID,)):
        key = normalize(row["course_code"])
        if key:
            db.execute("INSERT OR IGNORE INTO block_subjects(block_id,code,name) VALUES (?,?,?)",
                       (ID,key,row["course_name"] or NAMES.get(key,"")))
    # Previously the original site's seed bank used aliases for these courses.
    for row in db.execute("SELECT id,course_code FROM quizzes WHERE block_id=?",(ID,)):
        key = normalize(row["course_code"])
        alias = {"JAVA":"IT 2207","OOP":"IT 2207","PC 2211":"IT 2210","HCI":"IT 2210","INTEG":"IT 2211"}.get(key)
        if alias:
            db.execute("UPDATE quizzes SET course_code=? WHERE id=?",(alias,row["id"]))
    snapshot(db)
