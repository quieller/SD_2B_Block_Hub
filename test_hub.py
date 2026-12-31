"""Run with python -m unittest test_hub. Never use the live database or send push."""
import os
import tempfile
import unittest
from unittest.mock import patch


class HubTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        global hub
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        with patch.dict(os.environ, DATA_DIR=temp.name,
                        SECRET_KEY="local-test-only"), patch("threading.Thread.start"):
            import app as hub
            hub.app.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
            hub.init_db()

    def setUp(self):
        hub._RATE_BUCKETS.clear()
        hub.ARENA_ROOMS.clear()
        with hub.get_db() as conn:
            for table in ("attempts", "users", "members", "admin_messages", "android_devices", "ilearn_blocks", "push_subscriptions"):
                conn.execute(f"DELETE FROM {table}")
        self.guest = hub.app.test_client()
        self.admin, self.aid = self.register("officer")
        self.student, self.sid = self.register("student")
        result = hub.app.test_cli_runner().invoke(args=["set-role", "officer", "admin"])
        self.assertEqual(result.exit_code, 0, result.output)
        self.assertEqual(self.admin.get("/api/admin/stats").status_code, 401)
        self.admin.post("/api/auth/login", json=dict(username="officer", password="test-password"))

    def register(self, username):
        from sample_classes import invite
        with hub.get_db() as db:
            invite(db)
        client = hub.app.test_client()
        res = client.post("/api/auth/register", json=dict(
            username=username, display_name="Same Name", password="test-password",
            invite_code="test-invite", role="admin"))
        self.assertEqual(res.status_code, 201, res.data)
        with hub.get_db() as db:
            db.execute("DELETE FROM ilearn_blocks WHERE id='fixture'")
        return client, res.json["user"]["id"]

    def test_today_widget_is_personal_and_block_scoped(self):
        import json
        from sample_classes import invite
        route = "/api/android/today"
        self.assertEqual(self.guest.get(route).status_code, 401)
        with hub.get_db() as db:
            invite(db, with_classes=True)
            db.execute("INSERT INTO ilearn_members(user_id,block_id) VALUES (?,'fixture')",(self.sid,))
            posts = [
                dict(external_id="hw",course_code="IT 2209",kind="task",title="Reading",
                     due_at="January 14, 2027",body="private text",source_url="private link"),
                dict(external_id="notice",course_code="IT 2207",kind="announcement",
                     title="Room change",posted_at="January 14, 2027")]
            db.execute("UPDATE ilearn_blocks SET posts=?, updated_at=? WHERE id='fixture'",
                       (json.dumps(posts),hub.now_iso()))
        self.student.post("/api/tasks/completed",json=dict(owner_id=self.sid,external_id="hw",state="done"))
        result = self.student.get(route)
        self.assertIn("no-store", result.headers["Cache-Control"])
        data = result.json
        self.assertEqual(data["owner"], self.sid)
        self.assertTrue(data["schedule"])
        self.assertTrue(data["posts"][0]["done"])
        self.assertTrue(data["posts"][1]["notice"])
        self.assertNotIn("private", result.get_data(as_text=True))
        self.assertEqual(self.admin.get(route).json["posts"], [])
        self.assertEqual(self.admin.get(route).json["schedule"], [])
        with hub.get_db() as db:
            db.execute("UPDATE ilearn_blocks SET paused=1 WHERE id='fixture'")
        paused = self.student.get(route).json
        self.assertFalse(paused["feed"])
        self.assertEqual(paused["posts"], [])
        self.assertTrue(paused["schedule"])

    def test_scanned_room_is_block_scoped_and_unranked(self):
        from sample_classes import invite
        with hub.get_db() as db:
            invite(db,with_classes=True)
            db.execute("INSERT INTO ilearn_members(user_id,block_id) VALUES (?,'fixture')",(self.sid,))
        question = dict(kind="identification",prompt="Language?",answer="SQL")
        deck = dict(title="Scanned draft",course_code="IT 2206",questions=[question])
        def create(copy):
            return self.student.post("/api/arena/create",json=dict(quiz_id="fake",copy=copy))
        self.assertEqual(create(dict(deck,course_code="Unknown")).status_code,400)
        self.assertEqual(create(dict(deck,questions=[dict(question,answer="")])).status_code,400)
        self.assertEqual(create(dict(deck,questions=[question]*251)).status_code,400)
        lobby = create(deck).json["room"]
        code = lobby["code"]
        self.assertEqual(self.admin.post("/api/arena/join",json=dict(code=code)).status_code,404)
        route = "/api/arena/"+code
        started = self.student.post(route+"/start",json={})
        self.assertNotIn("SQL",started.get_data(as_text=True))
        self.student.post(route+"/answer",json=dict(answer="SQL"))
        result = self.student.post(route+"/next",json={}).json["room"]
        self.assertEqual(result["players"][0]["correct_count"],1)
        with hub.get_db() as db:
            self.assertFalse(db.execute("SELECT 1 FROM attempts WHERE user_id=?",(self.sid,)).fetchone())
            self.assertFalse(db.execute("SELECT 1 FROM quizzes WHERE title='Scanned draft'").fetchone())

    def test_task_queue_ownership(self):
        change = dict(external_id="queued-test", done=True, owner_id=self.aid)
        self.assertEqual(self.student.post("/api/tasks/completed", json=change).status_code, 409)
        change["owner_id"] = self.sid
        for done in [True, False]:
            change["done"] = done
            result = self.student.post("/api/tasks/completed", json=change)
            self.assertEqual(result.status_code, 200)
            ids = self.student.get("/api/tasks/completed").get_json()["completed_ids"]
            self.assertEqual("queued-test" in ids, done)

    def test_upgrade_preserves_existing_check_marks(self):
        with patch.object(hub, "DB_PATH", hub.DB_PATH.with_name("old-schema.db")):
            with hub.get_db() as conn:
                conn.execute("""CREATE TABLE task_completions (
                    user_id TEXT NOT NULL, task_external_id TEXT NOT NULL, done_at TEXT NOT NULL,
                    PRIMARY KEY (user_id, task_external_id))""")
                conn.execute("INSERT INTO task_completions VALUES ('a', 'legacy', '2026-12-21')")
            hub.init_db()
            with hub.get_db() as conn:
                self.assertEqual(hub._personal_task_states(conn, "a"), {"legacy": "done"})
                conn.execute("UPDATE task_completions SET state='prepared'")
            hub.init_db()
            with hub.get_db() as conn:
                self.assertEqual(hub._personal_task_states(conn, "a"), {"legacy": "prepared"})
                self.assertEqual(hub._personal_task_states(conn, "b"), {})

    def test_personal_states_and_legacy_client(self):
        def changes():
            return self.student.get("/api/sync").json["task_states"]

        for state in ("prepared", "submitted", "done", "pending"):
            body = dict(external_id="one", owner_id=self.sid, state=state)
            for _ in range(2):
                result = self.student.post("/api/tasks/completed", json=body)
                self.assertEqual(result.json["state"], state)
            self.assertEqual(changes().get("one", "pending"), state)
            self.assertNotIn("one", self.admin.get("/api/sync").json["task_states"])
            ids = self.student.get("/api/tasks/completed").json["completed_ids"]
            self.assertEqual("one" in ids, state in ("submitted", "done"))
        for bad in (dict(state="official"), dict(done="false"), dict(state=[]), {}):
            self.assertEqual(self.student.post("/api/tasks/completed",
                             json=dict(external_id="one", **bad)).status_code, 400)
        self.student.post("/api/tasks/completed", json=dict(external_id="old", done=True))
        self.assertEqual(changes()["old"], "done")

    def test_personal_progress_outlives_recent_class_scores(self):
        with hub.get_db() as db:
            db.executemany("""INSERT INTO attempts
                (client_attempt_id, user_id, quiz_id, member_name, score, total, submitted_at)
                VALUES (?, ?, 'quiz', 'Example', ?, 10, ?)""",
                [(str(i), self.sid if i < 2 else self.aid, 4 if i == 0 else 8,
                  "2026-12-01T10:%02d:%02dZ" % divmod(i, 60)) for i in range(105)])
        snapshot = self.student.get("/api/sync").json
        self.assertEqual(snapshot["owner_id"], self.sid)
        self.assertEqual(len(snapshot["attempts"]), 100)
        self.assertFalse(any(a["user_id"] == self.sid for a in snapshot["attempts"]))
        row, = snapshot["progress"]
        self.assertEqual((row["runs"], row["score"], row["total"], row["best"]), (2, 12, 20, 8))
        self.assertEqual(self.admin.get("/api/sync").json["progress"][0]["runs"], 103)
        self.assertEqual(snapshot["subjects"],[])
        self.assertEqual(snapshot["schedule"],[])

    def test_permissions(self):
        self.assertEqual(self.guest.post("/api/auth/register", json={}).status_code, 403)
        self.assertNotIn(b"admin-panel", self.student.get("/").data)
        self.assertIn(b"admin-panel", self.admin.get("/api/admin/panel").data)
        for rule in hub.app.url_map.iter_rules():
            if rule.rule.startswith("/api/admin/"):
                path = rule.rule
                for part in rule.arguments:
                    import re
                    path = re.sub(r"<[^>]+>", "test", path)
                method = next(iter(rule.methods - {"HEAD", "OPTIONS"}))
                for client, expected in ((self.student, 403), (self.guest, 401)):
                    self.assertEqual(client.open(path, method=method).status_code, expected, path)
        self.admin.post("/api/auth/logout")
        self.assertEqual(self.admin.get("/api/admin/stats").status_code, 401)
        self.assertEqual(self.guest.get("/api/sync").status_code, 401)

    def test_reset(self):
        url = f"/api/admin/users/{self.sid}/reset"
        data = dict(username="student", password="new-password", code=self.admin.post(url).json["code"])
        with hub.get_db() as conn:
            conn.execute("UPDATE users SET reset_expires_at='2000'")
        self.assertEqual(self.guest.post("/api/auth/reset", json=data).status_code, 400)
        data["code"] = self.admin.post(url).json["code"]
        self.assertEqual(self.guest.post("/api/auth/reset", json=data).status_code, 200)
        self.assertEqual(self.guest.post("/api/auth/reset", json=data).status_code, 400)
        self.assertEqual(self.student.get("/api/sync").status_code, 401)
        self.assertEqual(self.student.post("/api/auth/login", json=data).status_code, 200)

    def test_identity(self):
        self.join_example_classes()
        for client, uid in ((self.student, self.sid), (self.admin, self.aid)):
            batch = dict(owner_id=uid, attempts=[dict(client_attempt_id=uid, quiz_id="q",
                         member_name="Other", score=1, total=1)])
            self.assertEqual(client.post("/api/sync/push", json=batch).json["saved_attempts"], 1)
        self.assertEqual(self.student.post("/api/sync/push", json=batch).status_code, 409)
        board = self.student.get("/api/leaderboard").json["leaderboard"]
        self.assertEqual({p["username"] for p in board}, {"student", "officer"})
        quiz_id = self.student.get("/api/sync").json["quizzes"][0]["id"]
        room = self.admin.post("/api/arena/create", json=dict(quiz_id=quiz_id)).json["room"]
        self.student.post("/api/arena/join", json=dict(code=room["code"]))
        url = "/api/arena/" + room["code"] + "/start"
        self.assertEqual(self.student.post(url, json=dict(player_id=self.aid)).status_code, 403)

    def test_mixed_quiz(self):
        self.join_example_classes()
        quiz = dict(id="mixed", title="Mixed quiz", course_code="IT 2206", questions=[
            dict(prompt="Capital?", kind="identification", answer="New Delhi"),
            dict(prompt="Boolean?", kind="boolean", correct_index=1),
            dict(prompt="Choice?", options=["A", "B"], correct_index=0),
        ])
        for invalid in ("", "SD-2B", "FAKE 9999", "IT 2206 fake"):
            result = self.student.post("/api/sync/push", json=dict(owner_id=self.sid, quizzes=[dict(quiz, course_code=invalid)]))
            self.assertEqual(result.json["accepted_quiz_ids"], [])
        result = self.student.post("/api/sync/push", json=dict(owner_id=self.sid, quizzes=[quiz]))
        self.assertEqual(result.json["accepted_quiz_ids"], ["mixed"])
        saved = next(q for q in self.admin.get("/api/sync").json["quizzes"] if q["id"] == "mixed")
        first, second, _ = saved["questions"]
        self.assertEqual(first["options"], [])
        self.assertEqual(second["options"], ["True", "False"])
        check = self.student.post("/api/quizzes/mixed/answer", json=dict(
            question_id=first["id"], answer=" new  DELHI "))
        self.assertTrue(check.json["is_correct"])
        room = self.student.post("/api/arena/create", json=dict(quiz_id="mixed")).json["room"]
        url = "/api/arena/" + room["code"]
        self.assertTrue(self.admin.get("/api/arena/activity").json["lobbies"])
        playing = self.student.post(url + "/start").json["room"]
        self.assertEqual(playing["current_question"]["options"], [])
        self.assertFalse(self.admin.get("/api/arena/activity").json["lobbies"])
        for answer in [dict(answer="New Delhi"), dict(choice_index=1), dict(choice_index=0)]:
            reveal = self.student.post(url + "/answer", json=answer).json["room"]
            self.assertTrue(reveal["viewer_answer"]["is_correct"])
            final = self.student.post(url + "/next").json["room"]
        self.assertEqual(final["status"], "finished")
        self.assertEqual(self.admin.get("/api/leaderboard").json["leaderboard"][0]["total_score"], 3)

    def test_shared_lecture(self):
        self.join_example_classes()
        note = dict(id="client-note", title="Networks", course="IT 2206", term="Prelim",
                    text="First line\nSecond line with ñ", author="fake")
        batch = dict(owner_id=self.sid, notes=[note])
        for invalid in ("", "FAKE 9999", "IT 2206 fake", "PE 4"):
            rejected = self.student.post("/api/sync/push", json=dict(owner_id=self.sid, notes=[dict(note, course=invalid)]))
            self.assertEqual(rejected.json["accepted_note_ids"], [])
        self.assertEqual(self.admin.post("/api/sync/push", json=batch).status_code, 409)
        for _ in range(2):
            result = self.student.post("/api/sync/push", json=batch)
            self.assertEqual(result.json["accepted_note_ids"], ["client-note"])
        rows = [m for m in self.admin.get("/api/sync").json["modules"] if m["note_author"]]
        self.assertEqual(len(rows), 1)
        module = rows[0]
        self.assertEqual(module["note_author"], "student")
        self.assertNotIn("note_text", module)
        path = "/modules/" + module["file_name"]
        self.assertEqual(self.guest.get(path).status_code, 401)
        self.assertEqual(self.admin.get(path).get_data(as_text=True), note["text"])
        self.assertEqual(self.admin.delete("/api/admin/modules/" + module["id"]).status_code, 200)
        self.assertEqual(self.student.get(path).status_code, 404)

    def test_import_and_modules(self):
        self.join_example_classes()
        import json
        for path in hub.SEED_QUIZZES_DIR.glob("*.json"):
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            result = self.admin.post("/api/admin/quizzes/import", json=data)
            self.assertEqual(result.status_code, 200, path)
            self.assertGreater(result.json["imported_questions"], 0)
        result = self.admin.post("/api/admin/quizzes/import", json=[
            dict(title="Array", questions=[dict(prompt="Question", options=["1", "2"])])])
        self.assertEqual(result.status_code, 200)
        (hub.MODULES_DIR / "sample.txt").write_bytes(b"Example")
        with hub.get_db() as conn:
            conn.execute("INSERT OR REPLACE INTO modules (id,title,file_name,updated_at,course_code) VALUES ('m','Demo','sample.txt','now','IT 2206')")
        self.assertEqual(self.admin.post("/api/admin/modules/m/term", json={"term":"Prelim"}).status_code, 200)
        module = self.student.get("/api/sync").json["modules"][0]
        self.assertEqual((module["size_bytes"], module["term"]), (7, "Prelim"))

    def test_class_pause_and_delivery(self):
        self.join_example_classes()
        path = "/api/admin/class-reminders"
        with hub.get_db() as conn:
            conn.execute("DELETE FROM class_reminder_log")
        now = hub.datetime(2030, 1, 5, 10, 45, tzinfo=hub.PH_TZ)  # Saturday
        self.assertEqual(self.admin.post(path, json={"paused":True, "resume_on":"2020-01-01"}).status_code,400)
        self.assertTrue(self.admin.post(path,json={"paused":True}).json["paused"])
        self.assertTrue(self.student.get("/api/sync").json["class_reminders"]["paused"])
        with patch.object(hub,"send_push_to_all_detailed") as send:
            hub._check_and_send_class_reminders(now)
            hub._check_and_send_class_reminders(now + hub.timedelta(minutes=15))
            send.assert_not_called()
            self.assertEqual(self.admin.post(path,json={"paused":True,"resume_on":"2099-01-01"}).status_code,200)
            with hub.get_db() as conn:
                self.assertTrue(hub.class_settings(conn,"2098-12-31")["paused"])
                self.assertFalse(hub.class_settings(conn,"2099-01-01")["paused"])
            self.admin.post(path,json={"paused":False})
            self.admin.post(path,json={"links":{"IT 2207":"https://meet.google.com/abc-defg-hij"}})
            for minutes in (0,1,14,15,16,17):
                hub._check_and_send_class_reminders(now + hub.timedelta(minutes=minutes))
            self.assertEqual(send.call_count,2)
            early,live=send.call_args_list
            self.assertIn("In 15 min",early.args[0])
            self.assertIn("Starting now",live.args[0])
            self.assertIn("Object Oriented",live.args[1])
            self.assertEqual(live.args[2],"/join/2207")
            self.assertEqual(early.kwargs["tag"],live.kwargs["tag"])
            self.assertEqual(early.kwargs["expires_at"],(now+hub.timedelta(minutes=15)).timestamp())
            send.reset_mock()
            friday = now.replace(day=4,hour=9)
            for minutes in (0,15):
                hub._check_and_send_class_reminders(friday + hub.timedelta(minutes=minutes))
            send.assert_called_once()
            self.assertEqual(send.call_args.args[2],"/")
            self.assertIn("CL 1a",send.call_args.args[1])
        self.admin.post(path,json={"links":{}})

    def test_meet_links(self):
        path = "/api/admin/class-reminders"
        first = "https://meet.google.com/abc-defg-hij"
        second = "https://meet.google.com/hij-klmn-opq"
        self.assertEqual(self.guest.get("/api/class-reminders").status_code,401)
        for link in ["https://meet.google.com.example.org/abc-defg-hij","javascript:alert(1)","https://meet.google.com/"]:
            self.assertEqual(self.admin.post(path,json={"links":{"IT 2206":link}}).status_code,400)
        block = self.create_block("Meet test")
        self.join(self.admin,self.aid,block["code"])
        self.assertEqual(self.join(self.student,self.sid,block["code"]).status_code,200)
        posts = []
        def post(key, url):
            posts.append(dict(external_id=key,title="Online class",kind="announcement",
                              course_code="#673 - IT 2206 (Database Management System)",body="Join "+url+"?authuser=0"))
            response = self.guest.post("/api/ilearn/ingest",json=dict(tasks=posts),
                                       headers={"X-Ingest-Token":block["upload_key"]})
            self.assertEqual(response.status_code,200)
        post("link1",first)
        self.assertEqual(self.student.get("/api/sync").json["class_reminders"]["links"]["IT 2206"],first)
        self.assertEqual(self.student.get("/join/2206").location,first)
        handoff = self.student.get("/join/2206?android=1")
        self.assertEqual(handoff.status_code, 200)
        self.assertIn(b"abc-defg-hij", handoff.data)
        self.assertIn(b"/static/meet.js", handoff.data)
        self.assertIn("no-store", handoff.headers["Cache-Control"])
        self.assertEqual(self.guest.get("/join/2206?android=1").location, "/")
        self.assertEqual(self.student.get("/api/join/2206").json, {"url": first})
        self.assertEqual(self.guest.get("/api/join/2206").status_code,401)
        self.assertEqual(self.guest.get("/join/2206").location,"/")
        post("link2",second)
        self.assertEqual(self.student.get("/join/2206").location,"/")
        self.admin.post(path,json={"links":{"IT 2206":second}})
        self.assertEqual(self.student.get("/join/2206").location,second)
        self.admin.post(path,json={"paused":True})
        self.assertEqual(self.student.get("/join/2206").location,"/")
        self.admin.post(path,json={"paused":False})
        self.admin.post(path,json={"links":{}})
        self.assertEqual(self.admin.get("/join/2206").location,"/")

    def create_block(self,name):
        response = self.admin.post("/api/admin/ilearn/blocks",
            json=dict(owner_id=self.aid,action="create",name=name,setup_scraper=True))
        self.assertEqual(response.status_code,200)
        data = response.json
        block = next(b for b in data["blocks"] if b["id"]==data["block_id"])
        self.assertNotIn(data["setup"],str(self.admin.get("/api/admin/ilearn/blocks").json))
        paired = self.guest.post("/api/ilearn/pair",json=dict(setup=data["setup"]))
        self.assertEqual(paired.status_code,200)
        self.assertEqual(self.guest.post("/api/ilearn/pair",json=dict(setup=data["setup"])).status_code,403)
        return dict(block,upload_key=paired.json["upload_key"],operator_code=paired.json["operator_code"])

    def join(self,client,uid,code):
        return client.post("/api/ilearn/block",json=dict(action="join",owner_id=uid,code=code))

    def join_example_classes(self):
        from sample_classes import populate
        b = self.create_block("Timetable fixture")
        with hub.get_db() as db:
            populate(db,b["id"])
        for client,uid in ((self.student,self.sid),(self.admin,self.aid)):
            self.assertEqual(self.join(client,uid,b["code"]).status_code,200)
        return b

    def test_operator_claim_and_signup(self):
        first, other = self.create_block("First"), self.create_block("Other")
        route = "/api/admin/ilearn/blocks"
        def signup(name,code):
            client = hub.app.test_client()
            res = client.post("/api/auth/register",json=dict(username=name,display_name=name,
                password="test-password",invite_code=code,role="super_admin"))
            return client,res
        self.assertNotIn(first["operator_code"],str(self.admin.get(route).json))
        op,reg = signup("operator",first["operator_code"])
        self.assertEqual(reg.status_code,201)
        self.assertEqual(op.get("/api/sync").json["role"],"block_admin")
        self.assertEqual([b["id"] for b in op.get(route).json["blocks"]],[first["id"]])
        self.assertEqual(signup("reused",first["operator_code"])[1].status_code,403)
        member,reg = signup("member",first["code"])
        self.assertEqual(reg.status_code,201)
        self.assertEqual(member.get("/api/sync").json["role"],"student")
        self.assertEqual(member.get(route).status_code,403)
        self.assertEqual(self.join(self.student,self.sid,other["code"]).status_code,200)
        def claim(token):
            return self.student.post("/api/ilearn/block",json=dict(owner_id=self.sid,
                action="join",code=token,block_id=other["id"]))
        new = self.admin.post(route,json=dict(owner_id=self.aid,action="rekey",block_id=first["id"])).json
        token = self.guest.post("/api/ilearn/pair",json=dict(setup=new["setup"])).json["operator_code"]
        self.assertEqual(claim(token).status_code,409)
        self.assertEqual(claim(other["operator_code"]).status_code,200)
        self.assertEqual(self.student.get("/api/sync").json["role"],"block_admin")
        self.assertEqual(claim(other["operator_code"]).status_code,404)
        self.assertEqual(member.post("/api/ilearn/block",json=dict(owner_id=reg.json["user"]["id"],
            action="join",code=token,block_id=first["id"])).status_code,200)
        self.assertEqual(op.get(route).status_code,403)
        self.assertEqual(member.get(route).status_code,200)

    def test_sd2b_original_upgrade(self):
        bid = hub.original_block.ID
        route = "/api/admin/ilearn/blocks"
        with patch.object(hub,"DB_PATH",hub.DB_PATH.with_name("pre-blocks.db")):
            hub.init_db()
            with hub.get_db() as db:
                for table in ("ilearn_members","block_subjects","ilearn_blocks"):
                    db.execute("DROP TABLE "+table)
                for uid,role,banned in ((self.aid,"admin",0),(self.sid,"student",0),("banned","admin",1)):
                    db.execute("""INSERT INTO users(id,username,display_name,password_hash,created_at,role,is_banned,session_version)
                                  VALUES(?,?,?,'hash','today',?,?,?)""",(uid,uid,uid,role,banned,2 if uid==self.aid else 1))
                db.execute("""INSERT INTO tasks(external_id,title,course_code,updated_at)
                              VALUES('original','Private SD2B','IT 2206','2026-12-31')""")
                db.execute("INSERT INTO schedule(course_code,day_of_week,start_time) VALUES('IT 2206','MON','8:00 AM')")
                db.execute("INSERT INTO task_completions(user_id,task_external_id,done_at) VALUES(?,'original','today')",(self.sid,))
                db.execute("INSERT INTO admin_messages(id,title,body,created_at) VALUES('old','SD2B','Private SD2B','today')")
                db.execute("INSERT INTO modules(id,course_code,title,file_name,updated_at) VALUES('old','IT 2206','Private SD2B','old.pdf','today')")
            hub.init_db()
            original = self.admin.get(route).json["blocks"][0]
            self.assertEqual(original["id"],bid)
            self.assertEqual([m["id"] for m in original["members"]],[self.aid])
            hub.init_db()
            self.assertEqual(self.admin.get(route).json["blocks"][0]["code"],original["code"])
            self.assertEqual(len(self.admin.get("/api/sync").json["schedule"]),1)
            self.assertEqual(self.student.get("/api/sync").json["task_states"],{})
            self.assertNotIn("Private SD2B",str(self.student.get("/api/sync").json))
            other = self.create_block("Other")
            self.assertEqual(self.join(self.student,self.sid,other["code"]).status_code,200)
            with hub.get_db() as db:
                db.execute("INSERT INTO block_subjects VALUES(?,'IT 2206','Other')",(other["id"],))
            with patch.object(hub,"INGEST_TOKEN","fixture"), patch.object(hub,"send_push_to_all_detailed") as push:
                def upload(**kw):
                    return self.guest.post("/api/ingest",headers={"X-Ingest-Token":"fixture"},
                        json=dict(tasks=[dict(external_id="delta",title="Fresh SD2B",course_code="IT 2206")],**kw))
                self.assertEqual(upload(block_id=other["id"]).status_code,400)
                self.assertEqual(upload().json["tasks_ingested"],1)
                self.assertEqual(upload().json["alerts_sent"],0)
                self.assertEqual(push.call_count,1)
                self.assertEqual(push.call_args.kwargs["block_id"],bid)
            self.assertEqual(len(self.admin.get("/api/sync").json["tasks"]),2)
            foreign=self.student.get("/api/sync").json
            for key in ("schedule","tasks","modules","quizzes"):
                self.assertFalse(foreign[key],key)
            self.assertEqual(self.student.post("/api/ilearn/block",json=dict(action="leave",
                block_id=other["id"],owner_id=self.sid)).status_code,200)
            self.assertEqual(self.join(self.student,self.sid,original["code"]).status_code,200)
            feed=self.student.get("/api/sync").json
            self.assertEqual(len(feed["tasks"]),2)
            self.assertEqual(feed["task_states"],{"original":"done"})
            def action(name):
                return self.admin.post(route,json=dict(owner_id=self.aid,block_id=bid,code="IT 2206",action=name))
            self.assertEqual(action("archive_subject").status_code,200)
            with patch.object(hub,"INGEST_TOKEN","fixture"), patch.object(hub,"send_push_to_all_detailed") as push:
                self.assertEqual(upload().json["alerts_sent"],0)
                changed=self.guest.post("/api/ingest",headers={"X-Ingest-Token":"fixture"},
                    json=dict(tasks=[dict(external_id="delta2",title="New item",course_code="IT 2206")]))
                self.assertEqual(changed.json["alerts_sent"],0)
                push.assert_not_called()
            self.assertFalse(self.student.get("/api/sync").json["tasks"])
            self.assertEqual(action("restore_subject").status_code,200)
            self.assertEqual(len(self.student.get("/api/sync").json["tasks"]),3)
            self.assertEqual(feed["role"],"student")
            self.assertEqual(self.admin.post(route,json=dict(owner_id=self.aid,action="rekey",block_id=bid)).status_code,403)

    def test_manual_only_timetable_and_reminders(self):
        import json
        route = "/api/admin/ilearn/blocks"
        with hub.get_db() as db:
            db.execute("""INSERT INTO schedule(course_code,day_of_week,start_time,end_time,room)
                          VALUES('IT 2207','SAT','11:00 AM','1:00 PM','OL')""")
            db.execute("UPDATE class_settings SET links=?",(json.dumps({"BIO 101":"https://meet.google.com/old-room-aaa"}),))
        hub.init_db()
        now = hub.datetime(2030,1,5,10,45,tzinfo=hub.PH_TZ)
        with patch.object(hub,"send_push_to_all_detailed") as send:
            hub._check_and_send_class_reminders(now)
            send.assert_not_called()
        def manage(action,**kwargs):
            response = self.admin.post(route,json=dict(owner_id=self.aid,action=action,**kwargs))
            self.assertEqual(response.status_code,200,response.json)
            return response.json
        created = manage("create",name="Biology")
        self.assertIsNone(created["setup"])
        b = created["blocks"][0]
        self.assertFalse(b["waiting_until"])
        self.join(self.admin,self.aid,b["code"])
        self.join(self.student,self.sid,b["code"])
        manage("save_subject",block_id=b["id"],code="BIO 101",name="Life science")
        slots = manage("add_class",block_id=b["id"],code="BIO 101",day="SAT",
                       start="11:00",end="12:00",room="Online")["blocks"][0]["schedule"]
        self.assertEqual(len(slots),1)
        self.assertFalse(self.student.get("/api/class-reminders").json["links"])
        link = "https://meet.google.com/abc-defg-hij"
        self.admin.post("/api/admin/class-reminders",json={"links":{"BIO 101":link},"block_id":b["id"]})
        with patch.object(hub,"send_push_to_all_detailed") as send:
            hub._check_and_send_class_reminders(now)
            send.assert_called_once()
            self.assertEqual(send.call_args.kwargs["block_id"],b["id"])
            self.assertEqual(self.student.get(send.call_args.args[2]).location,link)
        manage("remove_class",block_id=b["id"],id=slots[0]["id"])
        self.assertFalse(self.student.get("/api/sync").json["schedule"])
        self.assertEqual(len(self.student.get("/api/sync").json["subjects"]),1)

    def test_subject_ownership(self):
        route = "/api/admin/ilearn/blocks"
        def change(client,uid,b,action,**data):
            return client.post(route,json=dict(owner_id=uid,block_id=b["id"],action=action,**data))
        def read(client):
            return client.get("/api/sync").json
        def codes(client):
            return [s["code"] for s in read(client)["subjects"]]
        other,oid = self.register("another")
        for client in (self.student,other,self.admin):
            data = read(client)
            for field in ("subjects","schedule","quizzes","modules","tasks"):
                self.assertEqual(data[field],[])
            self.assertFalse(data["class_reminders"]["courses"])
        a,b = self.create_block("One"),self.create_block("Two")
        self.join(self.student,self.sid,a["code"])
        self.join(other,oid,b["code"])
        self.assertEqual(codes(self.student),[])
        course=dict(code="bio101",name="Life Science")
        self.assertEqual(change(self.student,self.sid,a,"save_subject",**course).status_code,403)
        change(self.admin,self.aid,a,"promote",user_id=self.sid)
        self.assertEqual(change(self.student,self.sid,b,"save_subject",**course).status_code,403)
        self.assertEqual(change(self.student,self.sid,a,"save_subject",**course).status_code,200)
        self.assertEqual(change(self.student,self.sid,a,"save_subject",**course).status_code,400)
        self.assertEqual(change(self.student,self.sid,a,"save_subject",code="  ").status_code,400)
        self.assertEqual(codes(self.student),["BIO 101"])
        self.assertEqual(codes(other),[])
        self.assertFalse(read(self.student)["schedule"])
        slot=dict(day="MON",start="10:00",end="11:30",room="Lab A",code="BIO 101")
        self.assertEqual(change(self.student,self.sid,a,"add_class",**slot).status_code,200)
        self.assertEqual(change(self.student,self.sid,a,"add_class",**slot).status_code,400)
        change(self.admin,self.aid,b,"save_subject",code="BIO 101",name="Different course")
        self.assertFalse(read(other)["schedule"])
        self.assertEqual(read(other)["subjects"][0]["name"],"Different course")
        quiz=dict(id="biology",course_code="BIO 101",title="Cell",block_id=a["id"],
                  questions=[dict(prompt="Question?",options=["1","2"],correct_index=1)])
        note=dict(id="abc",title="Cell",course="BIO 101",text="Quiz",term="",block_id=a["id"])
        def publish(client,uid):
            return client.post("/api/sync/push",json=dict(owner_id=uid,quizzes=[quiz],notes=[note])).json
        self.assertEqual(publish(self.student,self.sid)["accepted_quiz_ids"],["biology"])
        self.assertFalse(publish(other,oid)["accepted_note_ids"])
        self.assertFalse(read(other)["modules"])
        self.assertFalse(read(other)["quizzes"])
        path = read(self.student)["modules"][0]["file_name"]
        self.assertEqual(other.get("/modules/"+path).status_code,404)
        self.assertEqual(other.get("/api/quizzes/biology/flashcards").status_code,404)
        self.assertEqual(other.post("/api/arena/create",json={"quiz_id":"biology"}).status_code,404)
        def upload(labels):
            return self.guest.post("/api/ilearn/ingest",json=dict(tasks=[],courses=labels),
                                   headers={"X-Ingest-Token":a["upload_key"]})
        self.assertEqual(upload(["BIO-101 (Imported name)","PE 4","GEM 3"]).status_code,200)
        self.assertEqual(codes(self.student),["BIO 101","GEM 3","PE 4"])
        self.assertEqual(read(self.student)["subjects"][0]["name"],"Life Science")
        self.assertEqual(codes(other),["BIO 101"])
        self.assertEqual(upload(["HCI"]).status_code,200)
        self.assertEqual(codes(self.student),["BIO 101","HCI"])
        change(self.student,self.sid,a,"save_subject",edit=True,code="BIO 101",name="Updated")
        hub.init_db()
        self.assertEqual(read(self.student)["schedule"][0]["course_name"],"Updated")
        change(self.student,self.sid,a,"remove_subject",code="BIO 101")
        self.assertFalse(read(self.student)["schedule"])
        self.assertEqual(codes(self.student),["HCI"])
        self.assertEqual(codes(other),["BIO 101"])
        self.student.post("/api/ilearn/block",json=dict(owner_id=self.sid,action="leave",block_id=a["id"]))
        self.assertEqual(codes(self.student),[])
        self.join(self.student,self.sid,b["code"])
        self.assertFalse(read(self.student)["quizzes"])
        self.assertFalse(publish(self.student,self.sid)["accepted_quiz_ids"])

    def test_remove_restore_block_subjects(self):
        route = "/api/admin/ilearn/blocks"
        first,second = self.create_block("First"),self.create_block("Second")
        other,oid = self.register("different")
        self.join(self.student,self.sid,first["code"])
        self.join(other,oid,second["code"])
        def manage(action,code="IT 2206",manager=False,**extra):
            client,uid = (self.student,self.sid) if manager else (self.admin,self.aid)
            return client.post(route,json=dict(owner_id=uid,action=action,block_id=first["id"],code=code,**extra))
        def sync():
            return self.student.get("/api/sync").json
        def upload(block,title):
            item = dict(external_id="first",course_code="IT-2206 (DBMS)",title=title,kind="announcement",
                        body="Join https://meet.google.com/abc-defg-hij")
            response = self.guest.post("/api/ilearn/ingest",json=dict(tasks=[item],courses=["IT 2206","PE 4"]),
                                      headers={"X-Ingest-Token":block["upload_key"]})
            self.assertEqual(response.status_code,200)
        for b in first,second:
            upload(b,"First lesson")
        self.assertEqual(manage("promote",user_id=self.sid).status_code,200)
        self.assertEqual(manage("archive_subject",manager=True).status_code,403)
        self.assertEqual(manage("save_subject",name="My class").status_code,200)
        self.assertEqual(manage("add_class",day="MON",start="09:00",end="10:00",room="Online").status_code,200)
        self.assertEqual(manage("save_subject",code="BIO101",name="Manual").status_code,200)
        with hub.get_db() as db:
            db.execute("UPDATE ilearn_blocks SET meet_links=? WHERE id=?",
                       ('{"IT 2206":"https://meet.google.com/aaa-bbbb-ccc"}',first["id"]))
            db.execute("INSERT INTO modules(id,title,course_code,file_name,updated_at,block_id) VALUES('subject-removal-module','Private','IT 2206','removed.pdf','now',?)",(first["id"],))
        self.assertTrue(sync()["modules"])
        self.assertEqual(len(sync()["schedule"]),1)
        for code in ("it2206","PE 4","BIO 101"):
            self.assertEqual(manage("archive_subject",code=code).status_code,200)
        self.assertEqual(manage("archive_subject").status_code,400)
        self.assertEqual(manage("save_subject",manager=True).status_code,400)
        self.assertEqual(manage("restore_subject",manager=True).status_code,403)
        hub.init_db()
        upload(first,"Second lesson")
        data=sync()
        for field in ("tasks","schedule","subjects","modules","quizzes"):
            self.assertFalse(data[field],field)
        self.assertFalse(data["class_reminders"]["links"])
        self.assertFalse(data["class_reminders"]["lessons"])
        self.assertEqual(other.get("/api/sync").json["tasks"][0]["title"],"First lesson")
        self.assertNotIn("removed_subjects",self.student.get(route).json["blocks"][0])
        entry=next(b for b in self.admin.get(route).json["blocks"] if b["id"]==first["id"])
        self.assertEqual(entry["count"],0)
        self.assertEqual(len(entry["removed_subjects"]),3)
        self.assertEqual(manage("restore_subject").status_code,200)
        data=sync()
        self.assertEqual(data["tasks"][0]["title"],"Second lesson")
        self.assertEqual(data["schedule"][0]["course_name"],"My class")
        self.assertEqual(data["class_reminders"]["links"]["IT 2206"],"https://meet.google.com/aaa-bbbb-ccc")
        self.assertTrue(data["modules"])
        self.assertEqual(manage("restore_subject","BIO 101").status_code,200)
        self.assertEqual(manage("restore_subject","PE 4").status_code,200)
        self.assertEqual(len(sync()["subjects"]),3)

    def test_managed_blocks(self):
        member, mid = self.register("classmate")
        route = "/api/admin/ilearn/blocks"
        def manage(client,uid,action,bid,**extra):
            return client.post(route,json=dict(owner_id=uid,action=action,block_id=bid,**extra))
        def feed(client):
            return client.get("/api/sync").json
        def upload(key,items):
            return self.guest.post("/api/ilearn/ingest",json=dict(tasks=items),headers={"X-Ingest-Token":key})
        self.assertEqual(self.admin.get("/api/auth/me").json["user"]["role"],"super_admin")
        self.assertIsNone(feed(member)["ilearn_block"])
        self.assertFalse(feed(member)["tasks"])
        self.assertEqual(self.student.post("/api/ilearn/block",json=dict(action="create",owner_id=self.sid)).status_code,403)
        one, two = self.create_block("SD 2B"), self.create_block("SD 2C")
        bid, code, key = one["id"],one["code"],one["upload_key"]
        self.assertEqual(self.guest.post("/api/ilearn/pair",json=dict(setup=code)).status_code,400)
        self.assertEqual(self.join(member,mid,"wrong").status_code,404)
        joined = self.join(member,mid,code.lower()[:5]+"-"+code.lower()[5:]).json
        self.assertIsNone(joined["ilearn_block"]["updated_at"])
        self.assertNotIn("code",joined["ilearn_block"])
        self.assertNotIn(key,str(feed(member)))
        self.assertEqual(self.join(self.student,self.sid,code).status_code,200)
        self.assertEqual(self.join(self.admin,self.aid,two["code"]).status_code,200)
        items = [dict(external_id="a",kind="announcement",title="Group one",
                 course_code="IT 2206",body="Join https://meet.google.com/abc-defg-hij"),
                 dict(external_id="b",kind="task",title="Lesson",course_code="IT 2206",due_at="2027-01-12")]
        self.assertEqual(upload(code,items).status_code,401)
        with patch.object(hub,"send_push_to_all") as push:
            self.assertTrue(upload(key,items).json["changed"])
            self.assertFalse(upload(key,items).json["changed"])
            push.assert_not_called()
        self.assertEqual(upload(key,[]).status_code,400)
        self.assertEqual(upload(key,[{}]).status_code,400)
        snapshot = feed(member)
        self.assertEqual(len(snapshot["tasks"]),2)
        self.assertIn("IT 2206",snapshot["class_reminders"]["links"])
        self.assertEqual(self.admin.get("/join/2206").location,"/")
        upload(two["upload_key"],[dict(items[1],title="Other block")])
        self.assertNotIn("Other block",str(feed(member)))
        self.assertNotIn("Group one",str(feed(self.admin)))
        self.assertNotEqual(feed(self.admin)["tasks"][0]["external_id"],snapshot["tasks"][1]["external_id"])

        self.assertEqual(manage(self.admin,self.aid,"promote",two["id"],user_id=self.sid).status_code,404)
        self.assertEqual(manage(self.admin,self.aid,"promote",bid,user_id=self.sid).status_code,200)
        self.assertEqual(self.student.get("/api/auth/me").json["user"]["role"],"block_admin")
        self.assertEqual(feed(self.student)["role"],"block_admin")
        permitted = self.student.get(route).json["blocks"]
        self.assertEqual([b["id"] for b in permitted],[bid])
        self.assertEqual(len(permitted[0]["members"]),2)
        self.assertNotIn("admin-message-form",self.student.get("/api/admin/panel").text)
        for path in ("/api/admin/stats","/api/presence"):
            self.assertEqual(self.student.get(path).status_code,403)
        for path in ("/api/admin/users/"+self.aid+"/ban","/api/admin/users/"+mid+"/reset",
                     "/api/admin/quizzes/import","/api/admin/class-reminders","/api/admin/messages","/api/admin/push/test"):
            self.assertEqual(self.student.post(path,json={}).status_code,403,path)
        for action in ("promote","demote","create","pause","resume","delete"):
            self.assertEqual(manage(self.student,self.sid,action,bid,user_id=mid).status_code,403)
        for action in ("rotate","rekey","disconnect","remove"):
            self.assertEqual(manage(self.student,self.sid,action,two["id"],user_id=self.aid).status_code,403)
        self.assertEqual(manage(self.student,self.sid,"remove",bid,user_id=self.aid).status_code,404)
        self.assertEqual(manage(self.student,self.sid,"remove",bid,user_id=self.sid).status_code,403)
        self.assertEqual(manage(self.admin,self.aid,"pause",bid).status_code,200)
        self.assertFalse(feed(member)["tasks"])
        self.assertEqual(upload(key,items).status_code,409)
        self.assertEqual(manage(self.student,self.sid,"rekey",bid).status_code,403)
        self.assertEqual(manage(self.admin,self.aid,"resume",bid).status_code,200)

        msg="/api/admin/ilearn/message"
        with hub.get_db() as db:
            for uid in (mid,self.aid):
                db.execute("INSERT INTO android_devices(token,user_id,version,updated) VALUES(?,?,?,?)",
                           (uid,uid,2 if uid==self.aid else 1,hub.time.time()))
                db.execute("INSERT INTO push_subscriptions(endpoint,subscription_json,member_name,user_id,created_at) VALUES(?,?,?,?,?)",
                    (uid,'{"endpoint":"'+uid+'"}',"Same Name",uid,hub.now_iso()))
        with patch.dict(os.environ,FCM_SERVICE_ACCOUNT_JSON=""), patch.object(hub,"webpush") as pushed:
            data=dict(owner_id=self.sid,body="Block news",block_id=two["id"])
            self.assertEqual(self.student.post(msg,json=data).status_code,403)
            result=self.student.post(msg,json=dict(data,block_id=bid))
            self.assertEqual(result.status_code,200)
            self.assertEqual(result.json["android"]["devices"],1)
            self.assertEqual(pushed.call_count,1)
            self.assertEqual(pushed.call_args.kwargs["subscription_info"]["endpoint"],mid)
        self.assertTrue(member.get("/api/messages").json["messages"])
        self.assertFalse(self.admin.get("/api/messages").json["messages"])
        self.assertTrue(member.get("/api/android/reminders").json["alerts"])
        self.assertFalse(self.admin.get("/api/android/reminders").json["alerts"])
        self.assertEqual(manage(self.student,self.sid,"remove",bid,user_id=mid).status_code,200)
        self.assertFalse(member.get("/api/messages").json["messages"])
        self.assertFalse(member.get("/api/android/reminders").json["alerts"])
        self.assertFalse(feed(member)["tasks"])
        self.assertEqual(self.join(member,mid,code).status_code,404)
        new=manage(self.student,self.sid,"rotate",bid).json["blocks"][0]["code"]
        self.assertEqual(self.join(member,mid,new).status_code,200)
        setup=manage(self.student,self.sid,"rekey",bid).json["setup"]
        self.assertEqual(upload(key,items).status_code,401)
        key2=self.guest.post("/api/ilearn/pair",json=dict(setup=setup)).json["upload_key"]
        self.assertEqual(upload(key2,items[:1]).status_code,200)
        self.assertEqual(manage(self.admin,self.aid,"demote",bid,user_id=self.sid).status_code,200)
        self.assertEqual(self.student.get(route).status_code,403)
        self.assertEqual(upload(key2,items).status_code,401)
        self.assertEqual(manage(self.admin,self.aid,"promote",bid,user_id=self.sid).status_code,200)
        self.assertEqual(self.student.post("/api/ilearn/block",
            json=dict(action="leave",owner_id=self.sid,block_id=bid)).status_code,200)
        self.assertEqual(self.student.get(route).status_code,403)
        self.assertEqual(self.join(self.student,self.sid,new).status_code,200)
        self.assertEqual(self.student.get(route).status_code,403)
        self.assertEqual(manage(self.admin,self.aid,"delete",bid).status_code,200)
        self.assertIsNone(feed(member)["ilearn_block"])
        self.assertTrue(feed(self.admin)["tasks"])
        with hub.get_db() as db:
            db.execute("DELETE FROM push_subscriptions")

    def test_block_admin_recovery_and_suspension(self):
        block = self.create_block("SD 2D")
        self.assertEqual(self.join(self.student,self.sid,block["code"]).status_code,200)
        base = "/api/admin/users/"+self.sid
        recovery = self.admin.post(base+"/reset").json["code"]
        route = "/api/admin/ilearn/blocks"
        grant = dict(owner_id=self.aid,user_id=self.sid,block_id=block["id"],action="promote")
        self.assertEqual(self.admin.post(route,json=grant).status_code,200)
        users = {u["id"]:u for u in self.admin.get("/api/admin/stats").json["users"]}
        self.assertEqual(users[self.sid]["role"],"block_admin")
        self.assertEqual(users[self.sid]["block_name"],"SD 2D")
        self.assertEqual(users[self.aid]["role"],"super_admin")
        self.assertEqual(self.guest.post("/api/auth/reset", json=dict(
            username="student",password="new-password",code=recovery)).status_code,400)
        self.assertEqual(self.admin.post(base+"/ban",json={}).status_code,200)
        self.assertEqual(self.student.get(route).status_code,401)
        self.assertEqual(self.admin.post(route,json=grant).status_code,409)
        self.assertEqual(self.admin.post(base+"/unban",json={}).status_code,200)
        self.student.post("/api/auth/login",json=dict(username="student",password="test-password"))
        self.assertEqual(self.student.get(route).status_code,403)
        self.assertEqual(self.guest.post("/api/ilearn/ingest",json={"check":True},
            headers={"X-Ingest-Token":block["upload_key"]}).status_code,401)
        self.assertEqual(self.admin.post(route,json=grant).status_code,200)
        setup = self.student.post(route,json=dict(action="rekey",owner_id=self.sid,
            block_id=block["id"])).json["setup"]
        reset = hub.app.test_cli_runner().invoke(args=["set-role","student","student"])
        self.assertEqual(reset.exit_code,0)
        self.assertEqual(self.guest.post("/api/ilearn/pair",json={"setup":setup}).status_code,403)

    def test_scraper_package(self):
        response=self.guest.get("/downloads/2BYTE-scraper.zip")
        self.assertEqual(response.location,"/downloads/2BYTE-Sync.exe")
        response=self.guest.get(response.location,headers={"Host":"untrusted.example"})
        self.assertEqual(response.status_code,302)
        self.assertEqual(response.location,"https://github.com/quieller/IlearnU-Scraper/releases/latest/download/2BYTE-Sync.exe")
        setup=self.admin.post("/api/admin/ilearn/blocks",json=dict(owner_id=self.aid,action="create",name="Expiry",setup_scraper=True)).json["setup"]
        with hub.get_db() as db:
            db.execute("UPDATE ilearn_blocks SET pair_until=0")
        self.assertEqual(self.guest.post("/api/ilearn/pair",json={"setup":setup}).status_code,403)

    def test_public_scraper_start(self):
        route="/api/ilearn/start"
        scan=dict(courses=["NET 12"],tasks=[dict(external_id="one",kind="task",title="Report",course_code="NET 12")])
        for invalid in (dict(scan,tasks=[{}]),dict(scan,block_id="sd2b-original"),dict(scan,courses=[])):
            self.assertEqual(self.guest.post(route,json=invalid).status_code,400)
        with hub.get_db() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM ilearn_blocks").fetchone()[0],0)
        first,second=[self.guest.post(route,json=scan).json for _ in range(2)]
        self.assertNotEqual(first["code"],second["code"])
        self.assertEqual(self.guest.post(route,json=scan).status_code,429)
        with hub.get_db() as db:
            bid,operator=hub.blocks.invitation(db,first["code"])
            self.assertFalse(operator)
            self.assertEqual(hub.blocks.invitation(db,first["operator_code"]),(bid,True))
            hub.blocks.enroll(db,self.sid,(bid,True))
            self.assertIsNone(hub.blocks.invitation(db,first["operator_code"]))
            self.assertTrue(hub.blocks.is_manager(db,self.sid,bid))
        result=self.student.get("/api/sync").json
        self.assertEqual(result["tasks"][0]["title"],"Report")
        self.assertEqual(result["subjects"][0]["code"],"NET 12")
        check=self.guest.post("/api/ilearn/ingest",json=dict(check=True),headers={"X-Ingest-Token":first["upload_key"]})
        self.assertFalse(check.json["awaiting_operator"])
        self.assertEqual(check.json["code"],first["code"])

    def test_migrate_block_ownership(self):
        with patch.object(hub,"DB_PATH",hub.DB_PATH.with_name("old-blocks.db")):
            with hub.get_db() as db:
                db.executescript("""
                  CREATE TABLE ilearn_blocks(id TEXT PRIMARY KEY,owner TEXT UNIQUE,code TEXT,upload_hash TEXT,updated_at TEXT,posts TEXT);
                  CREATE TABLE ilearn_members(user_id TEXT PRIMARY KEY,block_id TEXT REFERENCES ilearn_blocks(id) ON DELETE CASCADE);
                  INSERT INTO ilearn_blocks VALUES ('bid','old','joincode','secret','now','[]');
                  INSERT INTO ilearn_members VALUES ('old','bid');
                  CREATE TABLE users(id TEXT PRIMARY KEY,is_banned INTEGER DEFAULT 0);
                  INSERT INTO users(id) VALUES ('old');
                  CREATE TABLE admin_messages(id TEXT PRIMARY KEY);
                """)
                hub.blocks.initialize(db)
            with hub.get_db() as db:
                hub.blocks.initialize(db)
                self.assertFalse(hub.blocks.is_manager(db,"old","bid"))
                self.assertEqual(hub.ilearn_feed(db,"old")[0]["id"],"bid")
                self.assertIsNone(db.execute("SELECT upload_hash FROM ilearn_blocks").fetchone()[0])

    def test_admin_push_only_on_requested_device(self):
        self.join_example_classes()
        import json
        with hub.get_db() as conn:
            for device, uid in [("phone", self.aid), ("other", self.aid), ("student", self.sid)]:
                conn.execute("""INSERT INTO push_subscriptions
                    (endpoint,subscription_json,user_id,created_at) VALUES (?,?,?,?)""",
                    (device,json.dumps({"endpoint":device}),uid,hub.now_iso()))
        self.admin.post("/api/admin/class-reminders",json={"paused":True})
        link="https://meet.google.com/abc-defg-hij"
        self.admin.post("/api/admin/class-reminders",json={"links":{"IT 2207":link}})
        path="/api/admin/push/test"
        data=dict(course="IT 2207",day="SAT",phase="live")
        with patch.object(hub,"_get_vapid_instance",return_value=object()), patch.object(hub,"webpush") as push:
            self.assertEqual(self.admin.post(path,json=data).status_code,400)
            self.assertEqual(self.admin.post(path,json=dict(data,endpoint="student")).status_code,409)
            self.assertEqual(self.admin.post(path,json=dict(data,endpoint="phone",day="TUE")).status_code,400)
            push.assert_not_called()
            self.assertEqual(self.admin.post(path,json=dict(data,endpoint="phone")).json["sent"],1)
            push.assert_called_once()
            self.assertEqual(push.call_args.kwargs["subscription_info"]["endpoint"],"phone")
            alert=json.loads(push.call_args.kwargs["data"])
            self.assertEqual(alert["tag"],"class-test")
            self.assertEqual(self.admin.get(alert["url"]).location,link)
            self.assertEqual(self.admin.get("/api"+alert["url"]).json, {"url":link})
            self.assertEqual(self.student.get("/api"+alert["url"]).status_code,403)
            self.assertIsNone(self.admin.get("/api/join/2207").json["url"])
            self.assertEqual(self.student.get(alert["url"]).location,"/")
            android = alert["url"] + "&android=1"
            self.assertIn(link.encode(), self.admin.get(android).data)
            self.assertEqual(self.student.get(android).location, "/")
            self.assertEqual(self.admin.get("/join/2207?android=1").location, "/")
            self.assertEqual(self.admin.get("/join/2207").location,"/")
            self.assertTrue(self.student.get("/api/class-reminders").json["paused"])
            push.reset_mock()
            for target in ("", "missing"):
                self.assertIn(self.admin.post(path,json=dict(data,target_user_id=target)).status_code,(400,404))
            self.assertEqual(self.admin.post(path,json=dict(data,target_user_id=self.sid,endpoint="phone")).status_code,400)
            push.assert_not_called()
            self.assertEqual(self.admin.post(path,json=dict(data,target_user_id=self.sid)).json["sent"],1)
            push.assert_called_once()
            self.assertEqual(push.call_args.kwargs["subscription_info"]["endpoint"],"student")
            url=json.loads(push.call_args.kwargs["data"])["url"]
            self.assertEqual(self.student.get(url).location,link)
            self.assertEqual(self.admin.get(url).location,"/")
            self.assertEqual(self.admin.post(path,json=dict(data,target_user_id=self.aid)).json["sent"],2)
        self.admin.post("/api/admin/class-reminders",json={"paused":False})
        self.admin.post("/api/admin/class-reminders",json={"links":{}})
        with hub.get_db() as conn:
            conn.execute("DELETE FROM push_subscriptions")

    def test_android_meet_reminder(self):
        self.join_example_classes()
        data = dict(course="IT 2207", day="SAT", phase="live")
        link = "https://meet.google.com/abc-defg-hij"
        path = "/api/admin/push/test"
        def poll(client):
            return client.post("/api/presence", json={"android_reminders":True}).json["reminder"]
        self.admin.post("/api/admin/class-reminders", json={"links":{"IT 2207":link}})
        try:
            self.assertEqual(self.student.post(path,json=dict(data,android_device=True)).status_code,403)
            direct = self.admin.post(path,json=dict(data,android_device=True)).json
            self.assertEqual(direct["reminder"]["meet"],link)
            self.assertIsNone(poll(self.admin))
            with patch.object(hub,"send_push_to_all_detailed",return_value=dict(sent=0,total=0,errors=[])):
                result = self.admin.post(path,json=dict(data,target_user_id=self.sid))
            self.assertTrue(result.json["android_queued"])
            self.assertNotIn("reminder",self.student.post("/api/presence",json={}).json)
            self.assertIsNone(poll(self.admin))
            notice = poll(self.student)
            path = "/api/android/reminders"
            self.assertIsNone(self.admin.get(path).json["reminder"])
            self.assertEqual(self.student.get(path).json["reminder"], notice)
            policy = self.student.get(path).cache_control
            self.assertTrue(policy.private and policy.no_store)
            self.assertGreater(notice["expires"] - hub.time.time(), 3500)
            self.assertEqual(notice["meet"],link)
            self.assertEqual(notice["owner"],self.sid)
            self.assertEqual(poll(self.student)["id"],notice["id"])
            with hub.get_db() as conn:
                conn.execute("UPDATE android_class_tests SET expires=0")
            self.assertIsNone(poll(self.student))
            self.assertIsNone(self.student.get(path).json["reminder"])
        finally:
            self.admin.post("/api/admin/class-reminders",json={"links":{}})
            with hub.get_db() as conn:
                conn.execute("DELETE FROM android_class_tests")

    def test_android_class_recovery(self):
        b = self.join_example_classes()
        link = "https://meet.google.com/abc-defg-hij"
        settings = "/api/admin/class-reminders"
        self.admin.post(settings,json={"paused":False})
        self.admin.post(settings,json={"links":{"IT 2207":link}})
        now = hub.datetime(2030,1,5,11,0,tzinfo=hub.PH_TZ)
        path = "/api/android/reminders"
        self.assertEqual(self.guest.get(path+"?classes=1").status_code,401)
        def fetch(at, client=None, legacy=False):
            with patch.object(hub,"datetime",wraps=hub.datetime) as clock:
                clock.now.return_value = at
                return (client or self.student).get(path if legacy else path+"?classes=1").json["alerts"]
        self.assertFalse(fetch(now,legacy=True))
        self.assertFalse(fetch(now-hub.timedelta(minutes=1)))
        live, = fetch(now)
        self.assertEqual((live["owner"],live["meet"],live["kind"]),(self.sid,link,"class"))
        self.assertNotIn(link,live["body"])
        self.assertIn("Starting now",live["title"])
        delayed, = fetch(now+hub.timedelta(minutes=20))
        self.assertEqual(delayed["id"],live["id"])
        self.assertIn("In progress",delayed["title"])
        self.assertFalse(fetch(now+hub.timedelta(minutes=45)))
        self.assertNotEqual(fetch(now+hub.timedelta(days=7))[0]["id"],live["id"])
        self.assertNotEqual(fetch(now,self.admin)[0]["id"],live["id"])
        self.admin.post(settings,json={"paused":True})
        try:
            self.assertFalse(fetch(now))
        finally:
            self.admin.post(settings,json={"paused":False})
        friday = now.replace(day=4,hour=9,minute=45)
        self.assertFalse(fetch(friday-hub.timedelta(minutes=1)))
        early, = fetch(friday)
        self.assertIn("In 15 min",early["title"])
        self.assertIsNone(early["meet"])
        with hub.get_db() as db:
            db.execute("DELETE FROM schedule WHERE block_id=? AND day_of_week='FRI'",(b["id"],))
            db.execute("DELETE FROM ilearn_members WHERE user_id=?",(self.sid,))
        self.assertFalse(fetch(friday,self.admin))
        self.assertFalse(fetch(now))

    def test_android_class_wakes(self):
        b = self.join_example_classes()
        now = hub.datetime(2030,1,5,10,45,tzinfo=hub.PH_TZ)
        with hub.get_db() as db:
            db.execute("DELETE FROM class_reminder_log")
        with patch.object(hub,"send_push_to_all_detailed"), patch.object(hub,"wake_android") as wake:
            hub._check_and_send_class_reminders(now)
            wake.assert_not_called()
            for minute in (15,16):
                hub._check_and_send_class_reminders(now+hub.timedelta(minutes=minute))
            wake.assert_called_once_with("",block_id=b["id"],classes=True)
            wake.reset_mock()
            hub._check_and_send_class_reminders(now.replace(day=4,hour=9))
            wake.assert_called_once_with("",block_id=b["id"],classes=True)
        route = "/api/android/device"
        self.student.post(route,json={"token":"s"*60,"class_alerts":True})
        self.admin.post(route,json={"token":"a"*60})
        with patch.dict(os.environ,FCM_SERVICE_ACCOUNT_JSON=""):
            self.assertEqual(hub.wake_android("",block_id=b["id"])["devices"],2)
            self.assertEqual(hub.wake_android("",block_id=b["id"],classes=True)["devices"],1)
            self.assertEqual(hub.wake_android("",block_id="other",classes=True)["devices"],0)

    def test_android_admin_messages(self):
        path = "/api/android/reminders"
        device = "/api/android/device"
        link = "https://meet.google.com/abc-defg-hij"
        token = "a"*100
        self.assertEqual(self.guest.post(device,json={"token":token}).status_code,401)
        self.assertEqual(self.student.post(device,json={"token":"bad"}).status_code,400)
        self.assertTrue(self.student.post(device,json={"token":token}).json["ok"])
        with patch.dict(os.environ, FCM_SERVICE_ACCOUNT_JSON=""), patch.object(
                hub,"send_push_to_all_detailed",return_value=dict(sent=0,total=0,errors=[])):
            for target in (self.sid, ""):
                result=self.admin.post("/api/admin/messages",json=dict(target_user_id=target,
                    title="Class now", body="Join "+link)).json
                self.assertEqual(result["android"],dict(devices=1,accepted=0))
        alerts=self.student.get(path).json["alerts"]
        self.assertEqual(len(alerts),2)
        self.assertEqual(len(self.admin.get(path).json["alerts"]),1)
        self.assertEqual(self.student.get(path).json["reminder"],alerts[-1])
        for alert in alerts:
            self.assertEqual(alert["meet"],link)
            self.assertEqual(alert["owner"],self.sid)
            self.assertNotIn(link,alert["body"])
        with patch.dict(os.environ, FCM_SERVICE_ACCOUNT_JSON='{"project_id":"test"}'), patch(
                "google.oauth2.service_account.Credentials.from_service_account_info") as creds, patch(
                "requests.post") as send:
            creds.return_value.token="test"
            send.return_value.ok=True
            self.assertEqual(hub.wake_android(self.aid)["devices"],0)
            self.assertEqual(hub.wake_android(self.sid)["accepted"],1)
            send.assert_called_once()
            self.assertEqual(send.call_args.kwargs["json"]["message"]["data"],{"refresh":"alerts"})
        with hub.get_db() as db:
            db.execute("UPDATE admin_messages SET created_at='2020-01-01T00:00:00+00:00'")
            db.execute("DELETE FROM android_devices")
        self.assertEqual(self.student.get(path).json["alerts"],[])

    def test_messages_and_push(self):
        with patch.object(hub, "send_push_to_all_detailed", return_value=dict(
                sent=1, total=1, errors=[])) as push:
            result = self.admin.post("/api/admin/messages", json=dict(
                target_user_id=self.sid, title="Hello", body="Private"))
            self.assertEqual(result.json["push_sent"], 1)
            push.assert_called_once_with("Hello", "Private", "/", target_user_id=self.sid)
        self.assertEqual(self.student.get("/api/messages").json["messages"][0]["body"], "Private")
        self.assertFalse(self.admin.get("/api/messages").json["messages"])
