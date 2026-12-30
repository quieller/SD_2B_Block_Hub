const ilearn = (() => {
  const el = id => document.getElementById("ilearn-"+id);
  let busy=false, shownBlock;
  function render() {
    const block=cache.ilearn_block;
    const active=hasIlearnFeed();
    for (const row of document.querySelectorAll("[data-ilearn-only]")) row.hidden=!active;
    document.getElementById("fixed-heading").hidden=active;
    document.getElementById("search-help").textContent=active ?
      "Find a subject, quiz, note, class, deadline or update." : "Find a subject, quiz, note or class.";
    document.getElementById("hub-search").setAttribute("aria-label",document.getElementById("search-help").textContent);
    if (shownBlock!==block?.id) {
      dismissClassAlert();
      inboxMessages=inboxMessages.filter(m=>!m.block_id || m.block_id===block?.id);
      try { localStorage.setItem(accountKey("hub_inbox"),JSON.stringify(inboxMessages)); } catch {}
      renderAdminMessagesBar();
      for (const id of ["deadline-list","month-grid","hub-results"]) document.getElementById(id).replaceChildren();
      shownBlock=block?.id;
      el("feedback").textContent="";
      currentFilter="all";
      for (const b of document.querySelectorAll("[data-filter]")) {
        b.classList.toggle("active",b.dataset.filter==="all");
        b.setAttribute("aria-pressed",String(b.dataset.filter==="all"));
      }
    }
    const name=block?.name || "Your block";
    el("status").textContent=active ?
      name+" · Last update "+new Date(block.updated_at).toLocaleString() :
      block?.paused ? name+" · The administrator paused this feed." :
      block ? name+" · Waiting for the first upload." :
      "Optional. Enter the code your classmate shared to see your block’s tasks and announcements.";
    el("join").hidden=!!block;
    el("leave").hidden=!block;
  }
  async function change(action) {
    const feedback=el("feedback");
    if (busy || !ownerId || ownerId!==getCachedUser()?.id) return;
    if (!navigator.onLine) { feedback.textContent="Connect to the internet and try again."; return; }
    if (isSyncing) { feedback.textContent="Sync in progress. Try again in a moment."; return; }
    if (action==="leave" && !confirm(isBlockAdmin ?
      "Leave this block, give up block admin access and disconnect its scraper?" :
      "Leave this block and remove its posts from this device?")) return;
    busy=true;
    feedback.textContent="Connecting…";
    try {
      const {res,data}=await fetchJson("/api/ilearn/block",{
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,owner_id:ownerId,block_id:cache.ilearn_block?.id,
          code:action==="join" ? el("code").value : undefined})
      });
      if (ownerId!==getCachedUser()?.id) return;
      if (!res.ok || data?.owner_id!==ownerId) {
        feedback.textContent=data?.error || "This server does not support iLearnU blocks.";
        return;
      }
      cache.ilearn_block=data.ilearn_block;
      if (isBlockAdmin && !data.ilearn_block?.admin) clearManagement();
      cache.tasks=data.tasks;
      cache.class_reminders=data.class_reminders;
      guardIlearn(cache);
      el("code").value="";
      const saved=saveLocal();
      renderAll();
      if (!saved && !cache.ilearn_block) {
        // A failed cache write must not bring a departed block back on offline reload.
        localStorage.removeItem(accountKey(STATE_KEY));
      }
      feedback.textContent=saved ? "" : "Could not update offline storage. Check free space.";
    } catch {
      feedback.textContent="Could not confirm the change. Sync before trying again.";
    } finally {
      busy=false;
      if (syncAgain) { syncAgain=false; syncNow(); }
    }
  }
  function init() {
    el("join").onsubmit=e=>{ e.preventDefault(); change("join"); };
    el("leave").onclick=()=>change("leave");
  }
  return {init,render,get busy(){return busy;}};
})();
