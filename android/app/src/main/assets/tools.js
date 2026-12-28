// Android owns the window and system actions. The website owns the screens,
// navigation animations, quiz runner, authentication and offline storage.
(() => {
  const el = id => document.getElementById(id);

  // The native host sends this port to the bundled document's exact origin.
  let port, reminders = false;
  document.addEventListener("click",e=>{
    if (e.isTrusted && e.target.closest(".bottom-nav button,[data-solo-choice],#fc-toggle-btn,#writer-save,#daily-start,#quick-start")) {
      port?.postMessage(JSON.stringify({type:"tick"}));
    }
  });
  function publish() {
    if (!port) return;
    port.postMessage(JSON.stringify({type:"state",owner:ownerId,
      dark:document.documentElement.dataset.theme==="dark",schedule:cache.schedule,
      migrated:window.androidTools.migrated}));
  }
  const button = el("enable-push-btn");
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
    el("push-status").textContent = "Class reminders on Android · Online at class time, on campus 15 minutes before.";
    button.textContent = reminders ? "Disable class reminders" : "Enable class reminders";
    button.setAttribute("aria-pressed",String(reminders));
    button.disabled = !port;
  };
  button.removeEventListener("click",enablePush);
  button.onclick = () => port?.postMessage(JSON.stringify({type:"toggle"}));
  updatePushStatus();
  addEventListener("message",event => {
    // Android's postWebMessage has no source window or sender origin.
    // MainActivity pins the recipient to the local top-level page.
    if (port || event.data!=="2byte" || event.source!==null || event.origin!=="" || !event.ports[0]) return;
    port = event.ports[0];
    update.disabled = false;
    port.onmessage = reply => {
      reminders = reply.data==="enabled";
      updatePushStatus();
    };
    publish();
  });
  new MutationObserver(publish).observe(document.documentElement,{attributeFilter:["data-theme"]});
  const sync = syncNow;
  syncNow = async (...args) => {
    await sync(...args);
    publish();
  };

  // Keep Android's automatic offline copies without delaying the site's quiz animation.
  const start = startQuiz;
  startQuiz = id => {
    const quiz = cache.quizzes.find(q=>q.id===id);
    if (!navigator.onLine || (syncFailed && quiz && planner.hasDeck(id))) return planner.offlinePractice(id);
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
    show(tab,tab==="schedule" && !view ? "restore" : view);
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
