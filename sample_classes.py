"""Example timetable used only in local automated tests."""
IT_SUBJECTS = {
    "IT 2206": "Database Management System",
    "IT 2207": "Object Oriented Programming (Java)",
    "IT 2208": "Quantitative Method (incl. Modeling and Simulation)",
    "IT 2209": "Social and Professional Issues",
    "IT 2210": "Human Computer Interaction 2",
    "IT 2211": "Integrative Programming and Technologies 2",
}
HARDCODED_SCHEDULE = [
    {"day_of_week": "MON", "start_time": "8:00 AM", "end_time": "9:00 AM", "course_code": "IT 2209", "room": "OL", "professor_name": "B. Belarmino", "course_name": ""},
    {"day_of_week": "MON", "start_time": "10:00 AM", "end_time": "12:00 PM", "course_code": "IT 2206", "room": "OL", "professor_name": "J. Opeña", "course_name": ""},
    {"day_of_week": "MON", "start_time": "4:00 PM", "end_time": "6:00 PM", "course_code": "IT 2211", "room": "OL", "professor_name": "J. Relova", "course_name": ""},
    {"day_of_week": "TUE", "start_time": "11:00 AM", "end_time": "1:00 PM", "course_code": "IT 2209", "room": "AV 406a", "professor_name": "B. Belarmino", "course_name": ""},
    {"day_of_week": "TUE", "start_time": "4:00 PM", "end_time": "7:00 PM", "course_code": "IT 2207", "room": "CL Oreta A", "professor_name": "E. Salvador", "course_name": ""},
    {"day_of_week": "WED", "start_time": "10:00 AM", "end_time": "12:00 PM", "course_code": "IT 2208", "room": "AV 402a", "professor_name": "K. Torrefiel", "course_name": ""},
    {"day_of_week": "WED", "start_time": "1:00 PM", "end_time": "4:00 PM", "course_code": "IT 2211", "room": "CL 1a", "professor_name": "J. Relova", "course_name": ""},
    {"day_of_week": "FRI", "start_time": "10:00 AM", "end_time": "1:00 PM", "course_code": "IT 2210", "room": "CL 1a", "professor_name": "J. Fabricio", "course_name": ""},
    {"day_of_week": "FRI", "start_time": "4:00 PM", "end_time": "7:00 PM", "course_code": "IT 2206", "room": "CL 2a", "professor_name": "J. Opeña", "course_name": ""},
    {"day_of_week": "SAT", "start_time": "7:00 AM", "end_time": "9:00 AM", "course_code": "IT 2210", "room": "OL", "professor_name": "J. Fabricio", "course_name": ""},
    {"day_of_week": "SAT", "start_time": "10:00 AM", "end_time": "11:00 AM", "course_code": "IT 2208", "room": "OL", "professor_name": "K. Torrefiel", "course_name": ""},
    {"day_of_week": "SAT", "start_time": "11:00 AM", "end_time": "1:00 PM", "course_code": "IT 2207", "room": "OL", "professor_name": "E. Salvador", "course_name": ""},
]

def populate(db,bid):
    db.executemany("INSERT INTO block_subjects(block_id,code,name) VALUES (?,?,?)",
                   [(bid,code,title) for code,title in IT_SUBJECTS.items()])
    db.executemany("""INSERT INTO schedule(block_id,course_code,day_of_week,start_time,end_time,room,professor_name)
                      VALUES(:bid,:course_code,:day_of_week,:start_time,:end_time,:room,:professor_name)""",
                   [dict(item,bid=bid) for item in HARDCODED_SCHEDULE])


def invite(db,with_classes=False):
    db.execute("INSERT OR IGNORE INTO ilearn_blocks(id,name,code) VALUES ('fixture','Sample','TESTINVITE')")
    if with_classes:
        populate(db,"fixture")
