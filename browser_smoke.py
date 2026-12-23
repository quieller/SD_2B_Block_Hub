"""Optional browser checks. Requires Playwright and Chromium, uses a temporary database."""
import base64
import logging
import os
import tempfile
import threading
from unittest.mock import patch

from playwright.sync_api import sync_playwright
from werkzeug.serving import make_server


def check_offline_lecture(page, context):
    page.locator("#scanner-status", has_text="Ready offline").wait_for(state="attached", timeout=30000)
    context.set_offline(True)
    page.reload()
    page.click('[data-tab="quizzes"]:visible')
    page.click("#open-lecture-btn")
    assert page.get_attribute("#lecture-camera", "capture") == "environment"
    # Exercise the real, cold OCR worker on a reproducible slide with the network off.
    slide = page.evaluate("""() => {
        const canvas = document.createElement("canvas");
        canvas.width = 1250; canvas.height = 250;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "white"; ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = "black"; ctx.font = "44px Arial";
        ctx.fillText("A database stores information.", 50, 90);
        ctx.fillText("A primary key identifies a record.", 50, 170);
        return canvas.toDataURL().split(",")[1];
    }""")
    page.set_input_files("#lecture-camera", dict(name="slide.png", mimeType="image/png",
                                                buffer=base64.b64decode(slide)))
    page.wait_for_selector("#take-photo:enabled", timeout=35000)
    page.click('#scan-image button[aria-label="database"]')
    assert page.input_value("#scan-result") == "database"
    page.evaluate("navigator.clipboard.writeText = async value => { window.copiedText = value; }")
    page.click("#scan-copy")
    assert page.evaluate("window.copiedText") == "database"
    assert page.input_value("#lecture-text") == ""
    page.click("#scan-none")
    page.drag_and_drop('#scan-image button[aria-label="primary"]', '#scan-image button[aria-label="key"]')
    assert page.input_value("#scan-result") == "primary key"
    page.fill("#scan-prompt", "What uniquely identifies a record?")
    page.click("#scan-add-question")
    assert page.input_value("#scan-result") == ""
    assert page.input_value("#lecture-text") == ""
    assert page.evaluate("draftQuestions[0].answer") == "primary key"
    page.click("#scan-all")
    page.click("#scan-add")
    notes = page.input_value("#lecture-text")
    assert "database" in notes and "primary key" in notes, (notes, page.inner_text("#scan-message"))
    page.fill("#lecture-text", " ".join(notes.splitlines()))
    page.click("#split-notes")
    page.click("#choose-blanks")
    assert page.locator(".blank-line").count() == 2
    assert page.locator('.blank-line [aria-pressed=true]').all_text_contents() == ["database", "primary", "key"]
    for width in [320, 390, 1280]:
        page.set_viewport_size(dict(width=width, height=840))
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
    page.get_by_role("button", name="information", exact=True).click()
    page.get_by_role("button", name="database", exact=True).click()
    page.get_by_role("button", name="key", exact=True).click()
    page.get_by_role("button", name="primary", exact=True).click()
    page.check("#phrase-mode")
    page.get_by_role("button", name="key", exact=True).click()
    page.click("#add-blanks")
    assert page.evaluate("draftQuestions.map(q => q.answer)") == ["primary key", "database", "primary key"]
    page.click("#share-lecture summary")
    page.fill("#note-title", "Database notes")
    assert page.evaluate("Array.from(document.querySelector('#note-course').options).slice(1).map(o => o.value)") == page.evaluate("buildSubjectsData().map(s => s.code)")
    page.select_option("#note-course", "IT 2206")
    page.select_option("#note-term", "Prelim")
    page.once("dialog", lambda dialog: dialog.accept())
    page.click("#send-lecture")
    assert page.evaluate("outbox.notes.length") == 1
    page.reload()
    page.click('[data-tab="modules"]:visible')
    page.get_by_text("Queued for sharing").wait_for()
    page.click('[data-tab="quizzes"]:visible')
    page.click("#open-create-quiz-btn")
    assert "database" in page.input_value("#lecture-text")
    before = page.evaluate("[cache.attempts.length, outbox.attempts.length, outbox.quizzes.length]")
    page.click("#practice-draft")
    page.get_by_text("What uniquely identifies a record?", exact=True).wait_for()
    for answer in ["primary key", "DATABASE", "primary   key"]:
        page.fill("#solo-answer", answer)
        page.keyboard.press("Enter")
        page.wait_for_selector(".fb-correct")
        page.click("#solo-next-btn")
    page.wait_for_selector("#practice-again")
    assert page.evaluate("[cache.attempts.length, outbox.attempts.length, outbox.quizzes.length]") == before
    page.click("#cancel-quiz-btn")
    page.click("#lecture-builder > summary")
    page.fill("#lecture-text", "")
    for _ in range(3):
        page.locator(".remove-draft-btn").first.click()
    page.click("#back-from-create-btn")
    context.set_offline(False)
    page.click('[data-tab="modules"]:visible')
    page.click(".module-note summary")
    page.locator(".module-note .body-text", has_text="primary key").wait_for()
    assert page.evaluate("outbox.notes.length") == 0
    assert page.locator(".module-note").count() == 1
    print("Offline lecture scan, blank selection, draft recovery and private practice passed")


