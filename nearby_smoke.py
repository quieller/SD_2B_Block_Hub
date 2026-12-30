"""Exercise offline sharing with two isolated clients, real QR images and a local data channel."""
import base64
import logging
import os
import tempfile
import threading
from unittest.mock import patch

from playwright.sync_api import sync_playwright
from werkzeug.serving import make_server


def student(browser, url, name, width):
    context = browser.new_context(viewport={"width": width, "height": 844}, has_touch=True,
                                  is_mobile=True, reduced_motion="reduce", timezone_id="Asia/Manila")
    page = context.new_page()
    page.set_default_timeout(9000)
    page.on("pageerror", lambda e: print("JS error", name, e))
    page.route("https://**", lambda r: r.abort())
    page.clock.set_fixed_time("2026-12-23T01:12:00Z")
    page.goto(url)
    page.click("#auth-tab-register")
    for field, value in (("name", name), ("username", name.lower()), ("password", "test-password"),
                         ("password-confirm", "test-password"), ("invite", "test-invite")):
        page.fill("#reg-" + field, value)
    page.click("#auth-register-btn")
    page.wait_for_function("() => window.nearby && cache.quizzes.length && !isSyncing")
    page.evaluate("navigator.serviceWorker.ready")
    page.click('[data-tab="quizzes"]:visible')
    return page


def scan(sender, receiver):
    image = sender.locator("#nearby-view canvas").evaluate("el=>el.toDataURL()")
    receiver.locator('#nearby-view input[type=file]').set_input_files(
        dict(name="qr.png", mimeType="image/png", buffer=base64.b64decode(image.split(",")[1])))
    receiver.wait_for_timeout(500)


def pair(host, guest):
    scan(host, guest)
    guest.wait_for_selector("#nearby-view canvas")
    host.click('#nearby-actions button:has-text("Scan their reply")')
    scan(guest, host)


def online_scan(browser, url):
    sender = student(browser, url, "Sender", 390)
    receiver = student(browser, url, "Receiver", 360)
    sender.click("#open-create-quiz-btn")
    sender.fill("#quiz-title","QR only")
    sender.select_option("#quiz-course","IT 2206")
    sender.evaluate("""() => {
        draftQuestions=[{prompt:"First letter?",options:["A","B"],correct_index:0},
                        {prompt:"A database language?",kind:"identification",answer:"SQL"}];
        renderQuizzes();
    }""")
    sender.click("#share-draft")
    receiver.click('#tab-quizzes [data-qr-scan]')
    scan(sender,receiver)
    receiver.click('#nearby-actions button:has-text("Save and host")')
    receiver.wait_for_function("() => arenaRoom?.quiz_title==='QR only' && !arenaRoom.local")
    code=receiver.evaluate("arenaRoom.code")
    assert sender.request.post(url+"/api/arena/join",data=dict(code=code)).ok
    receiver.click("#arena-start-btn")
    receiver.wait_for_selector('[data-arena-choice="0"]')
    receiver.click(".arena-leave-btn")
    receiver.wait_for_selector("#arena-stage",state="hidden")
    receiver.reload()
    receiver.wait_for_function("() => window.nearby && !isSyncing && studio.choices.some(q=>q.localCopy)")
    receiver.click('[data-tab="quizzes"]:visible')
    receiver.click("#solo-quiz-picker-btn")
    receiver.locator('[data-select-arena-quiz]',has_text="QR only").click()
    receiver.click("#quick-cards")
    receiver.wait_for_selector("#fc-toggle-btn")
    receiver.click("#fc-close-btn")
    receiver.click("#quick-start")
    receiver.wait_for_selector("#quiz-runner .arcade-prompt")
    assert receiver.evaluate("soloState.practice && activeQuiz.questions.length===2")
    receiver.click("#cancel-quiz-btn")
    receiver.click("#leave-quiz")
    receiver.click('[data-mode="live"]')
    receiver.click("#arena-quiz-picker-btn")
    receiver.locator('[data-select-arena-quiz]',has_text="QR only").click()
    receiver.click("#arena-create-btn")
    receiver.wait_for_function("() => arenaRoom?.quiz_title==='QR only'")
    receiver.click(".arena-leave-btn")
    sender.context.close()
    receiver.context.close()
    print("QR download, online host/join, reload, flashcards, solo and rehost passed")


