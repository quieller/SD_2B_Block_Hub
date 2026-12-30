"""Subject lists belong to blocks, independently of iLearnU and of quiz titles."""
import json
import re
from datetime import datetime


def initialize(db):
    # Old timetable rows have no owner. Never assign them to a new block by default.
    for table in ("schedule", "modules", "quizzes"):
        if not any(c["name"] == "block_id" for c in db.execute(f"PRAGMA table_info({table})")):
            db.execute(f"ALTER TABLE {table} ADD COLUMN block_id TEXT")
    db.execute("CREATE INDEX IF NOT EXISTS schedule_block ON schedule(block_id)")
    for col, default in (("imported_subjects","[]"), ("meet_links","{}")):
        if not any(c["name"] == col for c in db.execute("PRAGMA table_info(ilearn_blocks)")):
            db.execute(f"ALTER TABLE ilearn_blocks ADD COLUMN {col} TEXT NOT NULL DEFAULT '{default}'")
    db.execute("""CREATE TABLE IF NOT EXISTS block_subjects (
        block_id TEXT NOT NULL REFERENCES ilearn_blocks(id) ON DELETE CASCADE,
        code TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(block_id,code))""")

    # A super admin can suppress a course without destroying its timetable or
    # study data. Keep the decision independent of each incoming snapshot.
    db.execute("""CREATE TABLE IF NOT EXISTS removed_subjects (
        block_id TEXT NOT NULL REFERENCES ilearn_blocks(id) ON DELETE CASCADE,
        code TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(block_id,code))""")


def removed(db,bid):
    return {r["code"]:r["name"] for r in db.execute(
        "SELECT code,name FROM removed_subjects WHERE block_id=? ORDER BY code",(bid,))}


def visible_posts(db,bid,posts):
    if not posts:
        return []
    excluded = removed(db,bid)
    return [p for p in posts if normalize(p["course_code"]) not in excluded] if excluded else posts


def normalize(raw):
    label = re.sub(r"^#\d+\s*-\s*", "", str(raw or "").strip())
    base = re.sub(r"\s*\(.+\)\s*$", "", label).strip()
    code = " ".join(base.upper().split())
    # Accept different spacing in course numbers without mapping aliases to another program.
    return re.sub(r"^([A-Z]{2,})[-\s]*(\d)", r"\1 \2", code)


def catalogue(db, bid, posts=None):
    if not bid:
        return []
    info = db.execute("SELECT imported_subjects,paused,posts FROM ilearn_blocks WHERE id=?", (bid,)).fetchone()
    if not info:
        return []
    entries = {}
    if not info["paused"]:
        labels = json.loads(info["imported_subjects"])
        labels.extend(p["course_code"] for p in (posts if posts is not None else json.loads(info["posts"])))
        for label in labels:
            code = normalize(label)
            if not code:
                continue
            match = re.search(r"\((.+)\)\s*$",label)
            name = match.group(1).strip() if match else ""
            if code not in entries or (name and not entries[code]["name"]):
                entries[code] = dict(code=code,name=name,manual=False,imported=True)
    for row in db.execute("SELECT code,name FROM block_subjects WHERE block_id=?", (bid,)):
        code = row["code"]
        entries[code] = dict(code=code,name=row["name"] or entries.get(code,{}).get("name",""),
                             manual=True,imported=code in entries)
    for code in removed(db,bid):
        entries.pop(code,None)
    return sorted(entries.values(), key=lambda item:item["code"])


def timetable(db,bid,subjects):
    if not bid or not subjects:
        return []
    names = {s["code"]:s["name"] for s in subjects}
    return [dict(r,course_name=names[r["course_code"]]) for r in db.execute(
        "SELECT id,course_code,day_of_week,start_time,end_time,room,professor_name "
        "FROM schedule WHERE block_id=? ORDER BY id",(bid,)) if r["course_code"] in names]


def classroom(db,bid,posts=None):
    subjects = catalogue(db,bid,posts)
    return dict(subjects=subjects,schedule=timetable(db,bid,subjects))


