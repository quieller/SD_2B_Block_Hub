"""Temporary users, local HTTP, synthetic scraper data. Run python block_smoke.py."""
import asyncio
import re
import uuid
import logging
import os
import tempfile
import threading
from unittest.mock import patch
from playwright.sync_api import sync_playwright
from werkzeug.serving import make_server
from windows_scraper.client import send, choose
from windows_scraper import reader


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


SAMPLE = [
    dict(external_id="one",kind="announcement",course_code="IT 2206",title="Block gathering"),
    dict(external_id="two",kind="task",course_code="IT 2206",title="Database worksheet",due_at="2027-01-05")
]


def connect_fixture(page,url):
    """Provide the shared feed for the general browser suite's temporary account."""
    import app
    from sample_classes import populate
    assert page.is_hidden("#updates-heading")
    assert page.is_hidden("#today-strip")
    bid = uuid.uuid4().hex
    code = app.blocks.code()
    with app.get_db() as db:
        db.execute("INSERT INTO ilearn_blocks(id,name,code) VALUES(?,?,?)",(bid,bid,code))
        populate(db,bid)
        setup = app.blocks.issue_setup(db,bid)
    key = send(url.rstrip("/"),{"setup":setup})["upload_key"]
    send(url.rstrip("/"),{"tasks":SAMPLE},key)
    profile(page)
    if page.is_visible("#ilearn-leave"):
        page.once("dialog",lambda d:d.accept())
        page.click("#ilearn-leave")
        page.wait_for_selector("#ilearn-code")
        settled(page)
    page.fill("#ilearn-code",code)
    page.click("#ilearn-join button[type=submit]")
    page.wait_for_selector("#ilearn-leave")
    page.click('[data-tab="home"]:visible')
    page.wait_for_selector("#updates-heading")
    settled(page)
    page.wait_for_selector("#daily-start:has-text('Start challenge')")
    assert page.locator("#tasks-list article").count()==2
    return code


async def sample_reader():
    from playwright.async_api import async_playwright
    subject = reader.HOME+"/class/123"
    pages = {
        reader.HOME: '<a href="/student/class/123">IT 2206</a><a href="/student/class/456">Private</a>',
        subject: """<div class="col-md-9">
          <div class="card"><strong>Database worksheet</strong><p>Due January 5, 2027</p></div>
          <a href="/student/class/123/post/42"><div class="card"><strong>Block gathering</strong>
          <p>More details</p></div></a></div>""",
        subject+"/post/42": '<div class="sp-content-text">Room 212 at noon <a href="https://meet.google.com/abc-defg-hij">Join</a></div>',
    }
    visited = []
    async def respond(route):
        url = route.request.url
        visited.append(url)
        await route.fulfill(status=200 if url in pages else 404, body=pages.get(url,""),content_type="text/html")
    async with async_playwright() as pw:
        browser=await pw.chromium.launch()
        context=await browser.new_context()
        page=await context.new_page()
        await page.context.route("**/*",respond)
        with patch("builtins.input",return_value="1"):
            selected=choose(await reader.classes(page))
        items=await reader.scrape(page,selected)
        await browser.close()
    assert visited==list(pages),visited
    assert len(items)==2 and items[0]["due_at"]=="January 5, 2027" and items[0]["kind"]=="task",items
    assert items[1]["kind"]=="announcement" and "meet.google.com" in items[1]["body"]
    return items


