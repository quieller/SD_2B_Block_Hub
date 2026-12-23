/* Student planner. All course data comes from the existing signed-in cache. */
const planner = (() => {
  const el = id => document.getElementById(id);
  const esc = value => escapeHtml(value);
  let mode = "solo";
  let results = [], inboxOpen = false;
  let deckIds = new Set();
  let bestScores = new Map();
  const hasDeck = id => deckIds.has(id);
  const best = id => bestScores.get(id) ?? -1;
  const filePath = library.path;

  function select(b,active) {
    b.classList.toggle("active",active);
    b.setAttribute("aria-pressed",String(active));
  }
  function switchMode(value) {
    mode=value;
    el("study-modes").querySelectorAll("button").forEach(b=>select(b,b.dataset.mode===mode));
    for (const [selector,group] of [[".arena-hub","live"],[".quiz-browser-section","solo"],[".leaderboard-card","rank"],[".scores-panel","rank"]]) {
      el("tab-quizzes").querySelector(selector).hidden=mode!==group;
    }
    if (mode==="live") refreshArenaActivity();
  }
  function messages(visible) {
    const seen=readJson(accountKey("hub_seen"),[]);
    const unread=visible.filter(m=>!seen.includes(m.id)).length;
    el("inbox-count").textContent=!inboxOpen&&unread ? (unread>99?"99+":unread) : "";
    el("inbox-toggle").setAttribute("aria-label", !inboxOpen&&unread ? "Inbox, "+unread+" unread" : "Inbox");
    el("inbox-toggle").setAttribute("aria-expanded",String(inboxOpen));
    if (!inboxOpen) return false;
    try {localStorage.setItem(accountKey("hub_seen"),JSON.stringify(visible.map(m=>m.id)));} catch {}
    if (!visible.length) {
      el("admin-messages-bar").classList.remove("hidden");
      el("admin-messages-bar").innerHTML='<div class="empty-state">No messages.</div>';
      return null;
    }
    return true;
  }
  function navigate(tab) {
    inboxOpen=false;
    renderAdminMessagesBar();
    toggleSearch(false);
    if (tab==="schedule") agenda.render();
    if (tab==="quizzes") switchMode(arenaRoom?"live":mode);
    if (tab==="modules") storage();
    if (tab!=="home") {
      el("filter-toggle").setAttribute("aria-expanded","false");
      el("more-filters").classList.remove("expanded");
    }
  }
  function revealTask(id) {
    const post=(cache.tasks||[]).find(t=>t.external_id===id);
    if (!post) return;
    openSubject(getSubjectCode(post.course_code),"updates");
    const card=Array.from(el("subject-detail").querySelectorAll("[data-post-id]"))
      .find(c=>c.dataset.postId===id);
    if (!card) return;
    if (card.matches("details")) card.open=true;
    card.querySelector(".read-more-btn")?.click();
    card.setAttribute("tabindex","-1");
    card.focus({preventScroll:true});
    card.scrollIntoView({block:"center"});
  }
  function search() {
    const query=el("hub-search").value.trim().toLowerCase();
    const box=el("hub-results");
    box.hidden=!query;
    results=[];
    if (!query) return;
    function add(label,title,more,open) {
      if ([label,title,more].join(" ").toLowerCase().includes(query)) results.push({label,title,open});
    }
    for (const s of buildSubjectsData()) add(s.code,s.name || "Subject",s.professor,()=>openSubject(s.code));
    for (const t of cache.tasks || []) {
      if (isHiddenCourse(t.course_code)) continue;
      add(getSubjectCode(t.course_code)+" · "+(t.kind||"Task"),t.title,t.body,()=>revealTask(t.external_id));
    }
    for (const m of cache.modules || []) if (!isHiddenCourse(m.course_code)) {
      add(getSubjectCode(m.course_code)+" · File",m.title,[m.file_name,m.term,m.course_code].join(" "),()=>{
        el("module-term").value=""; el("module-course").value="";
        renderModules();
        showTab("modules");
        Array.from(el("modules-list").querySelectorAll("[data-cache-file]")).find(b=>b.dataset.cacheFile===filePath(m))?.closest("article")?.scrollIntoView({block:"center"});
      });
    }
    for (const q of getAvailableQuizzes()) add(getSubjectCode(q.course_code)+" · Quiz",q.title,"",()=>{
      switchMode("solo");
      showTab("quizzes");
      quizCourseFilter=getQuizFolderCode(q.course_code); quizFolderCourse=quizFolderModule=null;
      el("quiz-library-search").value=q.title;
      el("quiz-library-search").dispatchEvent(new Event("input"));
      const card=Array.from(el("quizzes-list").querySelectorAll("[data-quiz-id]")).find(b=>b.dataset.quizId===q.id);
      card?.focus({preventScroll:true});
      (card||el("quiz-library-search")).scrollIntoView({block:"center"});
    });
    box.innerHTML=results.map((r,i)=>'<button data-hit="'+i+'"><small>'+esc(r.label)+'</small>'+esc(r.title)+'</button>').join("")||
      '<p>No matches in saved content.</p>';
  }
  function subject(s) {
    const times=s.schedule.map(c=>esc([c.day_of_week,c.start_time+"–"+c.end_time,c.room==="OL"?"Online":c.room].join(" · ")));
    const links=new Map();
    for (const t of s.tasks) for (const match of String(t.body||"").matchAll(/https:\/\/(?:meet\.google\.com|m\.me|chat\.google\.com|zoom\.us)\/[^\s<>"']+/gi)) {
      links.set(match[0],t.title);
    }
    const ready=s.quizzes.filter(q=>hasDeck(q.id)).length;
    const tools=s.quizzes.length?'<button type="button" class="secondary course-practice" data-study-course="'+
      esc(s.code)+'">Study offline · '+ready+'/'+s.quizzes.length+' decks saved</button>':"";
    return '<div class="hub-subject">'+times.join("<br>")+'</div>'+tools+[...links].map(([url,name])=>
      '<a class="hub-link" target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">'+esc(name)+' ↗</a>').join("");
  }
  function storage() {
    const files=(cache.modules||[]).filter(m=>!isHiddenCourse(m.course_code)), saved=files.filter(m=>cachedModuleUrls.has(filePath(m)));
    const bytes=saved.reduce((sum,m)=>sum+(Number(m.size_bytes)||0),0);
    el("storage-info").textContent=files.length ? saved.length+" of "+files.length+" saved offline"+(bytes?" · "+formatBytes(bytes):"") : "Offline library";
    el("storage-meter").max=files.length||1;
    el("storage-meter").value=saved.length;
    el("save-library").disabled=!navigator.onLine||library.busy||files.length===saved.length||!("caches" in window);
    for (const button of el("modules-list").querySelectorAll("[data-cache-file]")) {
      button.disabled=library.busy || (!navigator.onLine && !cachedModuleUrls.has(button.dataset.cacheFile));
    }
    el("save-decks").disabled=!navigator.onLine||packing||!el("deck-course").value;
    el("deck-course").disabled=packing||!el("deck-course").value;
    const counts=[[taskChanges.size,"task","tasks"],[outbox.notes.length,"note","notes"],
      [outbox.attempts.length,"attempt","attempts"],[outbox.quizzes.length,"quiz","quizzes"]];
    const waiting=counts.filter(([n])=>n).map(([n,one,many])=>n+" "+(n===1?one:many));
    el("queue-info").textContent=waiting.length?"Waiting to sync · "+waiting.join(" · "):"No pending changes";
  }
  function savedCards(q, map = _loadJsonMap(FLASHCARD_CACHE_KEY)) {
    const deck=map[q.id];
    if (!deck || deck.revision!==q.updated_at || !Array.isArray(deck.cards)) return [];
    const ids=new Set(q.questions.map(item=>item.id));
    return ids.size===deck.cards.length && deck.cards.every(c=>ids.has(c.id))?deck.cards:[];
  }

  function keepDeck(q,cards) {
    if (!ownerId || ownerId!==getCachedUser()?.id) return false;
    const map=_loadJsonMap(FLASHCARD_CACHE_KEY);
    map[q.id]={revision:q.updated_at,cards};
    if (!savedCards(q,map).length) return false;
    try {
      localStorage.setItem(FLASHCARD_CACHE_KEY,JSON.stringify(map));
      deckIds.add(q.id);
      return true;
    } catch {
      toast("Cards opened, but could not save a copy. Check free space.",true);
      return false;
    }
  }

  let packing=false;
  async function saveDecks() {
    if (packing || !navigator.onLine) return;
    const course=el("deck-course").value;
    const items=buildSubjectsData().find(s=>s.code===course)?.quizzes || [];
    if (!items.length) return toast("No decks available yet.");
    packing=true;
    storage();
    const status=el("deck-status");
    let count=0;
    try {
      for (const q of items) {
        if (!navigator.onLine || getCachedUser()?.id!==ownerId) break;
        status.textContent="Saving "+course+" · "+count+"/"+items.length;
        if (savedCards(q).length) {count++;continue;}
        const res=await fetch("/api/quizzes/"+encodeURIComponent(q.id)+"/flashcards");
        if (res.status===401 || res.status===403) break;
        if (!res.ok) continue;
        const data=await res.json();
        if (data.quiz_id===q.id && keepDeck(q,data.cards)) count++;
      }
    } catch { toast("Check your connection and device storage.",true); }
    finally {
      packing=false;
      status.textContent=course+" · "+count+"/"+items.length+" decks saved"+(count<items.length?". Reconnect or free space, then retry.":".");
      renderQuizzes();
      renderSubjects();
      storage();
    }
  }
  const revisionKey=()=>accountKey("hub_review_intervals");
  function recordReview(review) {
    const schedule=_loadJsonMap(revisionKey());
    for (const {q,isCorrect} of review) {
      if (!q.reviewKey) continue;
      const previous=schedule[q.reviewKey]?.days||0;
      const days=isCorrect?Math.min(30,previous?previous*2:1):0;
      schedule[q.reviewKey]={days,next:Date.now()+days*campus.DAY};
    }
    try {
      localStorage.setItem(revisionKey(),JSON.stringify(schedule));
    } catch { toast("Review finished but the device could not save the next review dates.",true); }
    if (activeQuiz?.mistakesFor) {
      saveMissedQuestions(activeQuiz.mistakesFor,review.filter(r=>!r.isCorrect).map(r=>r.q));
    }
    study();
  }
  function practiceQuestion(q,c) {
    const kind=q.questions.find(item=>item.id===c.id)?.kind||c.kind;
    return {...c,kind,answer:c.correct_answer??c.options[c.correct_index],reviewKey:q.id+"/"+c.id};
  }
  function updatePractice() {
    const course=el("deck-course").value;
    const map=_loadJsonMap(FLASHCARD_CACHE_KEY);
    const schedule=_loadJsonMap(revisionKey());
    const questions=getAvailableQuizzes().filter(q=>getSubjectCode(q.course_code)===course)
      .flatMap(q=>savedCards(q,map).map(c=>q.id+"/"+c.id));
    const due=questions.filter(id=>!schedule[id]||schedule[id].next<=Date.now()).length;
    el("practice-ready").textContent=questions.length ?
      questions.length+" questions saved · "+due+" new or due" :
      (navigator.onLine?"Save this subject to study without a connection.":"Reconnect to save this subject.");
    el("daily-run").disabled=!due;
    el("mock-run").disabled=!questions.length;
  }

  // A scored quiz must never silently use the local answer key. If the
  // connection drops, offer a separate, private continuation of the run.
  function offerPractice() {
    const cards=savedCards(activeQuiz);
    const runner=el("quiz-runner");
    if (el("practice-fallback")) return;
    const panel=document.createElement("div");
    panel.id="practice-fallback";
    panel.setAttribute("role","status");
    panel.textContent="Can’t check answers online. Reconnect and retry your answer.";
    runner.querySelector(".runner-card").prepend(panel);
    const lookup=new Map(cards.map(c=>[c.id,c]));
    if (!activeQuiz.questions.every(q=>lookup.has(q.id))) return;
    const button=document.createElement("button");
    button.type="button";
    button.className="secondary full-btn";
    button.textContent="Continue privately · no XP";
    button.onclick=()=>{
      if (!soloState || soloState.checking) return;
      activeQuiz={...activeQuiz,questions:activeQuiz.questions.map(q=>practiceQuestion(activeQuiz,lookup.get(q.id)))};
      soloState.practice=true;
      renderSoloQuestion();
    };
    panel.append(button);
    button.focus();
  }
  function mixedRun(mock) {
    const cards=_loadJsonMap(FLASHCARD_CACHE_KEY);
    const schedule=_loadJsonMap(revisionKey());
    const subject=buildSubjectsData().find(s=>s.code===el("deck-course").value);
    let pool=(subject?.quizzes||[]).flatMap(q=>savedCards(q,cards).map(c=>practiceQuestion(q,c)));
    for(let i=pool.length-1;i>0;i--) {
      const j=Math.floor(Math.random()*(i+1));
      [pool[i],pool[j]]=[pool[j],pool[i]];
    }
    if (!mock) {
      const now=Date.now();
      const next=q=>schedule[q.reviewKey]?.next??now;
      pool=pool.filter(q=>!schedule[q.reviewKey]||next(q)<=now).sort((a,b)=>next(a)-next(b));
    }
    if (!pool.length) return toast("No cards due. Save a deck or try a mock exam.");
    activeQuiz={title:subject.code+(mock?" · Mock exam":" · Daily review"),questions:pool.slice(0,mock?30:10)};
    beginSoloRun(true);
  }
  function study() {
    const quizzes=getAvailableQuizzes();
    const mine=personalProgress();
    bestScores=new Map(mine.map(a=>[a.quiz_id,a.best]));
    const missed=_loadJsonMap(MISSED_QS_KEY);
    const cards=_loadJsonMap(FLASHCARD_CACHE_KEY);
    deckIds=new Set(quizzes.filter(q=>savedCards(q,cards).length).map(q=>q.id));
    const available=quizzes.filter(q=>navigator.onLine||hasDeck(q.id));
    const last=mine.map(a=>available.find(q=>q.id===a.quiz_id)).find(Boolean);
    const subjects=buildSubjectsData();
    const picker=el("deck-course"), selected=picker.value;
    picker.innerHTML=subjects.filter(s=>s.quizzes.length).map(s=>'<option>'+esc(s.code)+'</option>').join("");
    if ([...picker.options].some(o=>o.value===selected)) picker.value=selected;
    const review=quizzes.filter(q=>missed[q.id]?.length);
    const resume=review[0]||last;
    updatePractice();
    storage();
    el("study-shortcut").innerHTML=(resume?'<button class="secondary" data-resume="'+esc(resume.id)+'">'+
      (review.length?"Review mistakes":"Continue studying")+' · '+esc(resume.title)+'</button>':'<button class="secondary" data-practice>Practice quizzes</button>')+
      '<button class="secondary" data-library>Offline library</button>';
    el("study-report").innerHTML=subjects.map(s=>{
      const ids=new Set(s.quizzes.map(q=>q.id));
      const runs=mine.filter(a=>ids.has(a.quiz_id));
      const total=runs.reduce((n,a)=>n+Number(a.total),0);
      const score=runs.reduce((n,a)=>n+Number(a.score),0);
      const saved=s.quizzes.filter(q=>hasDeck(q.id)).length;
      const count=runs.reduce((n,r)=>n+r.runs,0);
      return '<div class="hub-report"><strong>'+esc(s.code)+'</strong><span>'+(total?Math.round(100*score/total)+"% · "+count+(count===1?" run":" runs"):"No runs")+
        '</span><small>'+saved+'/'+s.quizzes.length+' decks saved</small></div>';
    }).join("")+review.map(q=>'<button class="secondary" data-resume="'+esc(q.id)+'">Review '+missed[q.id].length+' missed · '+esc(q.title)+'</button>').join("")+
      '<p class="meta">Open Cards online to save a deck. Offline runs are private and earn no XP.</p>';
  }
  function offlinePractice(id, mistakes=false) {
    const q=getAvailableQuizzes().find(q=>q.id===id);
    const cards=mistakes?getMissedQuestions(id):q && savedCards(q);
    if (!q||!Array.isArray(cards)||!cards.length) return toast("Open Cards online first to save this quiz for offline practice.",true);
    activeQuiz={title:q.title,questions:cards.map(c=>practiceQuestion(q,c)),mistakesFor:mistakes?id:null};
    beginSoloRun(true);
  }
  function toggleSearch(open) {
    el("search-toggle").setAttribute("aria-expanded", String(open));
    el("global-search").classList.toggle("expanded",open);
    if (open) {
      inboxOpen=false;
      renderAdminMessagesBar();
      window.scrollTo({top:0,behavior:"instant"});
      el("hub-search").focus({preventScroll:true});
    } else {
      el("hub-search").value="";
      el("hub-results").hidden=true;
    }
  }

  // Move the live controls rather than duplicating their state across layouts.
  function arrangeTools() {
    const compact = compactScreen.matches;
    el("today-panel").open=!compact;
    el("edit-name").open=!compact;
    document.querySelector(".hub-storage").open=!compact;
    if (compact) {
      document.querySelector(".study-report summary").after(el("arcade-hud"));
      document.querySelector(".study-report").before(el("study-shortcut"));
    } else {
      el("study-modes").after(el("arcade-hud"));
      el("today-panel").after(el("study-shortcut"));
    }
    toggleSearch(false);
  }
  function init() {
    arrangeTools();
    compactScreen.addEventListener("change",()=>{
      arrangeTools();
      renderTasks();
      renderSubjects();
      renderModules();
    });
    el("search-toggle").onclick=()=>toggleSearch(!el("global-search").classList.contains("expanded"));
    el("close-search").onclick=()=>{toggleSearch(false); el("search-toggle").focus();};
    el("hub-search").oninput=search;
    el("global-search").onkeydown=e=>{
      if (e.key==="Escape") {
        e.preventDefault();
        toggleSearch(false);
        if (compactScreen.matches) el("search-toggle").focus();
      }
    };
    el("hub-results").onkeydown=e=>{
      if (e.key==="Escape") {
        toggleSearch(false);
        el(compactScreen.matches?"search-toggle":"hub-search").focus();
      }
    };
    el("hub-results").onclick=e=>{
      const hit=e.target.closest("[data-hit]");
      if (hit) results[Number(hit.dataset.hit)].open();
    };
    el("inbox-toggle").onclick=()=>{
      toggleSearch(false);
      inboxOpen=!inboxOpen;
      renderAdminMessagesBar();
      if (inboxOpen) window.scrollTo({top:0,behavior:"instant"});
    };
    el("study-modes").querySelectorAll("button").forEach(b=>b.onclick=()=>switchMode(b.dataset.mode));
    switchMode("solo");
    agenda.init();
    el("save-library").onclick=()=>library.saveAll(true);
    el("save-decks").onclick=saveDecks;
    el("deck-course").onchange=()=>{el("deck-status").textContent="";updatePractice();};
    el("module-term").onchange=el("module-course").onchange=()=>{
      renderModules();
      revealRows("#modules-list");
    };
    el("mock-run").onclick=()=>mixedRun(true);
    el("daily-run").onclick=()=>mixedRun(false);
    document.addEventListener("click",e=>{
      const b=e.target.closest("button");
      if (!b) return;
      const d=b.dataset;
      if (d.studyCourse) {
        switchMode("solo");
        showTab("quizzes");
        const panel=document.querySelector(".study-report");
        panel.open=true;
        if (!packing) {
          el("deck-course").value=d.studyCourse;
          el("deck-course").dispatchEvent(new Event("change"));
        }
        panel.scrollIntoView({block:"start"});
        return;
      }
      if (d.taskLink) return revealTask(d.taskLink);
      if ("library" in d) showTab("modules");
      if ("practice" in d || d.resume) {switchMode("solo");showTab("quizzes");}
      if (d.resume) {
        if (getMissedQuestions(d.resume).length) offlinePractice(d.resume,true);
        else startQuiz(d.resume);
      }
    });
  }
  return {init,best,hasDeck,offerPractice,savedCards,keepDeck,messages,navigate,storage,study,subject,offlinePractice,recordReview};
})();
