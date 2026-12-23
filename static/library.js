// Class files are kept separate from the public app shell. Only serve an offline
// copy from the current account's manifest and only at the recorded version.
const library = (() => {
  const path = m => "/modules/" + encodeURIComponent(m.file_name);
  const storageName = () => accountKey("sd2b-files-v2");
  const exclusionKey = () => accountKey("sd2b-online-only-v2");
  const canUse = () => ownerId && getCachedUser()?.id === ownerId;
  const active = new Map();
  const saved = new Set();
  let excluded;
  let busy = false;
  function init() {
    const legacy=readJson("sd2b_online_only",[]);
    const prefs=readJson(exclusionKey(),legacy);
    excluded = new Set(Array.isArray(prefs)?prefs:[]);
    document.addEventListener("click",e=>{
      const a=e.target.closest("a[data-module]");
      if (!a || e.defaultPrevented) return;
      e.preventDefault();
      download(a.dataset.module);
    });
  }
  const item = url => cache.modules.find(m=>path(m)===url);
  const version = m => JSON.stringify([m.id,m.version,m.updated_at]);
  const requestKey = m => path(m)+"?revision="+encodeURIComponent(version(m));

  async function refresh() {
    saved.clear();
    if (!canUse() || !("caches" in window)) return;
    try {
      const store=await caches.open(storageName());
      const requests=await store.keys();
      const urls=new Set(requests.map(r=>r.url));
      for (const m of cache.modules) {
        if (urls.has(new URL(requestKey(m),location.origin).href)) saved.add(path(m));
      }
    } catch { /* A private window may disallow caching. Online reads still work. */ }
  }
  async function fromServer(url) {
    if (!canUse() || !navigator.onLine) throw new Error("Reconnect first");
    const res=await fetch(url+"?online=1",{cache:"no-store"});
    if (!canUse() || !res.ok || res.redirected) throw new Error("File unavailable");
    return res;
  }
  async function read(url) {
    const m=item(url);
    if (!canUse() || !m) throw new Error("File not listed");
    if (saved.has(url)) {
      const copy=await caches.match(requestKey(m),{cacheName:storageName()});
      if (copy && canUse()) return copy;
      saved.delete(url);
      planner.storage();
    }
    return fromServer(url);
  }
  async function download(url) {
    try {
      const blob=await (await read(url)).blob();
      if (!canUse()) return;
      const link=document.createElement("a");
      link.download=item(url).file_name;
      link.href=URL.createObjectURL(blob);
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
    } catch { toast("File unavailable. Reconnect to save a copy.",true); }
  }
  function persistExclusions() {
    localStorage.setItem(exclusionKey(),JSON.stringify([...excluded]));
  }
  async function save(m, explicit) {
    const url=path(m);
    if (active.has(url)) return active.get(url);
    const operation=(async ()=>{
      const store=await caches.open(storageName());
      const response=await fromServer(url);
      const current=item(url);
      if (!current || version(current)!==version(m) || (!explicit && excluded.has(url))) return;
      await store.put(requestKey(m),response);
      if (explicit) { excluded.delete(url); persistExclusions(); }
      saved.add(url);
      // Discard superseded versions only after the replacement has been saved.
      for (const req of await store.keys()) {
        const u=new URL(req.url);
        if (u.pathname===url && u.searchParams.get("revision")!==version(m)) await store.delete(req);
      }
    })();
    active.set(url,operation);
    try { await operation; } finally { active.delete(url); }
  }
  function redraw() {
    renderModules();
    renderSubjects();
  }
  async function toggle(url) {
    if (!canUse() || active.has(url) || busy) return;
    const m=item(url);
    if (!m) return;
    document.getElementById("save-progress").textContent="";
    try {
      if (saved.has(url)) {
        const store=await caches.open(storageName());
        await store.delete(requestKey(m));
        saved.delete(url);
        excluded.add(url);
        persistExclusions();
      } else await save(m,true);
    } catch { toast("Could not update this file. Check your connection and free space.",true); }
    redraw();
  }
  async function saveAll(explicit=false) {
    if (!canUse() || !navigator.onLine || !("caches" in window) || busy) return;
    const missing=cache.modules.filter(m=>!isHiddenCourse(m.course_code) && !saved.has(path(m)) && (explicit || !excluded.has(path(m))));
    if (!missing.length) return;
    busy=true;
    planner.storage();
    const status=document.getElementById("save-progress");
    let failed=0;
    try {
      for (const [i,m] of missing.entries()) {
        if (!canUse() || !navigator.onLine) { failed+=missing.length-i; break; }
        status.textContent="Saving "+(i+1)+" of "+missing.length+" · "+m.title;
        try { await save(m,explicit); }
        catch { failed++; }
        planner.storage();
      }
    } finally {
      busy=false;
      status.textContent=failed?failed+(failed===1?" file":" files")+" not saved. Check your connection and free space.":"";
      redraw();
    }
  }
  return {init,refresh,read,path,toggle,saveAll,saved,get busy(){return busy;}};
})();
