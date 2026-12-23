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
        with patch.dict(os.environ, DATA_DIR=temp.name, BLOCK_INVITE_CODE="test-invite",
                        SECRET_KEY="local-test-only"), patch("threading.Thread.start"):
            import app as hub
            hub.app.config.update(TESTING=True, SESSION_COOKIE_SECURE=False)
            hub.init_db()

    def setUp(self):
        hub._RATE_BUCKETS.clear()
        hub.ARENA_ROOMS.clear()
        with hub.get_db() as conn:
            for table in ("attempts", "users", "members"):
                conn.execute(f"DELETE FROM {table}")
        self.guest = hub.app.test_client()
        self.admin, self.aid = self.register("officer")
        self.student, self.sid = self.register("student")
        result = hub.app.test_cli_runner().invoke(args=["set-role", "officer", "admin"])
        self.assertEqual(result.exit_code, 0, result.output)
        self.assertEqual(self.admin.get("/api/admin/stats").status_code, 401)
        self.admin.post("/api/auth/login", json=dict(username="officer", password="test-password"))

    def register(self, username):
        client = hub.app.test_client()
        res = client.post("/api/auth/register", json=dict(
            username=username, display_name="Same Name", password="test-password",
            invite_code="test-invite", role="admin"))
        self.assertEqual(res.status_code, 201, res.data)
        return client, res.json["user"]["id"]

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
            conn.execute("INSERT OR REPLACE INTO modules (id,title,file_name,updated_at) VALUES ('m','Demo','sample.txt','now')")
        self.assertEqual(self.admin.post("/api/admin/modules/m/term", json={"term":"Prelim"}).status_code, 200)
        module = self.student.get("/api/sync").json["modules"][0]
        self.assertEqual((module["size_bytes"], module["term"]), (7, "Prelim"))

    def test_messages_and_push(self):
        with patch.object(hub, "send_push_to_all_detailed", return_value=dict(
                sent=1, total=1, errors=[])) as push:
            result = self.admin.post("/api/admin/messages", json=dict(
                target_user_id=self.sid, title="Hello", body="Private"))
            self.assertEqual(result.json["push_sent"], 1)
            push.assert_called_once_with("Hello", "Private", "/", target_user_id=self.sid)
        self.assertEqual(self.student.get("/api/messages").json["messages"][0]["body"], "Private")
        self.assertFalse(self.admin.get("/api/messages").json["messages"])
