"""Optional browser checks. Requires Playwright and Chromium, uses a temporary database."""
import base64
import logging
import os
import tempfile
import threading
from unittest.mock import patch

from playwright.sync_api import sync_playwright
from werkzeug.serving import make_server
from block_smoke import connect_fixture, settled

def check_offline_lecture(page, context):
    page.locator("#scanner-status", has_text="Ready offline").wait_for(state="attached", timeout=30000)
    context.set_offline(True)
    page.reload()
    page.click('[data-tab="quizzes"]:visible')
    page.click("#open-create-quiz-btn")
    page.click('[aria-controls="lecture-builder"]')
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
    page.wait_for_selector("#scan-selection", timeout=35000)
    assert page.is_enabled("#take-photo") and page.is_hidden("#scan-source")
    page.click('#scan-image button[aria-label="database"]')
    assert page.input_value("#scan-result") == "database"
    page.evaluate("navigator.clipboard.writeText = async value => { window.copiedText = value; }")
    page.click("#scan-copy")
    assert page.evaluate("window.copiedText") == "database"
    assert page.input_value("#lecture-text") == ""
    page.click("#scan-none")
    page.drag_and_drop('#scan-image button[aria-label="primary"]', '#scan-image button[aria-label="key"]')
    assert page.input_value("#scan-result") == "primary key"
    assert page.is_hidden("#scan-editor")
    page.click("#scan-question summary")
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
    assert page.is_hidden("#scan-editor") and page.is_hidden("#scan-source")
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
    page.click('.read-note:has-text("Database notes")')
    page.locator("#note-content", has_text="primary key").wait_for()
    page.click("#note-close")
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
    page.click('[aria-controls="lecture-builder"]')
    page.fill("#lecture-text", "")
    for _ in range(3):
        page.locator(".remove-draft-btn").first.click()
    page.click("#back-from-create-btn")
    context.set_offline(False)
    page.click('[data-tab="modules"]:visible')
    # A local preview can open before the reconnect upload has been acknowledged.
    page.wait_for_function("() => navigator.onLine && !isSyncing && !outbox.notes.length",timeout=20000)
    page.click('.read-note:has-text("Database notes")')
    page.locator("#note-content", has_text="primary key").wait_for()
    assert page.evaluate("outbox.notes.length") == 0
    assert page.locator('.read-note:has-text("Database notes")').count() == 1
    page.click("#note-close")
    print("Offline lecture scan, blank selection, draft recovery and private practice passed")

def check_planner(page, context):
    page.wait_for_function("() => !isSyncing")
    # Run the same clock code on a non-Philippine device. Include year rollover,
    # the LMS weekday format, explicit offsets, invalid dates and untimed tasks.
    assert page.evaluate("""() => {
      const iso = s => campus.parse(s)?.toISOString();
      return iso("December 23, 2026 (Wednesday) at 11:59 pm")==="2026-12-23T15:59:00.000Z"
          && iso("2026-12-23")==="2026-12-23T15:59:59.000Z"
          && iso("2026-12-23T01:00:00+08:00")==="2026-12-22T17:00:00.000Z"
          && iso("2026-02-29")===undefined && iso("Next meeting")===undefined
          && campus.token(campus.key(campus.parse("2026-12-31T16:00:00Z")))==="2027-01-01";
    }""")
    page.evaluate("""() => {
      inboxMessages = [{id:'msg', title:'News', body:'Check in'}];
      renderAdminMessagesBar();
      cache.tasks = [{external_id:'planner-test', kind:'task', title:'SQL test', body:'Bring a printout',
          course_code:'IT 2206', due_at: campus.token(campus.key())+'T18:30:00+08:00'}];
      renderAll();
    }""")
    assert page.is_hidden("#admin-messages-bar")
    page.click("#open-menu")
    page.click("#inbox-toggle")
    assert "Check in" in page.inner_text("#admin-messages-bar")
    page.click("#open-menu")
    page.click("#inbox-toggle")
    page.click("#open-search")
    page.fill("#hub-search", "printout")
    page.click("#hub-results button")
    assert "SQL test" in page.inner_text("#subject-detail")
    page.click('[data-tab="schedule"]:visible')
    page.click("#show-deadlines")
    assert page.locator("#month-grid button").count() >= 28
    assert page.locator("#month-grid em").count() == 2  # one deadline and the legend
    assert not page.locator('#schedule-list [data-open-subject]').count()
    page.click('[data-view="timetable"]')
    assert "AV 402a" in page.inner_text("#schedule-list")
    assert page.is_hidden("#plan-export") and not page.locator("#schedule-list [data-task-link]").count()
    page.click("#show-deadlines")
    page.click('[data-view="week"]')
    assert not page.locator('#schedule-list [data-open-subject]').count()
    assert "SQL test" in page.inner_text("#schedule-list")
    page.click('[data-view="day"]')
    page.click("#plan-next")
    assert "SQL test" not in page.inner_text("#schedule-list")
    page.click("#plan-today")
    with page.expect_download() as export:
        page.click("#plan-export")
    data = export.value.path().read_text(encoding="utf8")
    assert "SQL test" in data and "BEGIN:VALARM" in data
    assert "T103000Z" in data and "LOCATION:" not in data and data.count("BEGIN:VEVENT") == 1
    assert max(len(line.encode()) for line in data.splitlines()) <= 75
    page.click('[data-view="month"]')
    page.click('[data-day][aria-current="date"]')
    page.click('#schedule-list [data-task-link]')
    assert page.is_visible('#subject-detail [data-post-id="planner-test"]')
    page.click('#back-to-subjects-btn')
    assert page.is_visible('#month-grid') and page.is_visible('#schedule-list [data-task-link]')
    page.click('[data-tab="quizzes"]:visible')
    page.click('#study-modes [data-mode="live"]')
    assert page.is_visible(".arena-hub")
    assert page.is_visible("#arcade-hud")
    page.click('#study-modes [data-mode="rank"]')
    assert page.is_visible(".leaderboard-card")
    assert page.is_visible("#arcade-hud")
    page.click('#study-modes [data-mode="solo"]')
    assert page.is_visible("#arcade-hud")
    page.evaluate("openSubject('IT 2206')")
    page.click('[data-study-course="IT 2206"]')
    page.click("#save-decks")
    page.locator("#deck-status",has_text="19/19 decks saved").wait_for(timeout=20000)
    page.click("#daily-run")
    assert page.evaluate("soloState.practice && activeQuiz.questions.length === 10")
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    page.click('[data-study-course="IT 2206"]')
    page.click("#mock-run")
    assert page.evaluate("soloState.practice && activeQuiz.questions.length === 30")
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    page.click('[data-tab="quizzes"]:visible')
    quiz = page.evaluate("cache.quizzes.find(q=>q.questions.length && q.questions[0].kind !== 'identification')")
    page.evaluate("id=>openFlashcards(id)",quiz["id"])
    page.click("#fc-close-btn")
    # A scored quiz cannot continue awarding XP if answer verification drops.
    page.evaluate("id=>startQuiz(id)", quiz["id"])
    context.set_offline(True)
    page.wait_for_function("() => !navigator.onLine")
    page.click("[data-solo-choice='0']")
    page.click("#practice-fallback button")
    assert page.evaluate("soloState.practice && soloState.index === 0")
    page.click("[data-solo-choice='0']")
    assert page.evaluate("soloState.answered && !outbox.attempts.length")
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    page.click('[data-tab="home"]:visible')
    assert not page.locator(".task-state,.tracker-row").count()
    page.locator('#tasks-list [data-task-card] h3').click(delay=650)
    assert page.evaluate("completedTaskIds.has('planner-test')")
    page.locator('#tasks-list [data-task-card] h3').click(delay=650)
    assert not page.evaluate("completedTaskIds.has('planner-test')")
    page.locator('#tasks-list .task-badge').press("Enter")
    assert page.evaluate("taskChanges.size") == 1
    page.reload()
    page.wait_for_function("() => typeof taskChanges !== 'undefined' && taskChanges.size === 1")
    page.evaluate("id=>startQuiz(id)", quiz["id"])
    assert "Private practice" in page.inner_text("#quiz-runner")
    page.click("#quiz-runner .arcade-opt:first-child")
    assert page.evaluate("soloState.answered && !outbox.attempts.length")
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    context.set_offline(False)
    page.wait_for_function("() => navigator.onLine && !isSyncing && !taskChanges.size")
    assert page.evaluate("completedTaskIds.has('planner-test')")
    # Start a second edit before the first POST can resolve. A late pull from
    # before the edit must also leave the final state in place.
    assert page.evaluate("""async () => {
      setTaskState('planner-test','submitted');
      const stale = tracker.revision;
      setTaskState('planner-test','prepared');
      await flushTasks();
      tracker.mergeTaskStates({'planner-test':'submitted'}, stale);
      const server = await (await fetch('/api/tasks/completed')).json();
      return taskLabel('planner-test')==='Prepared' &&
        server.task_states['planner-test']==='prepared' && !taskChanges.size;
    }""")
    page.wait_for_function("() => !taskChanges.size")
    page.reload()
    page.wait_for_function("() => typeof tracker !== 'undefined' && taskLabel('planner-test')==='Prepared'")
    assert page.evaluate("!completedTaskIds.has('planner-test')")
    assert page.evaluate("getSubjectCode('JAVA') === 'JAVA' && getSubjectCode('PE 4')==='PE 4' && getSubjectCode('GEM')==='GEM' ")
    print("Inbox, global search, calendar export, offline practice and reconnect passed")

