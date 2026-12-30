// The dashboard only points to existing courses and quiz runners. No separate scores or cache.
const studio = (() => {
  const $ = id => document.getElementById(id);
  const one = selector => document.querySelector(selector);
  // Reuse the same pictogram and color wherever a course appears.
  const icons = {
    "IT 2206":["Databases",'<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14a8 3 0 0 0 16 0V5M4 10a8 3 0 0 0 16 0M4 15a8 3 0 0 0 16 0"/>'],
    "IT 2207":["Java OOP",'<rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>'],
    "IT 2208":["Modeling",'<path d="M5 20v-6m7 6V9m7 11V4"/>'],
    "IT 2209":["IT & society",'<path d="M12 3v17m-4 1h8M4 6h16M5 6l-3 8a4 4 0 0 0 6 0zM19 6l-3 8a4 4 0 0 0 6 0z"/>'],
    "IT 2210":["HCI",'<path d="m4 3 16 8-7 2-2 7zM13 13l7 7"/>'],
    "IT 2211":["Integration",'<path d="m9 15 6-6m-4-2 2-2a4.25 4.25 0 0 1 6 6l-2 2m-10-2-2 2a4.25 4.25 0 0 0 6 6l2-2"/>']
  };
  function courseIcon(code) {
    const tone=Object.hasOwn(icons,code) ? ' data-course="'+code.slice(-4)+'"' : "";
    const art=icons[code]?.[1] || '<path d="M3 7V6q0-2 2-2h5l2 3h7a2 2 0 0 1 2 2v9q0 2-2 2H5q-2 0-2-2Z"/>';
    return '<svg class="course-art"'+tone+' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">'+art+'</svg>';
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
    one(".challenge-copy h2").textContent=daily?"Daily challenge":cache.subjects?.length?"Practice":"Get started";
    $("daily-code").textContent=daily?getSubjectCode(daily.course_code)+" · "+(parseQuizModule(daily.title).modLabel||"Solo quiz"):(cache.ilearn_block?.name || "2BYTE");
    $("daily-title").textContent=daily ? uiText(parseQuizModule(daily.title).shortTitle) : "";
    availability();
    $("daily-start").innerHTML=(daily?"Start challenge":!cache.subjects?.length?(cache.ilearn_block?"View subjects":"Join a block"):"Browse quizzes")+' <span aria-hidden="true">→</span>';
    $("daily-start").title=daily?uiText(daily.title):"";
  }
  const privateRun=id=>!navigator.onLine || pool.some(q=>q.id===id && q.localCopy) || !!(window.androidTools && syncFailed && saved.has(id));
  function availability() {
    const count=daily?.questions.length;
    $("daily-details").textContent=daily?
      count+(count===1?" question":" questions")+"  ·  "+(!privateRun(daily.id)?"Up to "+(count*100+20).toLocaleString()+" XP":"Private practice"):
      !cache.subjects?.length?ilearn.emptyHint():navigator.onLine?"Create a quiz to get started.":"Save a quiz deck online to practice here.";
    $("quick-start").textContent=privateRun($("solo-quiz-select").value)?"Practice offline":"Start quiz";
  }
  function progress(xp,streak) {
    $("home-xp").textContent=xp.toLocaleString()+" XP";
    $("home-streak").textContent=streak ? streak+"-day streak" : "No streak yet";
  }
  function refresh(subjects,available,deckIds) {
    saved=deckIds;
    const pending=new Set(outbox.quizzes.map(q=>q.id));
    pool=available.filter(q=>q.questions?.length && !pending.has(q.id));
    rotate();
    $("course-row").innerHTML=subjects.map((s,i)=>{
      const title=s.name || s.code;
      return '<button type="button" data-open-subject="'+escapeHtml(s.code)+'" title="'+escapeHtml(s.name||s.code)+'" style="--n:'+i+'">'+
        '<span class="course-icon">'+courseIcon(s.code)+'</span>'+
        '<b>'+escapeHtml(title)+'</b><small>'+escapeHtml(s.code)+'</small></button>';
    }).join("") || '<p class="meta">'+ilearn.emptyHint()+'</p>';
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
    availability();
    if (q && saved.has(q.id)) $("solo-quiz-picker-meta").textContent+=" · Saved offline";
  }
  function navigate(tab) {
    $("page-title").classList.toggle("hidden",tab==="home" || tab==="subjects");
    if (tab==="home") greet();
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
        if(view==="month") $("deadline-tools").scrollIntoView({block:"start",behavior:scrollBehavior()});
      };
    }
    $("daily-start").onclick=()=>{
      if (daily) return startQuiz(daily.id);
      if (!cache.subjects?.length) {
        if (cache.ilearn_block) return one("[data-subjects]").click();
        showTab("profile");
        showProfileView(false);
        $("ilearn-code").focus();
        return;
      }
      showTab("quizzes");
      one('[data-mode="solo"]').click();
    };
    $("solo-quiz-picker-btn").onclick=()=>openArenaQuizPicker("solo");
    $("quick-start").onclick=()=>{if(selected()) startQuiz(selected().id);};
    $("quick-cards").onclick=()=>{if(selected()) openFlashcards(selected().id);};
  }
  return {init,refresh,navigate,progress,availability,privateRun,greet,describe,shortcut,refreshShortcut,courseIcon,color:()=>"var(--accent)",get choices(){return pool;}};
})();