def check(browser, url, app):
    errors = []
    context = browser.new_context(viewport=dict(width=390, height=844))
    page = context.new_page()
    page.set_default_timeout(6500)
    page.on("pageerror", lambda e: (errors.append(e), print(e)))
    page.on("response", lambda res: errors.append((res.status, res.url)) if res.status >= 500 else None)
    page.route("https://**", lambda route: route.abort())
    page.goto(url)
    page.click("#auth-tab-register")
    for key, value in (("name", "Sample Student"), ("username", "sample"),
                       ("password", "test-password"), ("password-confirm", "test-password"),
                       ("invite", "test-invite")):
        page.fill("#reg-" + key, value)
    page.click("#auth-register-btn")
    page.wait_for_function("() => typeof cache !== 'undefined' && cache.quizzes.length > 0")
    page.evaluate("navigator.serviceWorker.ready")
    assert not page.locator("#admin-panel").count()
    page.wait_for_function("() => !!document.querySelector('#today-strip li')")
    assert page.locator('meta[property="og:image"]').get_attribute("content").startswith("https://")
    page.evaluate("""() => {
      const dates = [4, 1, 5, 3, 2].map(n => ({external_id: String(n), title: 'Day ' + n,
        due_at: new Date(Date.now() + n * 86400000).toISOString()}));
      cache.tasks = dates;
      completedTaskIds.add("1");
      renderToday();
    }""")
    titles = page.locator("#today-strip div:last-child li").all_text_contents()
    assert [s[-1] for s in titles] == ["2", "3", "4"], titles
    assert page.evaluate("""() => computeDailyStreak([0,2,3].map(d =>
        ({ submitted_at: new Date(Date.now() - d*86400000).toISOString() }))).streak""") == 3
    print("Registered, synced, checked deadlines and streak forgiveness")
    for width in [320, 390, 1280]:
        page.set_viewport_size(dict(width=width, height=840))
        for tab in ["home", "modules", "quizzes", "profile"]:
            page.click(f'[data-tab="{tab}"]:visible')
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (tab, width)
        print("Layout checked", width)
    page.click('[data-tab="modules"]:visible')
    page.wait_for_selector('[data-cache-file][aria-pressed=true]')
    page.click("[data-cache-file]")
    page.wait_for_selector('[data-cache-file][aria-pressed=false]')
    page.evaluate("syncNow()")
    assert page.locator("[data-cache-file]").get_attribute("aria-pressed") == "false"
    page.click("[data-cache-file]")
    page.wait_for_selector('[data-cache-file][aria-pressed=true]')
    print("Offline module toggle passed")
    check_offline_lecture(page, context)
    page.click('[data-tab="quizzes"]:visible')
    page.click("#open-create-quiz-btn")
    page.fill("#quiz-title", "Browser Quiz")
    assert page.evaluate("""() => {
        const codes = () => buildSubjectsData().map(s => s.code);
        const expected = JSON.stringify(codes());
        cache.quizzes.push({course_code: "FAKE 9999"});
        cache.modules.push({course_code: "FAKE 9999"});
        const unchanged = JSON.stringify(codes()) === expected;
        cache.quizzes.pop();
        cache.modules.pop();
        return unchanged && ["quiz-course", "note-course"].every(id =>
          JSON.stringify(Array.from(document.getElementById(id).options).slice(1).map(o => o.value)) === expected);
    }""")
    page.select_option("#quiz-course", "IT 2206")
    assert not page.locator("#choice-fields").is_visible()
    page.click("#write-question > summary")
    assert page.locator("#choice-fields").is_visible()
    page.click(".paste-questions summary")
    assert not page.locator("#choice-fields").is_visible()
    page.fill("#paste-text", "A statement | True\nCapital | Tokyo")
    page.click("#paste-add")
    page.click("#save-quiz-btn")
    assert page.evaluate("outbox.quizzes.length") == 0
    context.set_offline(True)
    page.reload()
    page.click('[data-tab="quizzes"]:visible')
    page.click("#open-create-quiz-btn")
    assert page.input_value("#quiz-title") == "Browser Quiz"
    assert page.input_value("#quiz-course") == "IT 2206"
    assert page.locator(".draft-item").count() == 2
    page.select_option("#quiz-visibility", "published")
    page.click("#save-quiz-btn")
    assert page.evaluate("outbox.quizzes.length") == 1
    context.set_offline(False)
    page.wait_for_function("() => !isSyncing && outbox.quizzes.length === 0")
    page.fill("#quiz-library-search", "Browser Quiz")
    page.click(".start-quiz-btn:visible")
    page.keyboard.press("1")
    page.wait_for_selector("#solo-next-btn")
    page.keyboard.press("Enter")
    page.fill("#solo-answer", "tokyo")
    page.keyboard.press("Enter")
    page.wait_for_selector("#solo-next-btn")
    page.keyboard.press("Enter")
    page.wait_for_selector("#score-num")
    assert page.evaluate("cache.attempts[0].score") == 2
    page.click("#cancel-quiz-btn")
    print("Offline draft, reconnect and keyboard quiz passed")
    page.click('[data-tab="profile"]:visible')
    page.click("#logout-btn")
    page.wait_for_selector("#auth-login-form")
    assert app.test_cli_runner().invoke(args=["set-role", "sample", "admin"]).exit_code == 0
    page.fill("#login-username", "sample")
    page.fill("#login-password", "test-password")
    page.click("#auth-login-btn")
    page.wait_for_selector("#admin-panel", state="attached")
    page.click('[data-tab="profile"]:visible')
    page.wait_for_selector("#admin-members-list .admin-member-row")
    for theme in ["light", "dark"]:
        if theme == "dark":
            page.click("#profile-theme-btn")
        assert page.evaluate("document.documentElement.dataset.theme") == theme
        page.evaluate("Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished))")
        page.focus("#member-name-input")
        page.keyboard.press("Tab")
        page.keyboard.press("Shift+Tab")
        ratios = page.evaluate("""() => {
            function light(rgb) {
                return rgb.match(/[0-9]+/g).slice(0, 3).reduce((v, n, i) => {
                    const x = Number(n) / 255;
                    return v + [0.2126, 0.7152, 0.0722][i] * (x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4);
                }, 0);
            }
            function compare(a, b) {
                return (Math.max(light(a), light(b)) + .05) / (Math.min(light(a), light(b)) + .05);
            }
            const input = document.querySelector("#member-name-input");
            const focus = getComputedStyle(input);
            if (!input.matches(":focus-visible") || focus.outlineStyle !== "solid") throw Error("Focus hidden");
            const bg = getComputedStyle(input.closest(".card-surface")).backgroundColor;
            return [compare(focus.outlineColor, bg), ...["#save-name-btn", "#logout-btn", "#arena-join-btn", "#arena-create-btn"].map(id => {
                const style = getComputedStyle(document.querySelector(id));
                return compare(style.color, style.backgroundColor);
            })];
        }""")
        print(theme, "focus and button ratios", [round(r, 2) for r in ratios])
        assert ratios[0] >= 3 and min(ratios[1:]) >= 4.5
    page.click('[data-tab="quizzes"]:visible')
    page.fill("#quiz-library-search", "Browser Quiz")
    page.click(".host-stage-btn:visible")
    page.click("#arena-start-btn")
    page.wait_for_selector("[data-arena-choice]")
    page.keyboard.press("1")
    page.wait_for_selector("#arena-next-btn")
    page.keyboard.press("Enter")
    page.fill("#arena-answer", "Tokyo")
    page.wait_for_timeout(1450)
    assert page.input_value("#arena-answer") == "Tokyo"
    page.keyboard.press("Enter")
    page.wait_for_selector("#arena-next-btn")
    page.keyboard.press("Enter")
    page.wait_for_selector("#arena-start-btn")
    page.click(".arena-leave-btn")
    page.click('[data-tab="profile"]:visible')
    print("Live keyboard and polling passed")
    page.click("#logout-btn")
    page.wait_for_selector("#auth-login-form")
    assert not page.locator("#admin-panel").count()
    assert not errors, errors
    print("Admin panel, theme and logout passed")
    context.close()


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(DATA_DIR=folder, BLOCK_INVITE_CODE="test-invite", SECRET_KEY="smoke")
        with patch("threading.Thread.start"):
            import app
        app.app.config["SESSION_COOKIE_SECURE"] = False
        (app.MODULES_DIR / "example.txt").write_bytes(b"Example file")
        with app.get_db() as conn:
            conn.execute("INSERT INTO modules (id,title,file_name,updated_at) VALUES ('m','Example','example.txt','now')")
        server = make_server("127.0.0.1", 0, app.app, threaded=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                check(browser, f"http://127.0.0.1:{server.server_port}/", app.app)
                browser.close()
        finally:
            server.shutdown()
            server.server_close()