def change(db,bid,action,data):
    """Validate before writing. Caller already holds the block authorization transaction."""
    if action == "remove_class":
        if type(data.get("id")) is not int or not db.execute(
                "DELETE FROM schedule WHERE id=? AND block_id=?",(data["id"],bid)).rowcount:
            return "Class time no longer available."
        return
    raw = data.get("code")
    if not isinstance(raw,str) or not normalize(raw):
        return "Enter a subject code."
    code = normalize(raw)
    current = {s["code"]:s for s in catalogue(db,bid)}
    if action == "archive_subject":
        if code not in current:
            return "Subject no longer available. Refresh the list."
        db.execute("INSERT INTO removed_subjects(block_id,code,name) VALUES(?,?,?)",
                   (bid,code,current[code]["name"]))
        return
    excluded = removed(db,bid)
    if action == "restore_subject":
        if code not in excluded:
            return "This subject is no longer in the removed list."
        db.execute("DELETE FROM removed_subjects WHERE block_id=? AND code=?",(bid,code))
        # Keep Restore useful even if the scraper has since deselected this class.
        if not any(s["code"]==code for s in catalogue(db,bid)):
            db.execute("INSERT INTO block_subjects(block_id,code,name) VALUES(?,?,?)",(bid,code,excluded[code]))
        return
    if code in excluded:
        return "This subject was removed. A super admin can restore it in Removed subjects."
    if len(code)>40:
        return "Enter a subject code up to 40 characters."
    if action == "save_subject":
        name = data.get("name","")
        if not isinstance(name,str) or len(name.strip())>120 or not any(c.isalnum() for c in code):
            return "Check the code and use a title up to 120 characters."
        if code in current and current[code]["manual"] and not data.get("edit"):
            return "That subject already exists. Choose Edit to change its title."
        if data.get("edit") and code not in current:
            return "Subject no longer available. Refresh the list."
        db.execute("""INSERT INTO block_subjects(block_id,code,name) VALUES(?,?,?)
                      ON CONFLICT(block_id,code) DO UPDATE SET name=excluded.name""",
                   (bid,code," ".join(name.split())))
    elif action == "remove_subject":
        if code not in current or not current[code]["manual"]:
            return "Only manually added subjects can be removed here."
        db.execute("DELETE FROM block_subjects WHERE block_id=? AND code=?", (bid,code))
        if not current[code]["imported"]:
            db.execute("DELETE FROM schedule WHERE block_id=? AND course_code=?", (bid,code))
            links = json.loads(db.execute("SELECT meet_links FROM ilearn_blocks WHERE id=?", (bid,)).fetchone()[0])
            links.pop(code,None)
            db.execute("UPDATE ilearn_blocks SET meet_links=? WHERE id=?", (json.dumps(links),bid))
    elif action == "add_class":
        day = data.get("day")
        if code not in current or day not in ("MON","TUE","WED","THU","FRI","SAT","SUN"):
            return "Choose a subject and day."
        try:
            start,end = (datetime.strptime(data[key],"%H:%M") for key in ("start","end"))
        except (ValueError,TypeError,KeyError):
            return "Enter both class times."
        if end<=start:
            return "End time must be after start time."
        room,prof = data.get("room",""),data.get("professor","")
        if not all(isinstance(t,str) and len(t)<=80 for t in (room,prof)):
            return "Room and teacher names must each fit in 80 characters."
        first,last = (t.strftime("%I:%M %p").lstrip("0") for t in (start,end))
        if db.execute("SELECT 1 FROM schedule WHERE block_id=? AND course_code=? AND day_of_week=? AND start_time=?",
                      (bid,code,day,first)).fetchone():
            return "That class time already exists."
        db.execute("""INSERT INTO schedule(block_id,course_code,day_of_week,start_time,end_time,room,professor_name)
                      VALUES(?,?,?,?,?,?,?)""",(bid,code,day,first,last,"OL" if room.strip().lower() in ("online","ol") else room.strip(),prof.strip()))
    else:
        return "Unknown subject change."