def check(browser, url, server):
    host = student(browser, url, "Jules", 390)
    guest = student(browser, url, "Kai", 360)
    observer = student(browser, url, "Sam", 412)
    # Save one server deck before disconnecting. Neither guest nor host needs the API after this point.
    host.click("#quick-cards")
    host.click("#fc-close-btn")
    for page in (host, guest, observer):
        page.context.set_offline(True)
        page.reload(wait_until="domcontentloaded")
        page.wait_for_function("() => window.nearby && !navigator.onLine")
        page.click('[data-tab="quizzes"]:visible')
    server.shutdown()
    server.server_close()
    host.click("#share-quiz")
    host.wait_for_selector("#nearby-view canvas")
    guest.click('#tab-quizzes [data-qr-scan]')
    for _ in range(16):
        scan(host, guest)
        if guest.is_visible('#nearby-actions button:has-text("Save and practice")'):
            break
        host.click('#nearby-actions button:has-text("Next part")')
    guest.click('#nearby-actions button:has-text("Save and practice")')
    guest.wait_for_selector("#quiz-runner .arcade-prompt")
    assert guest.evaluate("soloState.practice && !activeQuiz.id")
    assert guest.evaluate("getAvailableQuizzes().some(q=>q.downloadId && !q.localCopy && planner.hasDeck(q.id))")
    guest.reload(wait_until="domcontentloaded")
    guest.wait_for_function("() => window.nearby && studio.choices.some(q=>q.downloadId && planner.hasDeck(q.id))")
    guest.click('[data-tab="quizzes"]:visible')
    guest.click("#quick-start")
    guest.wait_for_selector("#quiz-runner .arcade-prompt")
    guest.click("#cancel-quiz-btn")
    guest.click("#leave-quiz")
    host.click("#nearby-close")
    host.click('[data-tab="modules"]:visible')
    host.evaluate("""() => notesReader.open({title:"Query notes",course_code:"IT 2206",pending:true,text:"SELECT * FROM classes; café 茶"})""")
    host.click("#share-note")
    guest.click('[data-tab="modules"]:visible')
    # Feed a QR image through the video frame loop without using a real camera.
    guest.evaluate("""async url => {
        const image=new Image();
        image.src=url;
        await image.decode();
        const canvas=document.createElement("canvas");
        canvas.width=canvas.height=720;
        const ctx=canvas.getContext("2d");
        ctx.drawImage(image,0,0,720,720);
        const original=navigator.mediaDevices.getUserMedia;
        navigator.mediaDevices.getUserMedia=async()=>{
            navigator.mediaDevices.getUserMedia=original;
            const stream=canvas.captureStream(10);
            window.testTrack=stream.getTracks()[0];
            setTimeout(()=>ctx.drawImage(image,0,0,720,720),120);
            return stream;
        };
    }""", host.locator("#nearby-view canvas").evaluate("el=>el.toDataURL()"))
    guest.click('#tab-modules [data-qr-scan]')
    guest.click('#nearby-actions button:has-text("Save and read")')
    guest.locator("#note-content",has_text="SELECT * FROM").wait_for()
    assert guest.evaluate("testTrack.readyState==='ended'")
    assert guest.inner_text("#note-content") == "SELECT * FROM classes; café 茶"
    guest.click("#note-close")
    host.click("#nearby-close")
    host.click("#note-close")
    guest.reload(wait_until="domcontentloaded")
    guest.click('[data-tab="modules"]:visible')
    guest.click("#personal-notes .read-note")
    guest.locator("#note-content",has_text="SELECT * FROM").wait_for()
    assert guest.inner_text("#note-content") == "SELECT * FROM classes; café 茶"
    assert not guest.locator("#nearby-notes, #modules-count, .hub-storage").count()
    guest.click("#note-save")
    guest.fill("#writer-body","My revised query")
    guest.click("#writer-save")
    guest.locator("#note-content",has_text="My revised query").wait_for()
    guest.click("#note-close")
    # Restore the same transfer alongside an image before an offline restart.
    guest.evaluate("""async () => {
        const data=await import('/static/nearby-data.mjs');
        await data.saveItem(await data.makeNote({pending:true,title:"Query notes",
            course_code:"IT 2206",text:"SELECT * FROM classes; café 茶"}));
        const canvas=document.createElement("canvas");
        await data.saveItem([1,"png","Diagram","IT 2206",canvas.toDataURL().split(",")[1]]);
    }""")
    guest.reload(wait_until="domcontentloaded")
    guest.click('[data-tab="modules"]:visible')
    guest.click("#personal-notes .read-note:has-text('Diagram')")
    guest.wait_for_function("() => document.querySelector('#note-content img')?.naturalWidth>0")
    guest.once("dialog",lambda d:d.accept())
    guest.click("#note-save")
    guest.wait_for_selector("#note-reader",state="hidden")
    assert guest.locator("#personal-notes .read-note").count()==1
    guest.fill("#note-search","revised")
    guest.click("#personal-notes .read-note")
    assert guest.inner_text("#note-content")=="My revised query"
    guest.click("#note-close")
    print("Offline reload, editing, repeat transfer, search and image removal passed")
    host.click('[data-tab="quizzes"]:visible')
    host.click('[data-mode="live"]')
    host.click("#host-nearby")
    host.wait_for_selector(".nearby-lobby")
    host.click(".arena-leave-btn")
    host.click('[data-mode="solo"]')
    host.click("#open-create-quiz-btn")
    host.fill("#quiz-title","Database basics")
    host.select_option("#quiz-course","IT 2206")
    host.evaluate("""() => {
        draftQuestions=[
            {prompt:"First letter?",options:["A","B"],correct_index:0},
            {prompt:"A database language?",kind:"identification",answer:"SQL"}
        ];
        renderQuizzes();
    }""")
    host.click("#share-draft")
    guest.click('[data-tab="quizzes"]:visible')
    guest.click('#tab-quizzes [data-qr-scan]')
    scan(host, guest)
    guest.click('#nearby-actions button:has-text("Save and practice")')
    guest.click("#cancel-quiz-btn")
    guest.click("#leave-quiz")
    host.click("#nearby-close")
    host.click('[data-tab="quizzes"]:visible')
    guest.click("#nearby-quizzes .nearby-row:has-text('Database basics') button:has-text('Options')")
    guest.click('#nearby-actions button:has-text("Host offline")')
    # The student who received the draft hosts it.
    host, guest = guest, host
    guest.click('[data-mode="live"]')
    # Chromium's emulated offline state also blocks LAN traffic. Restore local
    # networking for WebRTC only after closing the HTTP server. No signaling API.
    for client in (guest,host,observer):
        client.context.set_offline(False)
        client.route("**/api/**", lambda r:r.abort())
    host.click("#invite-nearby")
    guest.click("#join-nearby")
    host.wait_for_timeout(1000)
    print("Pairing while origin server is stopped")
    pair(host, guest)
    guest.wait_for_selector("#arena-stage .lobby-player", timeout=22500)
    assert host.locator("#arena-stage .lobby-player").count() == 2
    observer.click('[data-mode="live"]')
    observer.click("#room-hotspot")
    observer.click("#join-nearby")
    host.click("#invite-nearby")
    pair(host,observer)
    observer.wait_for_selector("#arena-stage .lobby-player")
    guest.locator("#arena-stage .lobby-player").nth(2).wait_for()
    host.click("#arena-start-btn")
    observer.click('[data-arena-choice="0"]')
    guest.click('[data-arena-choice="1"]')
    host.click('[data-arena-choice="0"]')
    host.click("#arena-next-btn")
    observer.click(".arena-leave-btn")
    guest.fill("#arena-answer","sql")
    host.fill("#arena-answer","wrong")
    host.keyboard.press("Enter")
    guest.wait_for_timeout(1200)
    assert guest.input_value("#arena-answer") == "sql"
    guest.focus("#arena-answer")
    guest.keyboard.press("Enter")
    host.click("#arena-next-btn")
    guest.wait_for_selector("#arena-stage .lb-row")
    assert guest.evaluate("arenaRoom.players.every(p=>p.correct_count===1)")
    assert host.evaluate("arenaRoom.players.map(p=>p.points)") == guest.evaluate("arenaRoom.players.map(p=>p.points)")
    host.click("#arena-start-btn")
    guest.wait_for_selector("[data-arena-choice]")
    host.clock.set_fixed_time("2026-12-23T01:12:22Z")
    host.wait_for_selector("#arena-next-btn")
    host.click(".arena-leave-btn")
    guest.wait_for_selector("#arena-stage",state="hidden")
    print("Three-player room, disconnect, multiple choice, identification, standings, rematch and close passed")
    for page in (host,guest):
        assert page.evaluate("!outbox.attempts.length && !outbox.quizzes.length && !outbox.notes.length")
    host.click('[data-tab="modules"]:visible')
    host.evaluate("""() => notesReader.open({title:"Long file",course_code:"IT 2206",pending:true,text:"Long text ".repeat(20000)})""")
    host.click("#share-note")
    guest.click('[data-tab="modules"]:visible')
    guest.click('#tab-modules [data-qr-scan]')
    pair(host,guest)
    guest.click('#nearby-actions button:has-text("Save and read")')
    guest.locator("#note-content",has_text="Long text").wait_for()
    assert guest.text_content("#note-content")=="Long text "*20000
    print("Multi-chunk offline file transfer passed")
    assert guest.inner_text("#note-save")=="Edit"
    guest.click("#note-save")
    guest.once("dialog",lambda d:d.accept())
    guest.click("#writer-delete")
    guest.wait_for_selector("#personal-notes .read-note:has-text('Long file')",state="detached")
    assert host.evaluate("""async () => {
        const data=await import('/static/nearby-data.mjs');
        const list=await data.listItems();
        return list.length===2 && list.every(x=>x.owner===ownerId);
    }""")
    assert guest.evaluate("""async () => !(await (await import('/static/nearby-data.mjs')).listItems()).length""")
    # Use the same storage database with a different account key.
    assert host.evaluate("""async () => {
        const db=await new Promise(resolve=>{
            const request=indexedDB.open("2byte-nearby");
            request.onsuccess=()=>resolve(request.result);
        });
        const store=db.transaction("labels").objectStore("labels");
        const other=store.index("owner").getAll("different-account");
        const empty=await new Promise(resolve=>{other.onsuccess=()=>resolve(!other.result.length)});
        db.close();
        return empty;
    }""")
    print("Private shelves and removal passed")


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(DATA_DIR=folder, SECRET_KEY="smoke")
        with patch("threading.Thread.start"):
            import app
        from sample_classes import invite
        with app.get_db() as db:
            invite(db,with_classes=True)
        app.app.config["SESSION_COOKIE_SECURE"]=False
        server=make_server("127.0.0.1",0,app.app,threaded=True)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch()
                online_scan(browser,f"http://127.0.0.1:{server.server_port}/")
                check(browser,f"http://127.0.0.1:{server.server_port}/",server)
                browser.close()
        finally:
            server.shutdown()
            server.server_close()
