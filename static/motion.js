// Shared timing for CSS and Web Animations. Keep the DOM interactive during transitions.
const motion = (() => {
  const root = document.documentElement;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const timing = {press:120, answer:130, view:210, tab:260, sheet:270, theme:200, progress:250, score:350};
  const ease = "cubic-bezier(.22,1,.36,1)";
  root.style.setProperty("--ease",ease);
  for (const [name,ms] of Object.entries(timing)) root.style.setProperty("--"+name+"-ms",ms+"ms");
  let scale=1, transition;
  const reduced=()=>!scale || reduce.matches;
  const duration=kind=>reduced()?0:timing[kind]*scale;
  const active=new WeakMap();
  function preferences(value=1,font=1) {
    scale=Math.max(0,Number(value));
    root.toggleAttribute("data-still",reduced());
    root.toggleAttribute("data-large",font>1.25);
    root.style.setProperty("--motion-scale",scale);
    // WebView also multiplies CSS pixel sizes by Android's text zoom.
    if (window.androidTools) root.style.setProperty("--android-font",Math.max(1,font));
    if (reduced()) {
      transition?.skipTransition();
      document.getAnimations().forEach(a=>a.cancel());
    }
  }
  preferences(window.androidTools?.scale,window.androidTools?.font);
  reduce.addEventListener("change",()=>preferences(scale,root.hasAttribute("data-large")?1.5:1));
  function play(el,frames,kind="view",delay=0) {
    if (!el || reduced() || !el.animate) return;
    active.get(el)?.cancel();
    const animation=el.animate(frames,{easing:kind==="press"?"ease-out":ease,duration:duration(kind),delay:delay*scale,fill:"backwards"});
    active.set(el,animation);
    return animation;
  }
  function enter(el,x=0,y=8,kind="view",delay=0) {
    return play(el,[{opacity:.18,transform:"translate3d("+x+"px,"+y+"px,0)"},{opacity:1,transform:"none"}],kind,delay);
  }
  // Anchor the scale near the visible content, even when resuming a long list.
  function section(panel,title) {
    if (reduced()) return;
    const transformOrigin="50% "+(scrollY+innerHeight*.25)+"px";
    play(panel,[
      {opacity:.35,transform:"scale(.975)",transformOrigin},
      {opacity:1,transform:"none",transformOrigin}
    ],"tab");
    if (!title.classList.contains("hidden")) play(title,[{opacity:.35},{opacity:1}],"view");
  }
  function fill(el,percent,previous) {
    const end=percent/100, start=previous==null?Number(el.dataset.fill||0):previous/100;
    el.style.width="100%";
    el.dataset.fill=end;
    el.style.transform="scaleX("+end+")";
    if (start!==end) play(el,[{transform:"scaleX("+start+")"},{transform:el.style.transform}],"progress");
  }
  // Move the active indicator from its current position, even mid-slide.
  const positions=new WeakMap();
  function indicator(group) {
    if (!group) return;
    const next=group.querySelector("button.active");
    let bar=group.querySelector(".ink");
    if (!next || group.hidden) {if(bar) bar.hidden=true; return;}
    const items=Array.from(group.querySelectorAll("button"));
    const i=items.indexOf(next);
    if (!bar) {
      bar=document.createElement("i");
      bar.className="ink";
      bar.setAttribute("aria-hidden","true");
      group.append(bar);
    }
    bar.hidden=false;
    const old=positions.get(group);
    bar.style.width=100/items.length+"%";
    const to="translateX("+i*100+"%)";
    if (old!==undefined && old!==i && !reduced() && group.getClientRects().length) {
      play(bar,[{transform:getComputedStyle(bar).transform},{transform:to}]);
    }
    bar.style.transform=to;
    positions.set(group,i);
  }
  function changeTheme(commit) {
    if (reduced() || !document.startViewTransition) return commit();
    transition?.skipTransition();
    transition=document.startViewTransition(commit);
    transition.ready.catch(()=>{});
  }
  function resize(el,change) {
    if (!el || reduced()) return change();
    const before=el.getBoundingClientRect();
    change();
    const after=el.getBoundingClientRect();
    const dy=before.bottom-after.bottom;
    if (!dy) return;
    if (before.top!==after.top) enter(el,0,before.top-after.top,"sheet");
    else if (dy<0) enter(el,0,-6,"sheet");
    // One measurement per state, no frame-by-frame layout updates.
    for(let item=el.nextElementSibling,n=0;item && n<8;item=item.nextElementSibling,n++) {
      play(item,[{transform:"translateY("+dy+"px)"},{transform:"none"}],"sheet");
    }
  }
  function dismiss(el) {
    if (el.classList.contains("hidden") || el.dataset.hiding) return;
    el.dataset.hiding="true";
    const end=()=>{el.classList.add("hidden");delete el.dataset.hiding;};
    const a=play(el,[{opacity:1,transform:"none"},{opacity:0,transform:"translateY(-6px)"}]);
    if (a) {
      a.onfinish=end;
      a.oncancel=()=>{if(el.dataset.hiding) end();};
    }
    else end();
  }
  function reveal(el) {
    if(!el.dataset.hiding && !el.classList.contains("hidden")) return;
    delete el.dataset.hiding;
    el.classList.remove("hidden");
    enter(el,0,-8);
  }
  const visited=new Set();
  function stagger(id,selector) {
    if(visited.has(id)||reduced()) return;
    const items=Array.from(document.querySelectorAll(selector)).slice(0,6)
      .filter(el=>el.getBoundingClientRect().top<innerHeight && el.offsetHeight);
    if (!items.length) return;
    visited.add(id);
    items.forEach((item,i)=>enter(item,0,6,"view",i*22));
  }
  return {duration,enter,section,indicator,play,changeTheme,reduced,preferences,fill,resize,stagger,dismiss,reveal};
})();

// Only observe the small persistent controls, never the full question or file tree.
(() => {
  const root=document.documentElement;
  const top=()=>root.classList.toggle("scrolled",scrollY>4);
  addEventListener("scroll",top,{passive:true});
  top();
  const viewport=window.visualViewport;
  let height=0;
  const resize=()=>{
    const next=Math.round(viewport?.height||innerHeight);
    if(next===height || !next || viewport?.scale>1) return;
    const change=next-height;
    height=next;
    root.style.setProperty("--pane-height",height+"px");
    root.toggleAttribute("data-compact",height<510);
    // Follow the visible keyboard viewport without replaying the sheet animation.
    if (change<0 && document.activeElement?.matches("#writer-body,#writer-title")) {
      const field=document.activeElement;
      requestAnimationFrame(()=>{
        if (document.activeElement===field) field.scrollIntoView({block:"nearest",behavior:"instant"});
      });
    }
    const large=Math.max(parseFloat(getComputedStyle(root).fontSize),parseFloat(getComputedStyle(document.body).fontSize))>20;
    root.toggleAttribute("data-web-large",large);
  };
  resize();
  (viewport||window).addEventListener("resize",resize);
  // Native details toggle immediately, then translate adjacent rows to their new positions.
  document.addEventListener("click",event=>{
    const summary=event.target.closest("#deadline-list summary,#later-classes summary,#arcade-hud summary");
    if(summary && !event.defaultPrevented && !event.target.closest("button,a,input")) {
      event.preventDefault();
      const group=summary.parentElement;
      motion.resize(group.closest("#deadline-list")||group,()=>group.open=!group.open);
    }
  });
  document.addEventListener("change",event=>{
    if(event.target.matches("#module-course,#module-term")) {
      for (const id of ["personal-notes","modules-list"]) motion.enter(document.getElementById(id));
    }
  });
})();
