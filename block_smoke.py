"""Temporary users, local HTTP, synthetic scraper data. Run python block_smoke.py."""
import json
import logging
import os
from pathlib import Path
import tempfile
import threading
from unittest.mock import patch
from playwright.sync_api import sync_playwright
from werkzeug.serving import make_server
from sync_from_scraper import endpoint, snapshot, upload


def settled(page):
    for _ in range(200):
        if page.evaluate("typeof isSyncing !== 'undefined' && !isSyncing"):
            return
        page.wait_for_timeout(100)
    raise AssertionError("Sync did not finish")


def profile(page):
    page.click("#open-menu")
    page.click('[data-tab="profile"]:visible')
    settled(page)


def connect_fixture(page, url):
    assert page.is_hidden("#updates-heading")
    assert page.is_hidden("#today-strip")
    profile(page)
    page.once("dialog", lambda dialog: dialog.accept())
    page.click('[data-block-action="create"]')
    page.wait_for_selector("#ilearn-setup")
    key = page.input_value("#ilearn-key")
    code = page.input_value("#ilearn-share")
    assert key and code and not page.evaluate("k=>JSON.stringify(localStorage).includes(k)",key)
    page.click("#ilearn-done")
    page.click("#nav-home")
    assert page.is_hidden("#tasks-list")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder)/"latest_tasks.json"
        path.write_text(json.dumps([
            dict(id="one",type="announcement",subject="IT 2206",task_name="Block gathering"),
            dict(id="two",type="task",subject="IT 2206",task_name="Database worksheet",deadline="2027-01-05")
        ]))
        result = upload(endpoint(url),key,snapshot(path))
        assert result["code"] == code.replace("-","")
    page.evaluate("syncNow()")
    page.wait_for_selector("#updates-heading")
    assert page.locator("#tasks-list article").count()==2
    return code


def check(browser,url,server):
    errors=[]
    def student(name,width):
        with server.test_client() as client:
            response=client.post("/api/auth/register",json=dict(username=name, display_name=name,
                password="test-password",invite_code="test-invite"))
            assert response.status_code==201
        page=browser.new_page(viewport={"width":width,"height":820},reduced_motion="reduce")
        page.set_default_timeout(18000)
        page.on("pageerror",lambda e:errors.append(e))
        page.route("https://**",lambda r:r.abort())
        page.goto(url)
        page.fill("#login-username",name)
        page.fill("#login-password","test-password")
        page.click("#auth-login-btn")
        page.wait_for_selector("#daily-start:has-text('Start challenge')")
        settled(page)
        return page
    owner=student("uploader",360)
    code=connect_fixture(owner,url)
    member=student("member",320)
    assert member.is_hidden("#tasks-list")
    member.click("#nav-schedule")
    assert member.is_hidden("#show-deadlines") and member.is_visible("#weekday-links")
    member.click("#nav-subjects")
    member.click('#subjects-grid [data-open-subject="IT 2206"]')
    assert member.is_hidden('[data-subj-tab="updates"]')
    profile(member)
    member.fill("#ilearn-code",code)
    member.click("#ilearn-join button[type=submit]")
    member.wait_for_selector("#ilearn-leave")
    assert member.is_hidden("#ilearn-owner")
    assert member.evaluate("document.documentElement.scrollWidth<=innerWidth")
    member.click("#nav-home")
    assert "Block gathering" in member.inner_text("#tasks-list")
    member.click("#nav-schedule")
    member.click("#show-deadlines")
    assert member.is_visible("#month-grid")
    member.evaluate("navigator.serviceWorker.ready")
    member.context.set_offline(True)
    member.reload()
    member.wait_for_selector("#updates-heading")
    member.context.set_offline(False)
    profile(member)
    member.once("dialog",lambda dialog:dialog.accept())
    member.click("#ilearn-leave")
    member.wait_for_selector("#ilearn-join")
    member.click("#nav-home")
    assert member.is_hidden("#updates-heading")
    assert member.evaluate("!cache.tasks.length")
    member.click("#open-search")
    member.fill("#hub-search","Block gathering")
    assert member.locator("#hub-results button").count()==0
    assert not errors,errors
    print("Owner setup, first upload, join, calendar, offline reload, leave and search passed")


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(DATA_DIR=folder, BLOCK_INVITE_CODE="test-invite", SECRET_KEY="smoke")
        with patch("threading.Thread.start"):
            import app
        app.app.config["SESSION_COOKIE_SECURE"]=False
        server=make_server("127.0.0.1",0,app.app,threaded=True)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser=pw.chromium.launch()
                check(browser,f"http://127.0.0.1:{server.server_port}/",app.app)
                browser.close()
        finally:
            server.shutdown()
            server.server_close()