def choose_note(page,key,value):
    page.click("#"+key+"-btn")
    page.click(f'#note-picker-options [data-value="{value}"]')
    page.wait_for_selector("#note-picker", state="hidden")
    assert page.input_value("#"+key)==value


def check_mobile_refresh(page, context):
    page.wait_for_function("() => !isSyncing && cache.quizzes.length > 0")
    page.set_viewport_size(dict(width=360,height=800))
    page.click('[data-tab="home"]:visible')
    assert page.locator("#course-row .course-art").count()==6
    icons=page.evaluate("""() => Array.from(document.querySelectorAll('#course-row button'),
        el=>[el.dataset.openSubject,el.querySelector('svg').innerHTML])""")
    assert len(set(art for _,art in icons))==6
    for code,art in icons:
        for selector in (f'#subjects-grid [data-open-subject="{code}"]',
                         f'#quizzes-list [data-open-quiz-course="{code}"]',
                         f'#schedule-list [data-open-subject="{code}"]'):
            if selector.startswith("#quizzes-list") and not page.evaluate(
                    "code=>getAvailableQuizzes().some(q=>q.course_code===code)",code):
                # A block can have a class with no matching quiz bank.
                assert page.locator(selector).count()==0
                continue
            icon=page.locator(selector+" .course-art").first
            assert icon.inner_html()==art and icon.get_attribute("stroke-width")=="1.75"
    page.click('[data-tab="modules"]:visible')
    for code,art in icons:
        choose_note(page,"module-course",code)
        assert page.locator("#note-symbol svg").inner_html()==art
    choose_note(page,"module-course","")
    page.click("#new-note")
    page.click("#writer-private")
    page.fill("#writer-body","A private draft for the editor test")
    page.keyboard.press("Escape")
    page.click("#keep-note")
    page.wait_for_selector("#writer",state="hidden")
    page.reload()
    page.click('[data-tab="modules"]:visible')
    page.click("#new-note:has-text('Resume note')")
    assert page.get_attribute("#writer-private","aria-pressed")=="true"
    assert page.input_value("#writer-body").startswith("A private draft")
    page.once("dialog",lambda d:d.accept())
    page.click("#writer-delete")
    page.wait_for_selector("#writer",state="hidden")
    page.click("#open-search")
    page.fill("#hub-search","IT 2207")
    hits=page.inner_text("#hub-results")
    assert all(word in hits for word in ("Subject","Class","Quiz"))
    page.click('#hub-results button:has-text("Class · IT 2207")')
    assert page.is_visible("#schedule-list")
    page.click('[data-tab="quizzes"]:visible')
    page.click("#study-open")
    page.select_option("#deck-course","IT 2206")
    page.click("#course-tools .close-control")
    # Miss one real cached card, then correct it in a private offline session after reload.
    page.wait_for_function("() => !isSyncing")
    card=page.evaluate("""() => {
        const source=cache.quizzes.find(q=>planner.savedCards(q)[0]?.options?.length>1);
        const first=planner.savedCards(source)[0];
        const count=outbox.attempts.length;
        planner.offlinePractice(source.id);
        return {id:source.id,key:first.id,code:getSubjectCode(source.course_code),
                wrong:(first.correct_index+1)%first.options.length,count};
    }""")
    page.click(f'[data-solo-choice="{card["wrong"]}"]')
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    context.set_offline(True)
    page.reload()
    page.click('[data-tab="quizzes"]:visible')
    page.click(f'[data-review="{card["code"]}"]')
    assert page.evaluate("soloState.practice")
    while True:
        current=page.evaluate("activeQuiz.questions[soloState.index]")
        page.click(f'[data-solo-choice="{current["correct_index"]}"]')
        if current.get("sourceQuiz")==card["id"] and current["id"]==card["key"]: break
        page.click("#solo-next-btn")
    assert page.evaluate("v=>!getMissedQuestions(v.id).some(q=>q.id===v.key) && outbox.attempts.length===v.count",card)
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    context.set_offline(False)
    page.wait_for_function("() => navigator.onLine && !isSyncing")
    assert page.evaluate("""() => {
       motion.preferences(0,1.4);
       for(const tab of ['schedule','subjects','modules','quizzes','home']) document.querySelector('#nav-'+tab).click();
       const valid=document.querySelectorAll('.tab-panel:not(.hidden)').length===1 &&
           document.querySelector('#tab-home').getAnimations().length===0 &&
           getComputedStyle(document.querySelector('#course-row')).gridTemplateColumns.split(' ').length===1;
       motion.preferences();
       return valid;
    }""")
    print("Shared course icons, search, mobile draft prompt, offline review and reduced motion passed")


