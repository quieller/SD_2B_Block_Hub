// The dashboard only points to existing courses and quiz runners. No separate scores or cache.
const studio = (() => {
  const $ = id => document.getElementById(id);
  const one = selector => document.querySelector(selector);
  const icons = {
    "IT 2206": ["Databases","#4487ec","M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0"],
    "IT 2207": ["Java OOP","#27a268","M8 5L1 12l7 7M16 5l7 7-7 7M14 4l-4 16"],
    "IT 2208": ["Modeling","#ea645e","M3 3v18h18M7 16l5-7 4 3 5-8"],
    "IT 2209": ["IT & society","#a47ae8","M12 2l9 4v5q0 7-9 11-9-4-9-11V6ZM8 12l3 3 5-6"],
    "IT 2210": ["HCI","#24a477","M2 4h20v13H2ZM12 17v4M8 21h8M8 9h.1M16 9h.1M10 12q2 2 4 0"],
    "IT 2211": ["Integration","#ef8739","M9 2h6v6H9ZM2 16h6v6H2ZM16 16h6v6h-6ZM12 8v4M5 16v-4h14v4"]
  };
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
    $("daily-code").textContent=daily?getSubjectCode(daily.course_code)+" · "+(parseQuizModule(daily.title).modLabel||"Solo quiz"):"SD-2B · Practice";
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
      const [title,color,path]=icons[s.code] || [s.name||s.code,"#557fc8","M4 4h16v16H4Z"];
      return '<button type="button" data-open-subject="'+escapeHtml(s.code)+'" title="'+escapeHtml(s.name||s.code)+'" style="--n:'+i+';--course:'+color+'">'+
        '<span class="course-icon"><svg viewBox="0 0 24 24" class="nav-icon" aria-hidden="true"><path d="'+path+'"/></svg></span>'+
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
    $("quick-start").disabled=$("quick-cards").disabled=!q;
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
  function toggleCoffee(event) {
    const mug = event.currentTarget;
    const latte = mug.getAttribute("aria-pressed") !== "true";
    mug.setAttribute("aria-pressed", String(latte));
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !mug.animate) return;

    // Replay only the tap effects. The three wisps keep their idle rhythm.
    function play(selector, frames, duration) {
      const part = mug.querySelector(selector);
      part.getAnimations().forEach(animation => animation.cancel());
      part.animate(frames, {duration, easing: "ease-out"});
    }
    const tilt = latte ? -7 : 7;
    play(".mug-body", [
      {transform: "none"},
      {transform: `translateY(-12px) rotate(${tilt}deg)`, offset: .32},
      {transform: `translateY(-2px) rotate(${-tilt/3}deg)`, offset: .68},
      {transform: "none"}
    ], 620);
    play(".mug-ripple", [
      {opacity: 0, transform: "scale(.15)"},
      {opacity: 1, transform: "scale(.6)"},
      {opacity: 0, transform: "scale(1)"}
    ], 680);
    play(".mug-steam", [
      {transform: "none"},
      {transform: "translateY(-12px) scale(1.28, 1)", opacity: .9},
      {transform: "translateY(-20px) scale(1.45, 1)", opacity: 0, offset: .64},
      {transform: "translateY(6px)", opacity: 0, offset: .65},
      {transform: "none", opacity: 1}
    ], 900);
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
    $("coffee-mug").onclick=toggleCoffee;
    $("daily-start").onclick=()=>{
      if (daily) return startQuiz(daily.id);
      showTab("quizzes");
      one('[data-mode="solo"]').click();
    };
    $("solo-quiz-picker-btn").onclick=()=>openArenaQuizPicker("solo");
    $("quick-start").onclick=()=>{if(selected()) startQuiz(selected().id);};
    $("quick-cards").onclick=()=>{if(selected()) openFlashcards(selected().id);};
  }
  return {init,refresh,navigate,progress,greet,describe,shortcut,refreshShortcut,color:code=>icons[code]?.[1]||"#5e9adf",get choices(){return pool;}};
})();