def check(browser,url,server,items):
    errors=[]
    def student(name,width,super_admin=False):
        import app
        from sample_classes import invite
        with app.get_db() as db:
            invite(db)
        with server.test_client() as client:
            response=client.post("/api/auth/register",json=dict(username=name, display_name=name,
                password="test-password",invite_code="test-invite"))
            assert response.status_code==201
        with app.get_db() as db:
            db.execute("DELETE FROM ilearn_blocks WHERE id='fixture'")
        if super_admin:
            result=server.test_cli_runner().invoke(args=["set-role",name,"super_admin"])
            assert result.exit_code==0,result.exception
        page=browser.new_page(viewport={"width":width,"height":820},reduced_motion="reduce")
        page.set_default_timeout(15000)
        page.add_locator_handler(page.locator("#close-class-alert"),lambda button:button.click())
        page.on("pageerror",lambda e:errors.append(e))
        page.route("https://**",lambda r:r.abort())
        page.goto(url)
        page.fill("#login-username",name)
        page.fill("#login-password","test-password")
        page.click("#auth-login-btn")
        page.wait_for_selector("#daily-start:has-text('Join a block')")
        settled(page)
        assert not page.locator("#course-row [data-open-subject]").count()
        assert page.evaluate("!cache.subjects.length && !cache.quizzes.length && !cache.schedule.length")
        return page
    owner=student("superuser",360,True)
    profile(owner)
    owner.click("#show-management")
    assert owner.inner_text("#show-management")=="Super admin"
    owner.fill("#block-name","SD 2B")
    owner.check("#block-scraper")
    owner.click("#block-create button")
    owner.wait_for_selector("#block-setup")
    instructions=owner.input_value("#block-instructions")
    setup=re.search(r"[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}",instructions)[0]
    code=owner.inner_text(".join-code")
    assert not owner.evaluate("k=>JSON.stringify(localStorage).includes(k)",setup)
    assert owner.evaluate("document.documentElement.scrollWidth<=innerWidth")
    origin=url.rstrip("/")
    paired=send(origin,{"setup":setup})
    key=paired["upload_key"]
    private=paired["operator_code"]
    owner.click("#dismiss-setup")
    owner.fill("#block-name","SD 2C")
    assert not owner.is_checked("#block-scraper")
    owner.click("#block-create button")
    owner.wait_for_selector(".block-controls:has-text('SD 2C') .subject-form")
    assert owner.is_hidden("#block-setup")
    assert owner.locator(".block-controls").count()==2
    member=student("member",320)
    assert member.is_hidden("#tasks-list")
    member.click("#nav-schedule")
    assert member.is_hidden("#show-deadlines") and member.is_hidden("#weekday-links")
    member.click("#nav-subjects")
    assert "No subjects yet" in member.inner_text("#subjects-grid")
    assert member.is_hidden("#manage-subjects")
    profile(member)
    member.fill("#ilearn-code",code)
    member.click("#ilearn-join button[type=submit]")
    member.wait_for_selector("#ilearn-leave")
    assert member.is_hidden("#show-management")
    assert member.evaluate("document.documentElement.scrollWidth<=innerWidth")
    settled(member)
    member.click("#nav-subjects")
    assert "No subjects yet" in member.inner_text("#subjects-grid")
    assert member.is_hidden("#manage-subjects")
    profile(member)
    member.click("#ilearn-operator summary")
    member.fill("#ilearn-private","-".join(private[i:i+4] for i in range(0,16,4)))
    member.click("#ilearn-claim button")
    member.wait_for_selector("#show-management")
    assert member.is_hidden("#ilearn-operator")
    assert not member.evaluate("k=>JSON.stringify(localStorage).includes(k)",private)
    owner.click("#blocks-refresh")
    owner.wait_for_selector("[data-block-do=demote]",state="attached")
    owner.click(".block-controls:has([data-block-do=demote]) summary:has-text('Members')")
    owner.wait_for_selector("[data-block-do=demote]")
    member.click("#show-management")
    member.wait_for_selector(".block-controls")
    assert member.inner_text("#show-management")=="Block admin"
    assert member.locator(".block-controls").count()==1 and member.inner_text(".block-controls h4")=="SD 2B"
    assert not member.locator("#block-create,#admin-stats-grid,#admin-message-form,[data-block-do=promote],[data-block-do=delete]").count()
    member.click("summary:has-text('Manage block')")
    assert member.is_visible("[data-block-do=rotate]")
    assert member.evaluate("document.documentElement.scrollWidth<=innerWidth")
    member.click("#nav-subjects")
    member.click("#manage-subjects")
    subject=".subject-form[data-action=save_subject]"
    member.fill(subject+" [name=code]","bio101")
    member.fill(subject+" [name=name]","Biology")
    member.click(subject+" button[type=submit]")
    member.wait_for_selector(".subject-entry[data-code='BIO 101']")
    settled(member)
    member.click("[data-block-do=edit_subject]")
    assert member.locator(subject+" [name=code]").get_attribute("readonly") is not None
    member.fill(subject+" [name=name]","Biology 1")
    member.click(subject+" button[type=submit]")
    member.wait_for_selector(".subject-entry:has-text('Biology 1')")
    settled(member)
    member.click("summary:has-text('Class times')")
    slot=".subject-form[data-action=add_class]"
    member.fill(slot+" [name=start]","08:00")
    member.fill(slot+" [name=end]","10:00")
    member.fill(slot+" [name=room]","Lab")
    member.click(slot+" button[type=submit]")
    member.wait_for_selector("[data-slot]")
    settled(member)
    assert member.evaluate("document.documentElement.scrollWidth<=innerWidth")
    member.click("#nav-subjects")
    assert "Biology" in member.inner_text("#subjects-grid")
    assert member.locator("#subjects-grid button").count()==1
    member.click("#nav-schedule")
    assert "BIO 101" in member.inner_text("#schedule-list")
    assert member.is_hidden("#show-deadlines")
    assert send(origin,{"tasks":items,"courses":["IT 2206","PE 4"]},key)["changed"]
    assert not send(origin,{"unchanged":True},key)["changed"]
    member.evaluate("syncNow()")
    assert member.evaluate("buildSubjectsData().map(s=>s.code)") == ["BIO 101","IT 2206","PE 4"]
    member.click("#nav-home")
    assert "Block gathering" in member.inner_text("#tasks-list")
    owner.click("#blocks-refresh")
    block=".block-controls:has(h4:text-is('SD 2B'))"
    remove=block+" [data-code='IT 2206'] [data-block-do=archive_subject]"
    restore=block+" [data-code='IT 2206'] [data-block-do=restore_subject]"
    owner.wait_for_selector(remove,state="attached")
    owner.click(block+" .subject-editor summary")
    owner.once("dialog",lambda d:d.dismiss())
    owner.click(remove)
    assert owner.is_visible(remove)
    owner.once("dialog",lambda d:d.accept())
    owner.click(remove)
    owner.wait_for_selector(restore)
    assert owner.evaluate("document.documentElement.scrollWidth<=innerWidth")
    member.evaluate("syncNow()")
    assert member.evaluate("buildSubjectsData().map(s=>s.code)")==["BIO 101","PE 4"]
    assert "Block gathering" not in member.inner_text("#tasks-list")
    owner.click(restore)
    owner.wait_for_selector(remove)
    member.evaluate("syncNow()")
    assert "Block gathering" in member.inner_text("#tasks-list")
    print("Super admin cancel, remove, sync and restore passed")
    member.click("#nav-schedule")
    member.click("#show-deadlines")
    assert member.is_visible("#month-grid")
    member.evaluate("navigator.serviceWorker.ready")
    member.context.set_offline(True)
    member.reload()
    member.wait_for_selector("#updates-heading")
    member.context.set_offline(False)
    profile(member)
    settled(member)
    member.click("#show-management")
    owner.once("dialog",lambda dialog:dialog.accept())
    owner.click("[data-block-do=demote]")
    owner.wait_for_selector("[data-block-do=promote]")
    member.evaluate("syncNow()")
    member.wait_for_selector("#show-management",state="hidden")
    assert not member.locator("#blocks-admin").count()
    member.once("dialog",lambda dialog:dialog.accept())
    member.click("#ilearn-leave")
    member.wait_for_selector("#ilearn-join")
    member.click("#nav-home")
    assert member.is_hidden("#updates-heading")
    assert member.evaluate("!cache.tasks.length && !cache.subjects.length && !cache.schedule.length && !cache.quizzes.length")
    member.click("#open-search")
    member.fill("#hub-search","Block gathering")
    assert member.locator("#hub-results button").count()==0
    assert not errors,errors
    print("Empty account and block, operator activation, manual subject and schedule, scraper merge, offline, revocation and leave passed")


if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(DATA_DIR=folder, SECRET_KEY="smoke")
        with patch("threading.Thread.start"):
            import app
        app.app.config["SESSION_COOKIE_SECURE"]=False
        server=make_server("127.0.0.1",0,app.app,threaded=True)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            items=asyncio.run(sample_reader())
            with sync_playwright() as pw:
                browser=pw.chromium.launch()
                check(browser,f"http://127.0.0.1:{server.server_port}/",app.app,items)
                browser.close()
        finally:
            server.shutdown()
            server.server_close()