def check_studio(page):
    page.wait_for_selector("#course-row button")
    assert page.locator("#course-row button").count() == 6
    assert page.evaluate('document.fonts.ready.then(()=>document.fonts.check("16px Geist"))')
    assert page.locator(".challenge button").count() == 1
    assert page.is_visible("#daily-start")
    # An interrupted tab change must never leave a highlight on the old destination.
    assert page.evaluate("""() => {
        const nav=document.querySelector('.bottom-nav');
        for (const id of ['schedule','home','quizzes','modules','subjects']) {
            nav.querySelector('#nav-'+id).click();
            const marked=[...nav.querySelectorAll('button')].filter(b=>getComputedStyle(b,'::before').content!=='none');
            if (marked.length!==1 || marked[0].id!=='nav-'+id ||
                !marked[0].matches('.active[aria-current=page]') || nav.querySelector('.ink')) return false;
        }
        return document.querySelector('#tab-subjects').getAnimations().length>0;
    }""")
    page.click('[data-tab="home"]:visible')
    page.emulate_media(reduced_motion="reduce")
    page.wait_for_function("""() => matchMedia('(prefers-reduced-motion: reduce)').matches &&
        ['.challenge','#tab-home','#course-row button'].every(selector =>
            getComputedStyle(document.querySelector(selector)).animationName === 'none')""")
    page.keyboard.press("/")
    assert page.is_visible("#close-search")
    page.fill("#hub-search", "IT 2207")
    page.click("#close-search")
    assert page.input_value("#hub-search") == "" and page.is_hidden("#hub-results")
    assert page.is_visible(".topbar .wordmark") and page.is_hidden("#close-search")
    page.click("#daily-start")
    page.wait_for_selector("#quiz-runner .arcade-prompt")
    page.click("#cancel-quiz-btn")
    page.click("#quiz-exit [data-dismiss]")
    assert page.is_visible("#quiz-runner .arcade-prompt")
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    page.click("[data-timetable]")
    assert page.is_visible('#schedule-list [data-open-subject]')
    page.click('#weekday-links [data-jump-day]:nth-child(3)')
    assert page.evaluate("""() => {
        const links=document.getElementById('weekday-links');
        const target=document.activeElement;
        return links.children[2].getAttribute('aria-pressed')==='true' && target.classList.contains('day-group') &&
            target.getBoundingClientRect().top>=links.getBoundingClientRect().bottom;
    }""")
    page.click('[data-tab="home"]:visible')
    page.click("[data-calendar]")
    assert page.is_visible('#month-grid')
    page.click('[data-tab="schedule"]:visible')
    assert page.is_visible('#schedule-list [data-open-subject]')
    assert page.get_attribute('[data-view="timetable"]', 'aria-pressed') == 'true'
    page.click('[data-tab="quizzes"]:visible')
    assert page.is_visible("#quizzes-list") and not page.locator(".study-report").count()
    assert not page.is_visible("#arcade-sound")
    page.click("#arcade-hud summary")
    assert page.is_visible("#hud-xp-text")
    page.click("#arcade-hud summary")
    page.click('#open-menu')
    page.click('[data-tab="profile"]:visible')
    sound=page.locator("#arcade-sound")
    initial=sound.get_attribute("aria-pressed")
    sound.click()
    assert sound.get_attribute("aria-pressed")!=initial
    assert page.inner_text("#sound-state")==("Off" if initial=="true" else "On")
    sound.click()
    page.click('[data-tab="subjects"]:visible')
    assert not page.locator("#subjects-grid .pill").count()
    page.locator("#subjects-grid .subject-card").first.click()
    page.locator("#subject-detail .quiz-actions .share-stage").first.click()
    page.wait_for_selector("#nearby-view canvas")
    page.click("#nearby-close")
    page.click('[data-tab="quizzes"]:visible')
    page.click("#filter-quizzes")
    page.click('[data-quiz-course-pill="IT 2207"]')
    assert page.inner_text("#filter-quizzes")=="IT 2207"
    page.click("#filter-quizzes")
    page.click('[data-quiz-course-pill=""]')
    assert page.is_visible("#quizzes-list [data-open-quiz-course]")
    live=page.input_value("#arena-quiz-select")
    page.click("#solo-quiz-picker-btn")
    page.focus("#arena-quiz-search")
    page.keyboard.press("ArrowDown")
    assert page.evaluate("document.activeElement.matches('[role=option]')")
    page.keyboard.press("Escape")
    assert page.evaluate("document.activeElement.id === 'solo-quiz-picker-btn'")
    page.click("#solo-quiz-picker-btn")
    page.click('[data-picker-course="IT 2207"]')
    page.fill("#arena-quiz-search","Java")
    opt=page.locator("[data-select-arena-quiz]").last
    selected=opt.get_attribute("data-select-arena-quiz")
    opt.click()
    assert page.input_value("#solo-quiz-select")==selected and page.input_value("#arena-quiz-select")==live
    page.click("#quick-start")
    page.wait_for_selector("#quiz-runner .arcade-prompt")
    page.click("#cancel-quiz-btn")
    page.click("#leave-quiz")
    page.click("#quick-cards")
    page.wait_for_selector("#fc-flip-area")
    page.focus("#fc-flip-area")
    page.keyboard.press("Enter")
    assert page.get_attribute("#fc-flip-area","aria-pressed") == "true"
    assert page.get_attribute("#fc-flip-area","aria-describedby") == "fc-answer"
    page.click("#fc-toggle-btn")
    assert page.get_attribute("#fc-flip-area","aria-pressed") == "false"
    assert page.get_attribute("#fc-flip-area","aria-describedby") == "fc-question"
    if page.is_enabled("#fc-next-btn"):
        page.click("#fc-next-btn")
        assert page.evaluate("""() => {
            const fill=document.querySelector('.flashcard-runner .battery-fill');
            return Math.abs(Number(fill.dataset.fill)-2/flashcardState.cards.length)<0.001;
        }""")
    page.click("#fc-close-btn")
    page.click('[data-mode="rank"]')
    assert page.is_visible(".leaderboard-card") and page.is_hidden(".quiz-browser-section")
    assert not page.locator(".scores-panel,#scores-list,#leaderboard-filter").count()
    page.click("#rank-quiz-picker-btn")
    assert page.evaluate("""() => {
      const style=selector=>{
        const s=getComputedStyle(document.querySelector(selector));
        return [s.fontFamily,s.fontSize,s.fontWeight,s.letterSpacing,s.lineHeight].join("|");
      };
      const rank=style("#arena-quiz-options .quiz-picker-opt-title");
      return rank.startsWith("Geist") && rank===style("#solo-quiz-picker-title") && rank===style("#rank-quiz-picker-title");
    }""")
    page.click('[data-picker-course="IT 2207"]')
    page.fill("#arena-quiz-search","Java")
    page.locator("[data-select-arena-quiz]").first.click()
    assert page.input_value("#rank-quiz-select")
    assert page.input_value("#solo-quiz-select")==selected and page.input_value("#arena-quiz-select")==live
    assert page.evaluate("document.activeElement.id")=="rank-quiz-picker-btn"
    page.click("#rank-quiz-picker-btn")
    page.click('[data-select-arena-quiz=""]')
    assert page.input_value("#rank-quiz-select")==""
    page.click('[data-mode="solo"]')
    page.click("#quiz-library-search")
    assert page.evaluate("document.activeElement.id") == "quiz-library-search"
    page.set_viewport_size(dict(width=1280,height=840))
    assert page.locator(".nav-list [data-tab]:visible").count()==5
    page.keyboard.press("Control+k")
    assert page.evaluate("document.activeElement.id")=="hub-search"
    page.fill("#hub-search","IT 2207")
    page.keyboard.press("ArrowDown")
    assert page.evaluate("document.activeElement.hasAttribute('data-hit')")
    page.keyboard.press("Escape")
    assert page.is_hidden("#hub-results")
    page.click('[data-tab="home"]:visible')
    page.click('#course-row [data-open-subject="IT 2207"]')
    assert "Home" in page.inner_text("#back-to-subjects-btn")
    page.click("#back-to-subjects-btn")
    assert page.is_visible("#welcome")
    page.click('[data-tab="home"]:visible')
    page.set_viewport_size(dict(width=390,height=844))
    page.emulate_media(reduced_motion="no-preference")
    print("Home, Practice, timetable, motion preferences, flashcards, search and desktop navigation passed")

