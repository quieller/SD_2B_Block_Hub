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
    one(".sidebar .student-name").textContent=name;
    one(".topbar .student-name").textContent=first;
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
    const count=daily?.questions.length;
    $("daily-details").textContent=daily?
      count+(count===1?" question":" questions")+"  ·  "+(navigator.onLine?"Up to "+(count*100+20).toLocaleString()+" XP":"Private practice"):
      navigator.onLine?"Choose a subject to get started.":"Save a quiz deck online to practice here.";
    $("daily-start").innerHTML=(daily?"Start challenge":"Browse quizzes")+' <span aria-hidden="true">→</span>';
    $("daily-start").title=daily?uiText(daily.title):"Open practice";
  }
  function progress(xp,streak) {
    $("rail-progress").textContent=xp.toLocaleString()+" XP · "+streak+"-day streak";
  }
  function refresh(subjects,available,deckIds) {
    saved=deckIds;
    const pending=new Set(outbox.quizzes.map(q=>q.id));
    pool=available.filter(q=>q.questions?.length && !pending.has(q.id));
    rotate();
    $("course-row").innerHTML=subjects.map((s,i)=>{
      const [title,color,path]=icons[s.code] || [s.name||s.code,"#557fc8","M4 4h16v16H4Z"];
      return '<button type="button" data-open-subject="'+escapeHtml(s.code)+'" title="'+escapeHtml(s.name||s.code)+'" style="--n:'+i+'">'+
        '<svg viewBox="0 0 24 24" class="nav-icon" style="color:'+color+'" aria-hidden="true"><path d="'+path+'"/></svg>'+
        '<b>'+escapeHtml(title)+'</b><small>'+escapeHtml(s.code)+'</small></button>';
    }).join("") || '<p class="meta">Sync to load your subjects.</p>';
    const courses=[...new Set(pool.map(q=>getSubjectCode(q.course_code)))].sort();
    const picker=$("quick-course");
    const previous=picker.value;
    picker.replaceChildren(...courses.map(c=>new Option(c,c)));
    if (courses.includes(previous)) picker.value=previous;
    else if (daily) picker.value=getSubjectCode(daily.course_code);
    populate();
  }
  function populate() {
    const picker=$("quick-quiz");
    const items=pool.filter(q=>getSubjectCode(q.course_code)===$("quick-course").value);
    const previous=picker.value;
    picker.replaceChildren(...items.map(q=>new Option(uiText(q.title),q.id)));
    if (items.some(q=>q.id===previous)) picker.value=previous;
    else if (items.includes(daily)) picker.value=daily.id;
    describe();
  }
  const selected=()=>pool.find(q=>q.id===$("quick-quiz").value);
  function describe() {
    const q=selected();
    for (const id of ["quick-course","quick-quiz","quick-start","quick-cards"]) $(id).disabled=!q;
    $("quick-description").textContent=q?
      uiText(q.title)+" · "+q.questions.length+(q.questions.length===1?" question · ":" questions · ")+(saved.has(q.id)?"Saved offline":"Online"):
      navigator.onLine?"Sync to check for quizzes.":"No saved decks yet. Connect to save a subject.";
    $("quick-start").firstChild.textContent=navigator.onLine?"Start quiz ":"Practice offline ";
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
  function setRail(compact) {
    document.documentElement.classList.toggle("compact-nav",compact);
    $("rail-toggle").setAttribute("aria-expanded",String(!compact));
    $("rail-toggle").setAttribute("aria-label",compact?"Expand sidebar":"Collapse sidebar");
  }
  function init() {
    navigate("home");
    setRail(readJson("sd2b_compact_nav",false));
    document.querySelectorAll(".sidebar button:not(#rail-toggle)").forEach(b=>{
      const label=b.hasAttribute("data-profile")?"Profile":b.textContent.trim();
      b.title=label;
      b.setAttribute("aria-label",label);
    });
    $("rail-toggle").onclick=()=>{
      const compact=!document.documentElement.classList.contains("compact-nav");
      setRail(compact);
      try { localStorage.setItem("sd2b_compact_nav",JSON.stringify(compact)); } catch {}
    };
    document.querySelectorAll("[data-profile]").forEach(b=>b.onclick=()=>showTab("profile"));
    one("[data-theme-switch]").onclick=toggleTheme;
    one("[data-create]").onclick=()=>showTab("quiz-create");
    one("[data-subjects]").onclick=()=>{
      selectedSubjectCode=null;
      renderSubjects();
      showTab("subjects");
    };
    one("[data-updates]").onclick=()=>{
      showTab("home");
      $("updates-heading").scrollIntoView({behavior:scrollBehavior()});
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
    $("quick-course").onchange=populate;
    $("quick-quiz").onchange=describe;
    $("quick-start").onclick=()=>{if(selected()) startQuiz(selected().id);};
    $("quick-cards").onclick=()=>{if(selected()) openFlashcards(selected().id);};
  }
  return {init,refresh,navigate,progress,greet};
})();
