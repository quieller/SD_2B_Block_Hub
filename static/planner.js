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
    const changed=mode!==value;
    mode=value;
    el("study-modes").querySelectorAll("button").forEach(b=>select(b,b.dataset.mode===mode));
    for (const [selector,group] of [[".arena-hub","live"],[".quiz-browser-section","solo"],[".leaderboard-card","rank"]]) {
      const panel=el("tab-quizzes").querySelector(selector);
      panel.hidden=mode!==group;
      if(changed && !panel.hidden) motion.enter(panel);
    }
    if (changed && mode==="rank") fetchLeaderboard();
    motion.indicator(el("study-modes"));
  }
  function messages(visible) {
    const seen=readJson(accountKey("hub_seen"),[]);
    const unread=visible.filter(m=>!seen.includes(m.id)).length;
    el("inbox-count").textContent=!inboxOpen&&unread? String(unread):"";
    el("inbox-toggle").setAttribute("aria-expanded",String(inboxOpen));
    el("open-menu").toggleAttribute("data-unread",!!unread && !inboxOpen);
    if (!inboxOpen) return false;
    try {localStorage.setItem(accountKey("hub_seen"),JSON.stringify(visible.map(m=>m.id)));} catch {}
    if (!visible.length) {
      el("admin-messages-bar").classList.remove("hidden");
      el("admin-messages-bar").innerHTML='<div class="empty-state">No messages.</div>';
      return null;
    }
    return true;
  }
  function navigate(tab,scheduleView) {
    inboxOpen=false;
    renderAdminMessagesBar();
    el("hub-search").value="";
    el("search-help").hidden=false;
    el("hub-results").hidden=true;
    if (tab==="schedule" && scheduleView!=="restore") agenda.open(scheduleView);
    if (tab==="quizzes") switchMode(arenaRoom?"live":mode);
    if (tab==="modules") storage();
  }
  function revealTask(id) {
    const post=(cache.tasks||[]).find(t=>t.external_id===id);
    if (!post) return;
    openSubject(getSubjectCode(post.course_code),"updates");
    const card=Array.from(el("subject-detail").querySelectorAll("[data-post-id]"))
      .find(c=>c.dataset.postId===id);
    if (!card) return;
    card.querySelector(".read-more-btn")?.click();
    card.setAttribute("tabindex","-1");
    card.focus({preventScroll:true});
    card.scrollIntoView({block:"center"});
  }
  function search() {
    const query=el("hub-search").value.trim().toLowerCase();
    const box=el("hub-results");
    box.hidden=!query;
    el("search-help").hidden=!!query;
    results=[];
    if (!query) return;
    function add(label,title,more,open) {
      if ([label,title,more].join(" ").toLowerCase().includes(query)) results.push({label,title,open});
    }
    for (const s of buildSubjectsData()) {
      add("Subject · "+s.code,s.name || "Subject",s.professor,()=>openSubject(s.code));
      for (const c of s.schedule) {
        const key=String(c.day_of_week).slice(0,3).toUpperCase();
        const day=DAY_LABELS[key] || c.day_of_week;
        const info=[day,c.start_time+"–"+c.end_time,c.room==="OL"?"Online":c.room].filter(Boolean).join(" · ");
        add("Class · "+s.code,info,[s.name,s.professor,c.professor_name].join(" "),()=>{
          showTab("schedule","timetable");
          el("weekday-links").querySelector(`[data-jump-day="${DAY_NAMES.indexOf(key)}"]`)?.click();
        });
      }
    }
    for (const t of cache.tasks || []) {
      if (isHiddenCourse(t.course_code)) continue;
      const due=t.kind!=="announcement" && campus.parse(t.due_at);
      const label=due?"Deadline · "+campus.format(due,{month:"short",day:"numeric"}) : (t.kind||"Task");
      add(label+" · "+getSubjectCode(t.course_code),t.title,[t.body,t.due_at,taskLabel(t.external_id)].join(" "),()=>revealTask(t.external_id));
    }
    for (const m of [...notebook.items(),...(cache.modules || [])]) if (m.personal || !isHiddenCourse(m.course_code)) {
      add(getSubjectCode(m.course_code)+" · Note",m.title,[m.file_name,m.term,m.course_code,m.personal?m.text:""].join(" "),()=>{
        el("module-term").value=""; el("module-course").value=""; el("note-search").value="";
        renderModules();
        showTab("modules");
        notesReader.open(m);
      });
    }
    for (const q of getAvailableQuizzes()) add(getSubjectCode(q.course_code)+" · Quiz",q.title,"",()=>{
      switchMode("solo");
      showTab("quizzes");
      if (studio.choices.some(item=>item.id===q.id)) {
        el("solo-quiz-select").value=q.id;
        studio.describe();
        el("solo-quiz-picker-btn").focus({preventScroll:true});
        el("solo-quiz-picker-btn").scrollIntoView({block:"center"});
      } else {
        quizCourseFilter=getQuizFolderCode(q.course_code);
        quizFolderCourse=quizFolderModule=null;
        el("quiz-library-search").value=q.title;
        el("quiz-library-search").dispatchEvent(new Event("input"));
        el("quiz-library-search").scrollIntoView({block:"center"});
      }
    });
    // Interleave categories so a long list of posts never buries matching decks.
    const ranks=new Map();
    for (const r of results) {
      const category=r.label.split(" · ").find(v=>["Subject","Class","Note","Quiz","Deadline"].includes(v))||"Update";
      r.rank=ranks.get(category)||0;
      ranks.set(category,r.rank+1);
    }
    results.sort((a,b)=>a.rank-b.rank);
    box.innerHTML=results.map((r,i)=>'<button data-hit="'+i+'"><small>'+esc(r.label)+'</small>'+esc(r.title)+'</button>').join("")||
      '<p>No matches in saved content.</p>';
  }
  function subject(s) {
    const times=s.schedule.map(c=>esc([c.day_of_week,c.start_time+"–"+c.end_time,c.room==="OL"?"Online":c.room].join(" · ")));
    const links=new Map();
    for (const t of s.tasks) for (const match of String(t.body||"").matchAll(/https:\/\/(?:meet\.google\.com|m\.me|chat\.google\.com|zoom\.us)\/[^\s<>"']+/gi)) {
      links.set(match[0],t.title);
    }
    const meet=cache.class_reminders?.links?.[s.code];
    if (/^https:\/\/meet\.google\.com\//i.test(meet)) links.set(meet,"Join meeting");
    const ready=s.quizzes.filter(q=>hasDeck(q.id)).length;
    const tools=s.quizzes.length?'<button type="button" class="secondary course-practice" data-study-course="'+
      esc(s.code)+'">Study offline · '+ready+'/'+s.quizzes.length+' decks saved</button>':"";
    return '<div class="hub-subject">'+times.join("<br>")+'</div><div class="subject-actions">'+
      '<button data-notes-for="'+esc(s.code)+'">Notes</button><button data-practice-for="'+esc(s.code)+'">Practice</button>'+
      '<button data-all-tools>All class tools</button></div>'+tools+[...links].map(([url,name])=>
      '<a class="hub-link" target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">'+esc(name)+' <svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 18 18 6M7 6h11v11"/></svg></a>').join("");
  }
  function storage() {
    const files=(cache.modules||[]).filter(m=>!isHiddenCourse(m.course_code)), saved=files.filter(m=>cachedModuleUrls.has(filePath(m)));
    el("save-library").disabled=!navigator.onLine||library.busy||files.length===saved.length||!("caches" in window);
    for (const button of el("modules-list").querySelectorAll("[data-cache-file]")) {
      button.disabled=library.busy || (!navigator.onLine && !cachedModuleUrls.has(button.dataset.cacheFile));
    }
    el("save-decks").disabled=!navigator.onLine||packing||!el("deck-course").value;
    el("deck-course").disabled=packing||!el("deck-course").value;
  }
  function savedCards(q, map = _loadJsonMap(FLASHCARD_CACHE_KEY)) {
    const deck=map[q.id];
    const fallback=q.downloadCards || [];
    if (!deck || deck.revision!==q.updated_at || !Array.isArray(deck.cards)) return fallback;
    const ids=new Set(q.questions.map(item=>item.id));
    return ids.size===deck.cards.length && deck.cards.every(c=>ids.has(c.id))?deck.cards:fallback;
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
    return {...c,kind,sourceQuiz:q.id,answer:c.correct_answer??c.options[c.correct_index],reviewKey:q.id+"/"+c.id};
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
  function offerPractice(choice) {
    const run=soloState;
    run.retryChoice=choice;
    const q=activeQuiz.questions[run.index];
    const runner=el("quiz-runner");
    el("practice-fallback")?.remove();
    const panel=document.createElement("div");
    panel.id="practice-fallback";
    const status=document.createElement("div");
    status.setAttribute("role","status");
    status.textContent=navigator.onLine ? "Couldn’t check your answer. Retry or choose another answer." :
      "Offline. Reconnect to check this answer.";
    panel.append(status);
    const chosen=typeof choice==="string" ? el("solo-answer") : runner.querySelector(`[data-solo-choice="${choice}"]`);
    chosen?.classList.add("unverified");
    if (navigator.onLine) {
      const retry=document.createElement("button");
      retry.type="button";
      retry.className="full-btn";
      retry.textContent="Retry answer";
      retry.onclick=()=>{
        if (soloState!==run || run.checking || run.answered || !panel.isConnected) return;
        const value=q.kind==="identification" ? el("solo-answer").value.trim() : choice;
        if (value==="") return el("solo-answer").focus();
        answerSoloChoice(value);
      };
      panel.append(retry);
    }
    const lookup=new Map(savedCards(activeQuiz).map(c=>[c.id,c]));
    if (activeQuiz.questions.every(item=>lookup.has(item.id))) {
      const button=document.createElement("button");
      button.type="button";
      button.className="secondary full-btn";
      button.textContent="Continue privately · no XP";
      button.onclick=()=>{
        if (soloState!==run || run.checking || run.answered || !panel.isConnected) return;
        const typed=el("solo-answer")?.value;
        activeQuiz={...activeQuiz,questions:activeQuiz.questions.map(item=>practiceQuestion(activeQuiz,lookup.get(item.id)))};
        run.practice=true;
        renderSoloQuestion();
        if (typed) el("solo-answer").value=typed;
      };
      panel.append(button);
    }
    el("solo-status").after(panel);
    panel.querySelector("button")?.focus({preventScroll:true});
    panel.scrollIntoView({block:"nearest",behavior:scrollBehavior()});
    motion.enter(panel,0,5);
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
    el("course-tools").close();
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
    const picker=el("deck-course");
    const selected=picker.value;
    const codes=subjects.filter(s=>s.quizzes.length).map(s=>s.code);
    picker.replaceChildren(...codes.map(code=>new Option(code,code)));
    if(codes.includes(selected)) picker.value=selected;
    const review=available.filter(q=>missed[q.id]?.length);
    const resume=review[0]||last;
    updatePractice();
    storage();
    studio.refresh(subjects,available,deckIds);
    reviewDeck.render(quizzes,missed);
    studio.shortcut(resume,review.length>0);
  }
  function offlinePractice(id, mistakes=false) {
    const q=getAvailableQuizzes().find(q=>q.id===id);
    const cards=mistakes?getMissedQuestions(id):q && savedCards(q);
    if (!q||!Array.isArray(cards)||!cards.length) return toast("Open Cards online first to save this quiz for offline practice.",true);
    activeQuiz={title:q.title,questions:cards.map(c=>practiceQuestion(q,c)),mistakesFor:mistakes?id:null};
    beginSoloRun(true);
  }
  function init() {
    const input=el("hub-search"), box=el("hub-results");
    const sheet=el("search-sheet"),menu=el("menu-sheet");
    el("open-search").onclick=()=>{
      sheet.showModal();
      input.focus();
    };
    el("open-menu").onclick=()=>menu.showModal();
    document.addEventListener("click",e=>{
      const target=e.target;
      if (target.matches("dialog.sheet")) {
        const rect=target.getBoundingClientRect();
        if(e.clientY<rect.top || e.clientY>rect.bottom || e.clientX<rect.left || e.clientX>rect.right) target.close();
      }
      target.closest("[data-dismiss]")?.closest("dialog").close();
      if (target.closest("[data-inbox]")) {
        if (!inboxOpen) el("inbox-toggle").click();
        else window.scrollTo({top:0,behavior:scrollBehavior()});
      }
      if (target.closest("[data-menu-sound]")) el("arcade-sound").click();
    });
    menu.addEventListener("click",e=>{
      if(e.target.closest("[data-tab],#inbox-toggle,#install-app-btn")) menu.close();
    },true);
    sheet.onclose=()=>{if(!sheet.open) dismiss();};
    function dismiss() {
      input.value="";
      search();
      sheet.close();
    }
    const closeSearch=el("close-search");
    closeSearch.onpointerdown=event=>event.preventDefault();
    closeSearch.onclick=()=>{
      dismiss();
      el("open-search").focus({preventScroll:true});
    };
    input.oninput=()=>{
      if (inboxOpen) { inboxOpen=false; renderAdminMessagesBar(); }
      search();
    };
    document.addEventListener("keydown",event=>{
      if (document.querySelector("dialog[open]:not(#search-sheet),.quiz-picker-modal:not(.hidden)") ||
          document.body.matches(".gate-locked,.quiz-focus-locked")) return;
      if ((event.key==="/" && !event.target.closest("input,select,textarea,[contenteditable]")) ||
          ((event.ctrlKey||event.metaKey) && event.key.toLowerCase()==="k")) {
        event.preventDefault();
        if(!sheet.open) el("open-search").click();
        input.select();
      }
      if (event.key==="Escape" && (!box.hidden || event.target===input || event.target===closeSearch)) {
        event.preventDefault();
        dismiss();
        el("open-search").focus();
        return;
      }
      if (box.hidden) return;
      const hits=Array.from(box.querySelectorAll("button"));
      const index=hits.indexOf(event.target);
      if (event.key==="Enter" && event.target===input && hits.length) {
        event.preventDefault();
        hits[0].click();
      }
      if ((index>=0 || event.target===input) && ["ArrowDown","ArrowUp"].includes(event.key)) {
        event.preventDefault();
        const next=index+(event.key==="ArrowDown"?1:-1);
        (next<0 ? input : hits[next] || hits.at(-1) || input).focus();
      }
    });
    el("hub-results").onclick=e=>{
      const hit=e.target.closest("[data-hit]");
      if (hit) { const item=results[Number(hit.dataset.hit)]; dismiss(); item?.open(); }
    };
    el("inbox-toggle").onclick=()=>{
      inboxOpen=!inboxOpen;
      renderAdminMessagesBar();
      if(inboxOpen) {
        motion.enter(el("admin-messages-bar"));
        window.scrollTo({top:0,behavior:scrollBehavior()});
      }
    };
    el("study-modes").querySelectorAll("button").forEach(b=>b.onclick=()=>switchMode(b.dataset.mode));
    switchMode("solo");
    agenda.init();
    el("save-library").onclick=()=>library.saveAll(true);
    el("save-decks").onclick=saveDecks;
    el("deck-course").onchange=()=>{
      el("course-tools-title").textContent="Offline practice";
      el("deck-status").textContent="";
      updatePractice();
    };
    el("study-scan").onclick=()=>document.querySelector(".quiz-browser-head [data-qr-scan]").click();
    el("study-open").onclick=()=>{
      if (!packing && quizFolderCourse && [...el("deck-course").options].some(o=>o.value===quizFolderCourse)) {
        el("deck-course").value=quizFolderCourse;
        el("deck-status").textContent="";
      }
      el("course-tools-title").textContent="Offline practice";
      updatePractice();
      storage();
      el("course-tools").showModal();
    };
    el("module-term").onchange=renderModules;
    el("module-course").onchange=renderModules;
    el("mock-run").onclick=()=>mixedRun(true);
    el("daily-run").onclick=()=>mixedRun(false);
    document.addEventListener("click",e=>{
      const b=e.target.closest("button");
      if (!b) return;
      const d=b.dataset;
      if (d.notesFor) {
        el("module-term").value=el("note-search").value="";
        el("module-course").value=d.notesFor;
        renderModules();
        return showTab("modules");
      }
      if (d.practiceFor) {
        switchMode("solo");
        quizCourseFilter="";
        quizFolderModule=null;
        quizSearchQuery=el("quiz-library-search").value="";
        quizFolderCourse=getQuizFolderCode(d.practiceFor);
        showTab("quizzes");
        enterQuizFolder();
        return;
      }
      if (d.tool) {
        el("class-tools").close();
        const select=selector=>el("subject-detail").querySelector(selector)?.click();
        switch(d.tool) {
          case "notes": return select("[data-notes-for]");
          case "practice": return select("[data-practice-for]");
          case "offline": return select("[data-study-course]");
          case "create": return showTab("quiz-create");
          case "live":
          case "rank": switchMode(d.tool); return showTab("quizzes");
          case "inbox": if(!inboxOpen) el("inbox-toggle").click(); return;
          default: return showTab("schedule",d.tool);
        }
      }
      if ("allTools" in d) {
        el("class-tools").querySelector('[data-tool="offline"]').hidden=!el("subject-detail").querySelector("[data-study-course]");
        el("class-tools").showModal();
        return;
      }
      if (d.studyCourse) {
        if (packing && el("deck-course").value!==d.studyCourse) return toast("Finish saving the current subject first.");
        el("course-tools-title").textContent=d.studyCourse+" · Offline practice";
        if (el("deck-course").value!==d.studyCourse) el("deck-status").textContent="";
        el("deck-course").value=d.studyCourse;
        updatePractice();
        storage();
        el("course-tools").showModal();
        return;
      }
      if (d.taskLink) return revealTask(d.taskLink);
      if ("library" in d) showTab("modules");
      if ("practice" in d) {switchMode("solo");showTab("quizzes");}
      if (d.resume) {
        if (getMissedQuestions(d.resume).length) offlinePractice(d.resume,true);
        else startQuiz(d.resume);
      }
    });
  }
  return {init,search,best,hasDeck,offerPractice,savedCards,keepDeck,messages,navigate,storage,study,subject,offlinePractice,recordReview,revealTask};
})();