def check_class_alerts(page, captures=None):
    # Freeze only the app clock, not browser requests or timeouts.
    page.wait_for_selector("#pause-classes:enabled", state="attached")
    page.click("#reminder-settings details:first-of-type summary")
    page.fill('#meet-fields input[name="IT 2207"]', "https://meet.google.com/abc-defg-hij")
    page.click("#meet-form button")
    page.wait_for_function("() => cache.class_reminders?.links['IT 2207']")
    page.fill("#resume-date", "2099-01-01")
    page.click("#pause-classes")
    page.wait_for_function("() => cache.class_reminders?.paused")
    assert page.is_hidden("#resume-date")
    page.click("#reminder-settings details:first-of-type summary")
    page.click("#test-reminder summary")
    assert page.input_value("#test-recipient") == ""
    page.select_option("#test-recipient", index=1)
    assert page.inner_text("#admin-test-push-btn") == "Send to account"
    page.once("dialog", lambda dialog: dialog.accept())
    page.click("#admin-test-push-btn")
    page.locator("#test-status", has_text="Android test queued").wait_for()
    page.select_option("#test-recipient", value="")
    page.click("#preview-class")
    assert "Test reminder" in page.inner_text("#class-alert")
    assert page.get_attribute("#class-alert a","href")=="https://meet.google.com/abc-defg-hij"
    page.click("#close-class-alert")
    page.select_option("#test-phase","early")
    page.click("#preview-class")
    assert "In 15 min" in page.inner_text("#class-alert")
    page.click("#close-class-alert")
    page.click("#admin-test-push-btn")
    page.locator("#test-status",has_text="Enable notifications").wait_for()
    assert page.evaluate("cache.class_reminders.paused")
    if captures:
        page.wait_for_selector("#toast", state="hidden")
        page.evaluate("document.querySelector('#reminder-settings').scrollIntoView({block:'center'})")
        page.wait_for_timeout(500)
        page.locator("#reminder-settings").screenshot(path=str(captures/"controls.png"))
    page.evaluate("""() => {
        window.trueTime = Date.now;
        window.notifyBefore = playNotifyAlert;
        playNotifyAlert=()=>{};
        localStorage.removeItem(CLASS_NOTIFIED_KEY);
        Date.now = () => Date.parse("2030-01-05T10:45:00+08:00");
        dismissClassAlert();
    }""")
    page.evaluate("checkClassAlerts()")
    assert page.is_hidden("#class-alert")
    page.click("#pause-classes")
    page.wait_for_function("() => cache.class_reminders?.paused === false")
    page.click('[data-tab="home"]:visible')
    page.evaluate("checkClassAlerts()")
    page.wait_for_selector("#class-alert")
    assert "In 15 min" in page.inner_text("#class-alert")
    assert "IT 2207" in page.inner_text("#class-alert")
    assert "IT 2208" in page.inner_text("#next-class-banner")
    if captures:
        page.locator("#class-alert").screenshot(path=str(captures/"upcoming.png"))
    page.click("#close-class-alert")
    page.evaluate("checkClassAlerts()")
    assert page.is_hidden("#class-alert")
    page.evaluate("Date.now = () => Date.parse('2030-01-05T11:00:00+08:00')")
    page.evaluate("checkClassAlerts()")
    assert "Starting now" in page.inner_text("#class-alert")
    assert page.get_attribute("#class-alert a","href")=="https://meet.google.com/abc-defg-hij"
    assert page.get_attribute("#next-class-banner a","href")=="https://meet.google.com/abc-defg-hij"
    if captures:
        page.locator("#class-alert").screenshot(path=str(captures/"live.png"))
        page.screenshot(path=str(captures/"phone.png"))
    # Intercept the first request in the new tab so no real meeting is contacted.
    def fake_meet(route):
        route.fulfill(content_type="text/html", body="<title>Mock Meet</title>")
    page.context.route("https://meet.google.com/**",fake_meet)
    with page.expect_popup() as popup:
        page.click("#class-alert a")
    meeting=popup.value
    meeting.wait_for_load_state()
    assert meeting.title()=="Mock Meet"
    meeting.close()
    # Exercise the Android handoff on a browser without an installed Meet handler.
    handoff=page.context.new_page()
    handoff.goto(page.evaluate("location.origin")+"/join/2207?android=1",wait_until="commit")
    handoff.wait_for_function("() => location.hash==='#manual'")
    intent=handoff.get_attribute("#open-meet","href")
    assert intent.startswith("intent://meet.google.com/abc-defg-hij#Intent;scheme=https;")
    assert "package=com.google.android.apps.tachyon;" in intent
    assert "%23manual" in intent and "play.google.com" not in intent
    assert handoff.inner_text("code")=="abc-defg-hij"
    assert handoff.evaluate("document.documentElement.scrollWidth<=innerWidth")
    if captures:
        handoff.screenshot(path=str(captures/"handoff.png"))
    handoff.close()
    page.context.unroute("https://meet.google.com/**",fake_meet)
    assert page.is_hidden("#class-alert")
    page.evaluate("""() => {
      Date.now=window.trueTime;
      playNotifyAlert=window.notifyBefore;
      renderNextClassBanner();
    }""")
    page.click('#open-menu')
    page.click('[data-tab="profile"]:visible')
    print("Admin pause, resume, back-to-back classes and Google Meet reminder passed")

