// The dashboard only points to existing courses and quiz runners. No separate scores or cache.
const studio = (() => {
  const $ = id => document.getElementById(id);
  const one = selector => document.querySelector(selector);
  // Shared course artwork. Keep the details legible down to 30px on phones.
  const icons = {
    "IT 2206": ["Databases","#4487ec",`
      <path fill="#2255a0" d="M10 7h28l6 10v20a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V17z"/>
      <path fill="#99d9ff" d="M10 8q1-3 5-3h18q4 0 5 3l5 9H5z"/>
      <path stroke="#d9f6ff" stroke-width="3" d="M15 9h17"/>
      <g fill="#519bfa">
        <rect x="4" y="14" width="40" height="12" rx="4"/>
        <rect x="4" y="28" width="40" height="12" rx="4"/>
      </g>
      <path stroke="#2354a6" stroke-width="5" d="M11 20h13m-13 14h13"/>
      <g fill="#c3ff9f"><circle cx="36" cy="20" r="3"/><circle cx="36" cy="34" r="3"/></g>`],
    "IT 2207": ["Java OOP","#27a268",`
      <rect x="3" y="7" width="42" height="36" rx="7" fill="#117655"/>
      <rect x="3" y="5" width="42" height="34" rx="7" fill="#41d592"/>
      <path fill="#a1f7c6" d="M10 5h28a7 7 0 0 1 7 7H3a7 7 0 0 1 7-7"/>
      <rect x="7" y="13" width="34" height="22" rx="4" fill="#153f3c"/>
      <path d="m14 19 6 5-6 5" stroke="#85ffbd" stroke-width="4" fill="none"/>
      <path d="M26 29h7" stroke="#ffe88d" stroke-width="4"/>`],
    "IT 2208": ["Modeling","#ea645e",`
      <g fill="#b23851">
        <rect x="4" y="28" width="11" height="15" rx="3"/>
        <rect x="18.5" y="21" width="11" height="22" rx="3"/>
        <rect x="33" y="12" width="11" height="31" rx="3"/>
      </g>
      <rect x="4" y="26" width="11" height="14" rx="3" fill="#ffb39a"/>
      <rect x="18.5" y="19" width="11" height="21" rx="3" fill="#ff886f"/>
      <rect x="33" y="10" width="11" height="30" rx="3" fill="#fb5962"/>
      <path stroke="#ffb8a9" stroke-width="3" d="M37 15v8"/>
      <path fill="none" stroke="#f77343" stroke-width="4" d="m5 19 9-9 5 3 9-9m-7 0h7v7"/>`],
    "IT 2209": ["IT & society","#a47ae8",`
      <path stroke="#9670df" stroke-width="3" fill="none" d="m3 27 7-16 7 16m14 0 7-16 7 16"/>
      <path stroke="#a477f5" stroke-width="6" d="M24 7v31"/>
      <path stroke="#c5a3ff" stroke-width="5" d="M6 11h36"/>
      <path fill="#8d5cd4" d="M17 35h14q6 0 6 7H11q0-7 6-7"/>
      <path stroke="#c5a3ff" stroke-width="4" d="M15 38h18"/>
      <path fill="#eba23b" d="M1 25h18a9 9 0 0 1-18 0m28 0h18a9 9 0 0 1-18 0"/>
      <path stroke="#ffdd78" stroke-width="4" d="M3 26h14m14 0h14"/>
      <circle cx="24" cy="10" r="5" fill="#ffdd78"/>`],
    "IT 2210": ["HCI","#24a477",`
      <circle cx="16" cy="16" r="12.5" fill="#22c4bd"/>
      <circle cx="16" cy="16" r="8" fill="#116e77"/>
      <path fill="#137579" stroke="#137579" stroke-width="5" d="m16 18 24 11-10 2 9 9-5 4-9-10-3 8z"/>
      <path fill="#62e5da" stroke="#62e5da" stroke-width="3" d="m15 15 25 11-11 2 10 10-5 4-10-11-3 8z"/>
      <path fill="#d2fff9" d="m15 15 25 11-11 2z"/>
      <path stroke="#f7b842" stroke-width="3.5" d="m31 12 5-5m-3 11h7M11 31l-4 4"/>`],
    "IT 2211": ["Integration","#ef8739",`
      <g transform="rotate(-12 24 24)">
        <path fill="#cb5625" d="M5 17h38v20q0 4-4 4H9q-4 0-4-4z"/>
        <path fill="#ffae45" d="M5 18q0-4 4-4h3a5 5 0 1 1 8 0h4v24H9q-4 0-4-4z"/>
        <path fill="#ff7940" d="M25 14h14q4 0 4 4v4a5 5 0 1 0 0 8v4q0 4-4 4H25V30a5 5 0 1 1 0-8z"/>
        <path fill="none" stroke="#c45022" stroke-width="2.5" d="M25 15v7a5 5 0 1 0 0 8v7"/>
        <path stroke="#ffe398" stroke-width="3" d="M9 20v8"/>
        <path stroke="#ffbf88" stroke-width="3" d="M30 18h7"/>
      </g>`]
  };
  function courseIcon(code) {
    const art=icons[code]?.[2] || '<path fill="#609aec" d="M3 12q0-5 5-5h11l6 6h15q5 0 5 5v18q0 5-5 5H8q-5 0-5-5Z"/>';
    return '<svg class="course-art" viewBox="0 0 48 48" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'+art+'</svg>';
  }
  let daily, pool=[], saved=new Set(), featuredDay;
  function greet() {
    const user=getCachedUser();
    const name=uiText(user?.display_name)||user?.username||"Student";
    const first=name.split(",").at(-1).trim().split(/\s+/)[0] || name;
    const hour=Math.floor(campus.minute()/60);
    one("#welcome span").textContent=hour<12?"Good morning,":hour<18?"Good afternoon,":"Good evening,";
    one("#welcome b").textContent=first+"!";
    one(".header-student").title="Profile · "+name;
    const initials=name.split(/[,\s]+/).filter(Boolean).slice(0,2).map(n=>Array.from(n)[0]).join("").toUpperCase();
    document.querySelectorAll(".avatar").forEach(a=>a.textContent=initials);
    if (featuredDay !== campus.key()) rotate();
  }
  function rotate() {
    featuredDay=campus.key();
    const seeds=pool.filter(q=>q.source==="bot");
    const options=(seeds.length?seeds:pool).slice().sort((a,b)=>a.id.localeCompare(b.id));
    daily=options.length ? options[featuredDay%options.length] : null;
    $("daily-code").textContent=daily?getSubjectCode(daily.course_code)+" · "+(parseQuizModule(daily.title).modLabel||"Solo quiz"):"SD - 2B · Practice";
    $("daily-title").textContent=daily ? uiText(parseQuizModule(daily.title).shortTitle) : "";
    const count=daily?.questions.length;
    $("daily-details").textContent=daily?
      count+(count===1?" question":" questions")+"  ·  "+(navigator.onLine?"Up to "+(count*100+20).toLocaleString()+" XP":"Private practice"):
      navigator.onLine?"Choose a subject to get started.":"Save a quiz deck online to practice here.";
    $("daily-start").innerHTML=(daily?"Start challenge":"Browse quizzes")+' <span aria-hidden="true">→</span>';
    $("daily-start").title=daily?uiText(daily.title):"Open practice";
  }
  function progress(xp,streak) {
    $("home-xp").textContent=xp.toLocaleString()+" XP";
    $("home-streak").textContent=streak+"-day streak";
  }
  function refresh(subjects,available,deckIds) {
    saved=deckIds;
    const pending=new Set(outbox.quizzes.map(q=>q.id));
    pool=available.filter(q=>q.questions?.length && !pending.has(q.id));
    rotate();
    $("course-row").innerHTML=subjects.map((s,i)=>{
      const [title,color]=icons[s.code] || [s.name||s.code,"#557fc8"];
      return '<button type="button" data-open-subject="'+escapeHtml(s.code)+'" title="'+escapeHtml(s.name||s.code)+'" style="--n:'+i+';--course:'+color+'">'+
        '<span class="course-icon">'+courseIcon(s.code)+'</span>'+
        '<b>'+escapeHtml(title)+'</b><small>'+escapeHtml(s.code)+'</small></button>';
    }).join("") || '<p class="meta">Sync to load your subjects.</p>';
    if (!selected()) $("solo-quiz-select").value=daily?.id || "";
    describe();
  }
  let lastQuiz,hasMistakes;
  function shortcut(resume,review) {
    lastQuiz=resume;
    hasMistakes=review;
    refreshShortcut();
  }
  function refreshShortcut() {
    const resume=lastQuiz,review=hasMistakes;
    const last=readJson(accountKey("last-note"),null);
    const note=cache.modules.find(m=>m.id===last?.id && !isHiddenCourse(m.course_code) && (navigator.onLine || cachedModuleUrls.has(library.path(m))));
    const box=$("study-shortcut");
    const row=(label,desc,action,path)=>`<button type="button" ${action}>
      <svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>
      <span><b>${label}</b><small>${copyHtml(desc)}</small></span><span aria-hidden="true">→</span></button>`;
    box.innerHTML=row(resume?(review?"Review mistakes":"Try again"):"Practice quizzes",
      resume?resume.title:"Quizzes and flashcards",resume?'data-resume="'+escapeHtml(resume.id)+'"':"data-practice",
      "M13 2 4 14h7l-1 8 10-12h-8Z")+
      row(note?"Continue reading":"Browse notes",note?note.title:"Class files and saved notes",note?"data-continue":"data-library",
      "M5 3h14v18H5ZM9 8h6M9 12h6M9 16h3");
    if (note) box.querySelector("[data-continue]").onclick=()=>notesReader.open(note);
  }
  const selected=()=>pool.find(q=>q.id===$("solo-quiz-select").value);
  function describe() {
    updateArenaQuizPickerTrigger("solo",pool);
    const q=selected();
    $("quick-start").disabled=$("quick-cards").disabled=$("share-quiz").disabled=!q;
    $("quick-start").textContent=navigator.onLine?"Start quiz":"Practice offline";
    if (q && saved.has(q.id)) $("solo-quiz-picker-meta").textContent+=" · Saved offline";
  }
  function navigate(tab) {
    $("page-title").classList.toggle("hidden",tab==="home" || tab==="subjects");
    if (tab==="home") greet();
    for (const nav of document.querySelectorAll(".nav-list,.bottom-nav")) {
      const last=nav.querySelector('[aria-current="page"]');
      const next=nav.querySelector(".active");
      if (!next || !last || last===next || !nav.offsetWidth) continue;
      const a=last.getBoundingClientRect(), b=next.getBoundingClientRect();
      next.style.setProperty("--dx",(a.left-b.left)+"px");
      next.style.setProperty("--dy",(a.top-b.top)+"px");
    }
    document.querySelectorAll("[data-tab]").forEach(b=>{
      if(b.classList.contains("active")) b.setAttribute("aria-current","page");
      else b.removeAttribute("aria-current");
    });
  }
  function init() {
    navigate("home");
    document.querySelectorAll("[data-profile]").forEach(b=>b.onclick=()=>showTab("profile"));
    one("[data-create]").onclick=()=>showTab("quiz-create");
    one("[data-updates]").onclick=()=>{
      $("updates-heading").scrollIntoView({behavior:scrollBehavior(),block:"start"});
    };
    one("[data-subjects]").onclick=()=>{
      selectedSubjectCode=null;
      renderSubjects();
      showTab("subjects");
    };
    for(const [selector,view] of [["[data-calendar]","month"],["[data-timetable]","timetable"]]) {
      one(selector).onclick=()=>{
        showTab("schedule",view);
      };
    }
    $("daily-start").onclick=()=>{
      if (daily) return startQuiz(daily.id);
      showTab("quizzes");
      one('[data-mode="solo"]').click();
    };
    $("solo-quiz-picker-btn").onclick=()=>openArenaQuizPicker("solo");
    $("quick-start").onclick=()=>{if(selected()) startQuiz(selected().id);};
    $("quick-cards").onclick=()=>{if(selected()) openFlashcards(selected().id);};
  }
  return {init,refresh,navigate,progress,greet,describe,shortcut,refreshShortcut,courseIcon,color:code=>icons[code]?.[1]||"#5e9adf",get choices(){return pool;}};
})();
