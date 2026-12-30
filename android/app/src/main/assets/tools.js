// Android owns the window and system actions. The website owns the screens,
// navigation animations, quiz runner, authentication and offline storage.
(() => {
  const el = id => document.getElementById(id);

  // The native host sends this port to the bundled document's exact origin.
  let port, reminders = false, blocked = false;
  window.androidTools.notifyTest = reminder => {
    if (reminders && reminder.owner === ownerId && ownerId === getCachedUser()?.id)
      port?.postMessage(JSON.stringify({type:"classTest",reminder}));
  };
  document.addEventListener("visibilitychange",()=>{
    if (!document.hidden && reminders) sendPresenceHeartbeat();
  });
  document.addEventListener("click",e=>{
    if (e.isTrusted && e.target.closest(".bottom-nav button,[data-solo-choice],#fc-toggle-btn,#writer-save,#daily-start,#quick-start")) {
      port?.postMessage(JSON.stringify({type:"tick"}));
    }
  });
  function publish() {
    if (!port) return;
    const owner = getCachedUser()?.id===ownerId ? ownerId : "";
    const schedule = owner && cache.owner_id===owner ? cache.schedule : [];
    const today = owner && cache.owner_id===owner ? {
      owner,block:cache.ilearn_block?.id || "",feed:hasIlearnFeed(),schedule,
      stamp:Date.parse(cache.block_changed_at || cache.synced_at) || 0,
      pending:Object.fromEntries([...taskChanges.keys()].map(id=>[id,completedTaskIds.has(id)])),
      posts:(cache.tasks || []).flatMap(t=>{
        const notice = t.kind==="announcement";
        const date = notice ? t.posted_at : t.due_at;
        if (!date || isHiddenCourse(t.course_code)) return [];
        return [{id:t.external_id,course:getSubjectCode(t.course_code),title:String(t.title||"").slice(0,180),
          notice,date:String(date).slice(0,120),done:completedTaskIds.has(t.external_id)}];
      })
    } : null;
    port.postMessage(JSON.stringify({type:"state",owner,today,
      dark:document.documentElement.dataset.theme==="dark",schedule,
      migrated:window.androidTools.migrated}));
  }
  const pin = document.createElement("button");
  pin.textContent = "Add Today widget";
  pin.disabled = true;
  pin.onclick = () => {
    el("menu-sheet").close();
    publish();
    port.postMessage(JSON.stringify({type:"pinToday"}));
  };
  el("theme-toggle-btn").after(pin);
  async function openToday({tab,post}) {
    if (!ownerId || ownerId!==getCachedUser()?.id) return;
    if (document.querySelector("dialog[open]") || !el("quiz-runner").classList.contains("hidden") ||
        currentTab==="quiz-create" || arenaRoom) {
      toast("Finish what you’re doing, then tap the widget again.");
      return;
    }
    if (tab===0) {
      showTab("schedule","timetable");
      document.querySelector('[data-jump-day="'+campus.weekday(campus.key())+'"]')?.click();
      return;
    }
    const find = () => (cache.tasks || []).find(t=>t.external_id===post && !isHiddenCourse(t.course_code));
    if (post && !find() && !isSyncing) await syncNow();
    if (ownerId!==getCachedUser()?.id) return;
    if (post && find()) return planner.revealTask(post);
    showTab("home");
    if (!hasIlearnFeed()) return;
    document.querySelector(tab===1 ? '[data-filter="task"]' : '[data-filter="announcement"]').click();
    el("updates-heading").scrollIntoView({block:"start"});
  }
  const button = el("enable-push-btn");
  const settings=document.createElement("button");
  settings.className="secondary full-btn";
  settings.textContent="Android notification settings";
  settings.onclick=()=>port?.postMessage(JSON.stringify({type:"notificationSettings"}));
  button.after(settings);
  const menuToggle=document.createElement("button");
  menuToggle.onclick=()=>button.click();
  const menuSettings=settings.cloneNode(true);
  menuSettings.onclick=settings.onclick;
  el("menu-sheet").append(menuToggle,menuSettings);
  const update = document.createElement("button");
  update.className = "secondary full-btn";
  update.textContent = "Check for updates";
  update.disabled = true;
  update.onclick = () => port?.postMessage(JSON.stringify({type:"updates"}));
  el("arcade-sound").after(update);
  const menuUpdate=update.cloneNode(true);
  menuUpdate.disabled=false;
  menuUpdate.onclick=()=>{el("menu-sheet").close();update.click();};
  el("menu-sheet").append(menuUpdate);
  updatePushStatus = () => {
    el("push-status").textContent = blocked ? "Allow notifications in Android and turn on the Class reminders category." :
      reminders ? "Class reminders and admin alerts are on. Background checks can be delayed." :
      "Get admin messages, Meet alerts and class reminders.";
    button.textContent = reminders ? "Disable class reminders" : "Enable class reminders";
    button.setAttribute("aria-pressed",String(reminders));
    menuToggle.textContent=blocked?"Allow notifications":button.textContent;
    menuToggle.setAttribute("aria-pressed", String(reminders));
    menuToggle.disabled=menuSettings.disabled=settings.disabled=button.disabled=!port;
  };
  button.removeEventListener("click",enablePush);
  button.onclick = () => port?.postMessage(JSON.stringify({type:"toggle"}));
  updatePushStatus();
  addEventListener("message",event => {
    // Android's postWebMessage has no source window or sender origin.
    // MainActivity pins the recipient to the local top-level page.
    if (port || event.data!=="2byte" || event.source!==null || event.origin!=="" || !event.ports[0]) return;
    port = event.ports[0];
    pin.disabled = false;
    update.disabled = false;
    port.onmessage = reply => {
      if (reply.data.startsWith("{")) return openToday(JSON.parse(reply.data));
      const wasEnabled=reminders;
      blocked = reply.data==="blocked";
      reminders = reply.data==="enabled";
      window.androidTools.reminders=reminders;
      if (reminders && !wasEnabled) sendPresenceHeartbeat();
      updatePushStatus();
    };
    publish();
  });
  new MutationObserver(publish).observe(document.documentElement,{attributeFilter:["data-theme"]});
  // Include offline completions and membership changes before the next online sync.
  const drawTasks = renderTasks;
  let lastRevision = tracker.revision, lastBlock = cache.ilearn_block?.id;
  renderTasks = () => {
    drawTasks();
    if (tracker.revision!==lastRevision || cache.ilearn_block?.id!==lastBlock) {
      lastRevision = tracker.revision;
      lastBlock = cache.ilearn_block?.id;
      publish();
    }
  };
  const setUser = setCachedUser;
  setCachedUser = user => {
    setUser(user);
    if (!user) publish();
  };
  const sync = syncNow;
  syncNow = async (...args) => {
    await sync(...args);
    publish();
  };

  // Keep Android's automatic offline copies without delaying the site's quiz animation.
  const start = startQuiz;
  startQuiz = id => {
    const quiz = cache.quizzes.find(q=>q.id===id);
    if (studio.privateRun(id)) return planner.offlinePractice(id);
    start(id);
    if (!quiz || activeQuiz?.id!==id || planner.hasDeck(id)) return;
    fetch("/api/quizzes/"+encodeURIComponent(id)+"/flashcards")
      .then(r=>r.ok ? r.json() : null)
      .then(data=>{
        if (data?.quiz_id===id && Array.isArray(data.cards)) planner.keepDeck(quiz,data.cards);
      }).catch(()=>{}); // A missing copy must never interrupt an online run.
  };

  let previousTab = "home", previousScroll = 0;
  const show = showTab;
  showTab = (tab,view) => {
    if (tab==="profile" && currentTab!=="profile") {
      previousTab = currentTab;
      previousScroll = scrollY;
    }
    show(tab,view);
  };
  window.androidBack = () => {
    cardRequest++;
    const dialog = Array.from(document.querySelectorAll("dialog[open]")).at(-1);
    if (dialog) {
      if (dialog.id==="writer") el("writer-close").click();
      else if (dialog.id==="nearby-dialog") el("nearby-close").click();
      else dialog.close();
    } else if (!el("name-gate").classList.contains("hidden")) {
      if (!el("auth-login-form").classList.contains("hidden")) return false;
      setAuthMode("login");
    } else if (!el("arena-quiz-modal").classList.contains("hidden")) closeArenaQuizPicker();
    else if (!el("quiz-runner").classList.contains("hidden")) {
      el(flashcardState?"fc-close-btn":"cancel-quiz-btn")?.click();
    } else if (!el("hub-results").hidden || document.activeElement===el("hub-search")) {
      el("close-search").click();
      el("hub-search").blur();
    } else if (el("inbox-toggle").getAttribute("aria-expanded")==="true") el("inbox-toggle").click();
    else if (currentTab==="quiz-create") el("back-from-create-btn").click();
    else if (currentTab==="profile") {
      showTab(previousTab,"restore");
      scrollTo({top:previousScroll,behavior:"instant"});
      el("open-menu").focus({preventScroll:true});
    } else if (currentTab==="subjects" && selectedSubjectCode) el("back-to-subjects-btn").click();
    else if (currentTab==="quizzes" && !arenaRoom && !document.querySelector(".quiz-browser-section").hidden && quizFolderCourse) {
      if (quizFolderModule) quizFolderModule = null;
      else quizFolderCourse = null;
      renderQuizzes();
      motion.enter(el("quizzes-list"),-10,0);
    } else if (currentTab!=="home") showTab("home");
    else return false;
    return true;
  };
})();