def check(browser, url, app):
    errors = []
    context = browser.new_context(viewport=dict(width=390, height=844), timezone_id="America/Los_Angeles", reduced_motion="no-preference")
    page = context.new_page()
    page.set_default_timeout(6500)
    page.on("pageerror", lambda e: (errors.append(e), print(e.stack)))
    page.on("response", lambda res: errors.append((res.status, res.url)) if res.status >= 500 else None)
    page.route("https://**", lambda route: route.abort())
    # Start outside a class reminder window. check_class_alerts sets its own PHT times.
    page.clock.set_fixed_time("2026-12-23T01:12:00Z")
    page.goto(url)
    assert page.is_hidden(".bottom-nav")
    page.click('[data-auth-mode="reset"]')
    page.click('#auth-reset-form [data-auth-mode="login"]')
    assert page.is_visible("#auth-login-form")
    page.click("#auth-tab-register")
    for key, value in (("name", "Sample Student"), ("username", "sample"),
                       ("password", "test-password"), ("password-confirm", "test-password"),
                       ("invite", "test-invite")):
        page.fill("#reg-" + key, value)
    page.click("#auth-register-btn")
    page.wait_for_function("() => typeof cache !== 'undefined' && cache.owner_id===ownerId && !!ownerId")
    page.evaluate("navigator.serviceWorker.ready")
    assert not page.locator("#admin-panel").count()
    settled(page)
    connect_fixture(page,url)
    page.wait_for_function("() => !!document.querySelector('#today-strip li')")
    assert page.locator('meta[property="og:image"]').get_attribute("content").startswith(url)
    page.evaluate("""() => {
      const dates = [4, 1, 5, 3, 2].map(n => ({external_id: String(n), title: 'Day ' + n,
        due_at: new Date(Date.now() + n * 86400000).toISOString()}));
      cache.tasks = dates;
      completedTaskIds.add("1");
      renderToday();
    }""")
    titles = page.locator("#today-strip .deadline-copy strong").all_text_contents()
    assert [s[-1] for s in titles] == ["2", "3", "4"], titles
    assert page.evaluate("""() => computeDailyStreak([0,2,3].map(d =>
        ({ submitted_at: new Date(Date.now() - d*86400000).toISOString() }))).streak""") == 3
    print("Registered, synced, checked deadlines and streak forgiveness")
    check_studio(page)
    check_planner(page, context)
    check_mobile_refresh(page, context)
    for width in [320, 390, 1280]:
        page.set_viewport_size(dict(width=width, height=840))
        for tab in ["home", "schedule", "subjects", "modules", "quizzes", "profile"]:
            if tab=="profile": page.click("#open-menu")
            page.click(f'[data-tab="{tab}"]:visible')
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (tab, width)
        print("Layout checked", width)
    page.click('[data-tab="modules"]:visible')
    page.wait_for_selector('[data-cache-file][aria-pressed=true]')
    page.click("[data-cache-file]")
    page.wait_for_selector('[data-cache-file][aria-pressed=false]')
    page.evaluate("syncNow()")
    assert page.locator("[data-cache-file]").get_attribute("aria-pressed") == "false"
    page.click("#save-library")
    page.wait_for_selector('[data-cache-file][aria-pressed=true]')
    context.set_offline(True)
    page.reload()
    page.click('[data-tab="modules"]:visible')
    page.fill("#note-search","no match")
    assert page.locator(".read-note").count()==0
    page.fill("#note-search","example")
    page.click(".read-note")
    page.locator("#note-content",has_text="Example file").wait_for()
    page.keyboard.press("Escape")
    page.click("#clear-note-filters")
    assert page.locator("#tab-modules [download],#note-reader [download]").count()==0
    page.click("#new-note")
    assert page.get_attribute("#writer-public","aria-pressed")=="true"
    page.click("#writer-private")
    page.fill("#writer-title","My first note")
    page.fill("#writer-body","# SQL\\n**SELECT** from ==students==\\n- Example")
    page.click("#writer-preview")
    assert page.inner_text("#writer-page mark")=="students"
    page.click("#writer-save")
    assert page.inner_text("#note-content strong")=="SELECT"
    page.click("#note-save")
    page.fill("#writer-body","Updated private note")
    page.click("#writer-save")
    page.wait_for_selector("#note-reader[open]")
    page.reload()
    page.click('[data-tab="modules"]:visible')
    page.fill("#note-search","Updated private")
    page.click("#personal-notes .read-note")
    assert page.inner_text("#note-content").strip()=="Updated private note"
    page.click("#note-close")
    page.click("#clear-note-filters")
    page.evaluate("cache.modules[0].version++")
    page.evaluate("library.refresh()")
    assert page.evaluate("!library.saved.size")
    context.set_offline(False)
    page.wait_for_function("() => navigator.onLine && !isSyncing && library.saved.size>0")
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
    page.click('[aria-controls="write-question"]')
    page.fill("#q-prompt", "Unsaved prompt")
    page.click('[aria-controls="paste-questions"]')
    assert not page.locator("#choice-fields").is_visible()
    page.click('[aria-controls="write-question"]')
    assert page.input_value("#q-prompt") == "Unsaved prompt"
    page.fill("#q-prompt", "")
    assert page.locator("#choice-fields").is_visible()
    page.click('[aria-controls="paste-questions"]')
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
    page.click('[data-tab="modules"]:visible')
    file_button = '[data-cache-file="/modules/example.txt"]'
    page.wait_for_selector(file_button+'[aria-pressed=true]')
    page.click(file_button)
    page.wait_for_selector(file_button+'[aria-pressed=false]')
    first_store = page.evaluate("accountKey('sd2b-files-v2')")
    page.click('#open-menu')
    page.click('[data-tab="profile"]:visible')
    page.click("#logout-btn")
    page.wait_for_selector("#auth-login-form")
    assert app.test_cli_runner().invoke(args=["set-role", "sample", "admin"]).exit_code == 0
    page.fill("#login-username", "sample")
    page.fill("#login-password", "test-password")
    page.click("#auth-login-btn")
    page.wait_for_selector("#admin-panel", state="attached")
    page.click('#open-menu')
    page.click('[data-tab="profile"]:visible')
    assert page.is_hidden("#admin-panel")
    assert page.evaluate("!!deferredInstallPrompt === !document.getElementById('profile-install-btn').hidden")
    page.click("#show-management")
    assert page.is_hidden("#personal-settings")
    page.click("#show-settings")
    assert page.is_hidden("#admin-panel") and page.is_visible("#personal-settings")
    page.click("#show-management")
    page.wait_for_selector("#admin-members-list .admin-member-row")
    check_class_alerts(page)
    assert page.is_visible("#personal-settings")
    for theme in ["light", "dark"]:
        if theme == "dark":
            page.click("#profile-theme-btn")
            page.wait_for_function("() => document.documentElement.dataset.theme==='dark'")
        assert page.evaluate("document.documentElement.dataset.theme") == theme
        page.evaluate("Promise.allSettled(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished))")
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
    page.click('#open-menu')
    page.click('[data-tab="profile"]:visible')
    print("Live keyboard and polling passed")
    page.click("#logout-btn")
    page.wait_for_selector("#auth-login-form")
    assert not page.locator("#admin-panel").count()
    page.click("#auth-tab-register")
    for key, value in (("name", "Second student"), ("username", "second"),
                       ("password", "test-password"), ("password-confirm", "test-password"),
                       ("invite", "test-invite")):
        page.fill("#reg-" + key, value)
    page.click("#auth-register-btn")
    page.wait_for_function("""() => typeof cache!=='undefined' && !cache.quizzes.length &&
        getCachedUser()?.username==='second' && cache.owner_id===ownerId""")
    settled(page)
    connect_fixture(page,url)
    assert page.evaluate("""() => !personalProgress().length && !taskChanges.size &&
        taskLabel('planner-test')==='Pending' && !Object.keys(_loadJsonMap(FLASHCARD_CACHE_KEY)).length &&
        !Object.keys(_loadJsonMap(MISSED_QS_KEY)).length""")
    page.wait_for_function("() => !library.busy && library.saved.has('/modules/example.txt')")
    assert page.evaluate("""async first => {
      const second = accountKey("sd2b-files-v2");
      const hasCopy = async name => (await (await caches.open(name)).keys())
        .some(r => new URL(r.url).pathname === "/modules/example.txt");
      return first !== second && !(await hasCopy(first)) && await hasCopy(second);
    }""", first_store)
    print("Second account has independent downloads, study decks, progress and task states")
    assert not errors, errors
    print("Admin panel, theme and logout passed")
    context.close()

def check_study_recovery(browser, url):
    """Exercise interrupted answers and the push/pull boundary with an isolated account."""
    page = browser.new_page(viewport={"width":360,"height":800}, is_mobile=True, has_touch=True,
                            reduced_motion="reduce", service_workers="block")
    page.set_default_timeout(12000)
    errors = []
    page.on("pageerror", lambda error: errors.append(error))
    page.clock.set_fixed_time("2026-12-28T05:00:00Z")
    page.goto(url)
    page.fill("#login-username", "recovery")
    page.fill("#login-password", "test-password")
    page.click("#auth-login-btn")
    page.wait_for_selector("#daily-start:has-text('View subjects')")
    page.wait_for_function("() => !isSyncing")
    connect_fixture(page,url)
    page.tap("#nav-schedule")
    page.tap("#show-deadlines")
    page.tap("#plan-next")
    assert "January" in page.inner_text("#plan-date")
    page.tap('[data-view="timetable"]')
    assert page.locator('#weekday-links button').all_text_contents()==["Mon","Tue","Wed","Thu","Fri","Sat"]
    assert page.inner_text('#weekday-links [aria-current=date]')=='Mon'
    assert page.inner_text('#weekday-links [aria-pressed=true]')=='Mon'
    assert not page.locator('#weekday-links [data-date]').count()
    assert page.locator('#schedule-list .day-header').all_text_contents()==[
        "Monday · Today","Tuesday","Wednesday","Thursday","Friday","Saturday"]
    page.tap('#weekday-links button:has-text("Fri")')
    assert page.inner_text('#weekday-links [aria-pressed=true]')=='Fri'
    top = page.evaluate("scrollY")
    page.tap('.day-group:nth-child(5) [data-open-subject]')
    page.tap('#back-to-subjects-btn')
    assert page.evaluate("document.activeElement.hasAttribute('data-open-subject')")
    page.tap("#nav-quizzes")
    page.tap("#nav-schedule")
    assert abs(page.evaluate("scrollY") - top) < 2
    assert page.inner_text('#weekday-links [aria-pressed=true]')=='Fri'
    page.tap("#show-deadlines")
    assert "January" in page.inner_text("#plan-date")
    page.tap("#open-search")
    page.fill("#hub-search", "Wednesday")
    page.locator("#hub-results button", has_text="Class").first.tap()
    assert page.inner_text('#weekday-links [aria-pressed=true]')=='Wed'
    page.tap("#nav-modules")
    choose_note(page,"module-course","IT 2206")
    page.tap("#new-note")
    page.tap("#writer-private")
    page.fill("#writer-body","My local note")
    page.set_viewport_size({"width":360,"height":349})
    page.locator("#writer-message",has_text="Draft saved").wait_for()
    assert page.evaluate("document.querySelector('#writer-save').getBoundingClientRect().bottom<=innerHeight")
    page.tap("#writer-save")
    page.wait_for_selector("#note-reader[open]")
    page.set_viewport_size({"width":360,"height":800})
    page.tap("#note-close")
    assert page.input_value("#module-course")=="IT 2206"
    page.tap("#nav-quizzes")
    page.tap("#quick-cards")
    page.tap("#fc-close-btn")
    assert page.evaluate("document.activeElement.id")=="quick-cards"

    # Only the first retry is allowed to submit. Hold the response through a burst of taps.
    page.evaluate("""() => {
      window.send=window.fetch;
      window.checks=0;
      window.fetch=(url,...args)=>{
        if(!url.endsWith('/answer')) return send(url,...args);
        checks++;
        if(checks===1) return Promise.resolve(new Response('{}',{status:503}));
        return new Promise(resolve=>window.answerNow=()=>resolve(send(url,...args)));
      };
    }""")
    page.tap("#quick-start")
    page.evaluate("activeQuiz.questions=activeQuiz.questions.slice(0,1)")
    page.tap('[data-solo-choice="0"]')
    page.wait_for_selector('#practice-fallback button')
    page.evaluate("""() => {
        const retry=document.querySelector('#practice-fallback button');
        for(let i=0;i<10;i++) retry.click();
        for(let i=0;i<10;i++) answerSoloChoice(1);
    }""")
    assert page.evaluate("checks===2 && soloState.checking && !soloState.review.length")
    page.evaluate("answerNow()")
    page.wait_for_selector("#solo-next-btn")
    assert page.evaluate("soloState.review.length===1")
    # The server accepts the attempt, then the refresh fails. Retry must be idempotent.
    page.evaluate("""() => {
      window.fetch=(url,...args)=>url==='/api/sync' ?
        Promise.resolve(new Response('{}',{status:503})) : send(url,...args);
    }""")
    page.tap("#solo-next-btn")
    page.wait_for_selector("#attempt-retry")
    assert page.evaluate("syncFailed && outbox.attempts.length===1 && personalProgress()[0].runs===1")
    page.evaluate("window.fetch=send")
    page.tap("#attempt-retry")
    page.wait_for_function("() => !isSyncing && !outbox.attempts.length")
    assert page.inner_text("#attempt-status") == "Synced"
    assert page.evaluate("personalProgress()[0].runs===1")
    page.tap("#cancel-quiz-btn")
    page.tap("#quick-start")
    page.context.set_offline(True)
    page.wait_for_function("() => !navigator.onLine")
    page.tap('[data-solo-choice="0"]')
    page.tap("#practice-fallback button")
    page.evaluate("activeQuiz.questions=activeQuiz.questions.slice(0,1)")
    page.tap('[data-solo-choice="0"]')
    page.tap("#solo-next-btn")
    assert page.is_visible("#practice-again") and page.evaluate("!outbox.attempts.length")
    page.context.set_offline(False)
    page.wait_for_function("() => navigator.onLine && !isSyncing")
    assert page.evaluate("personalProgress()[0].runs===1 && !outbox.notes.length")
    page.tap("#cancel-quiz-btn")
    page.tap("#nav-modules")
    page.tap("#new-note")
    assert page.get_attribute("#writer-public","aria-pressed")=="true"
    choose_note(page,"writer-course","IT 2207")
    choose_note(page,"writer-term","Finals")
    page.fill("#writer-title","Class revision")
    page.fill("#writer-body","A shared study note")
    page.keyboard.press("Control+s")
    assert page.evaluate("document.querySelector('#writer').open && !outbox.notes.length")
    page.context.set_offline(True)
    page.wait_for_function("() => !navigator.onLine")
    page.tap("#writer-save")
    page.wait_for_selector("#writer",state="hidden")
    assert page.evaluate("outbox.notes.length===1 && outbox.notes[0].block_id===cache.ilearn_block.id")
    page.context.set_offline(False)
    page.wait_for_function("() => navigator.onLine && !isSyncing && !outbox.notes.length")
    assert page.evaluate("cache.modules.filter(m=>m.title==='Class revision' && m.course_code==='IT 2207' && m.term==='Finals').length===1")
    assert not errors, errors
    page.context.close()
    print("Year boundary, tab return, draft, answer retry, deduplication and private results passed")


def check_readers(browser, url, app):
    """Exercise the saved PDF worker and text previews after an offline reload."""
    from zipfile import ZipFile, ZIP_DEFLATED
    context = browser.new_context(viewport={"width":390,"height":844}, reduced_motion="reduce")
    page = context.new_page()
    page.set_default_timeout(12000)
    errors = []
    page.on("pageerror", lambda e: errors.append(e))
    page.set_content('<h1 style="break-after:page">Database keys</h1><h1>Second page</h1>')
    page.pdf(path=str(app.MODULES_DIR / "lecture1.pdf"))
    fixtures = [("Database keys", "lecture1.pdf"), ("Example diagram", "diagram.png")]
    (app.MODULES_DIR / "diagram.png").write_bytes(page.screenshot())
    for ext, entry in (("docx","word/document.xml"),("pptx","ppt/slides/slide1.xml")):
        with ZipFile(app.MODULES_DIR / ("lesson."+ext), "w", ZIP_DEFLATED) as archive:
            archive.writestr(entry, '<doc xmlns:x="urn:test"><x:p><x:t>Basic &amp; advanced</x:t></x:p></doc>')
        fixtures.append(("Lesson "+ext, "lesson."+ext))
    with app.get_db() as conn:
        for name, filename in fixtures:
            conn.execute("INSERT INTO modules (id,title,file_name,course_code,updated_at,term) "
                         "VALUES (?,?,?,'IT 2206','now','Midterm')",(filename,name,filename))
    # Start outside a class reminder window. check_class_alerts sets its own PHT times.
    page.clock.set_fixed_time("2026-12-23T01:12:00Z")
    page.goto(url)
    page.fill("#login-username", "sample")
    page.fill("#login-password", "test-password")
    page.click("#auth-login-btn")
    page.wait_for_function("() => typeof ownerId !== 'undefined' && !!ownerId")
    page.evaluate("navigator.serviceWorker.ready")
    page.wait_for_function("() => typeof library !== 'undefined' && library.saved.size >= 5")
    page.click("#open-search")
    page.fill("#hub-search","Database keys")
    page.click("#hub-results button")
    page.wait_for_selector("#note-content canvas")
    page.click("#note-close")
    context.set_offline(True)
    page.reload()
    page.click('[data-tab="modules"]:visible')
    choose_note(page,"module-course","IT 2206")
    choose_note(page,"module-term","Midterm")
    assert page.locator(".read-note").count() == 4
    page.click('.read-note:has-text("Database keys")')
    page.wait_for_selector("#note-content canvas")
    assert page.inner_text("#note-position") == "1 / 2"
    page.click("#note-zoom")
    assert page.evaluate("document.querySelector('#note-content canvas').clientWidth > innerWidth")
    assert page.inner_text("#zoom-reset") == "125%"
    page.click("#note-zoom")
    page.click("#note-zoom-out")
    assert page.inner_text("#zoom-reset") == "125%"
    page.click("#zoom-reset")
    assert page.inner_text("#zoom-reset") == "100%"
    page.click("#note-next")
    page.wait_for_selector('#note-content [aria-label="Page 2"]')
    page.click("#note-close")
    page.click('[data-tab="home"]:visible')
    page.click('#study-shortcut [data-continue]')
    page.wait_for_selector('#note-content [aria-label="Page 2"]')
    page.click("#note-close")
    page.click('[data-tab="modules"]:visible')
    for ext in ("docx","pptx"):
        page.click('.read-note:has-text("Lesson '+ext+'")')
        page.locator("#note-content",has_text="Basic & advanced").wait_for()
        page.click("#note-close")
    page.click('.read-note:has-text("Example diagram")')
    page.wait_for_function("() => document.querySelector('#note-content img')?.naturalWidth > 0")
    page.keyboard.press("Escape")
    page.click('[data-tab="subjects"]:visible')
    page.click('#subjects-grid [data-open-subject="IT 2206"]')
    page.click('[data-subj-tab="modules"]')
    page.click('#subject-detail .read-note:has-text("Lesson docx")')
    page.locator("#note-content",has_text="Basic & advanced").wait_for()
    page.click("#note-close")
    page.click('[data-tab="home"]:visible')
    page.click('#study-shortcut [data-continue]')
    page.locator("#note-content",has_text="Basic & advanced").wait_for()
    assert not errors, errors
    context.close()
    print("Notes search and filters, subject shortcuts and offline PDF, image, Word and slide previews passed")

if __name__ == "__main__":
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    with tempfile.TemporaryDirectory() as folder:
        os.environ.update(DATA_DIR=folder, SECRET_KEY="smoke")
        with patch("threading.Thread.start"):
            import app
        from sample_classes import invite
        with app.get_db() as db:
            invite(db,with_classes=False)
        app.app.config["SESSION_COOKIE_SECURE"] = False
        (app.MODULES_DIR / "example.txt").write_bytes(b"Example file")
        with app.get_db() as conn:
            conn.execute("INSERT INTO modules (id,title,file_name,updated_at,course_code) VALUES ('m','Example','example.txt','now','IT 2206')")
        server = make_server("127.0.0.1", 0, app.app, threaded=True)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch()
                check(browser, f"http://127.0.0.1:{server.server_port}/", app.app)
                check_readers(browser, f"http://127.0.0.1:{server.server_port}/", app)
                with app.app.test_client() as client:
                    assert client.post("/api/auth/register",json=dict(username="recovery", display_name="Sam Recovery",
                        password="test-password",invite_code="test-invite")).status_code==201
                check_study_recovery(browser, f"http://127.0.0.1:{server.server_port}/")
                browser.close()
        finally:
            server.shutdown()
            server.server_close()
