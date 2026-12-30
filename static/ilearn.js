const ilearn = (() => {
  const el = id => document.getElementById("ilearn-"+id);
  let busy=false, shownBlock;
  function emptyHint() {
    if (!cache.ilearn_block) return "Join your block in Profile to see its subjects.";
    if (canManage() && !cache.ilearn_block.paused) return "Add a subject to your block. No scraper needed.";
    return "Your block admin can add subjects without iLearnU.";
  }
  function render() {
    const block=cache.ilearn_block;
    const active=hasIlearnFeed();
    for (const row of document.querySelectorAll("[data-ilearn-only]")) row.hidden=!active;
    document.getElementById("fixed-heading").hidden=active;
    document.getElementById("search-help").textContent=active ?
      "Find a subject, quiz, note, class, deadline or update." : "Find a subject, quiz, note or class.";
    document.getElementById("hub-search").setAttribute("aria-label",document.getElementById("search-help").textContent);
    if (shownBlock!==block?.id) {
      if (shownBlock) {
        selectedSubjectCode=null;
        subjectOrigin=null;
        if (currentTab==="subjects") document.getElementById("page-title").textContent=TAB_TITLES.subjects;
      }
      dismissClassAlert();
      inboxMessages=inboxMessages.filter(m=>!m.block_id || m.block_id===block?.id);
      try { localStorage.setItem(accountKey("hub_inbox_blocks_v1"),JSON.stringify(inboxMessages)); } catch {}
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
      block ? name+" · "+(cache.subjects.length || "No")+" subject"+(cache.subjects.length===1?"":"s")+" · iLearnU optional" :
      "Enter your block code to see your subjects and timetable. iLearnU is optional.";
    el("join").hidden=!!block;
    el("leave").hidden=!block;
    el("operator").hidden=!block || block.paused || block.admin || canManage();
    if (el("operator").hidden) {
      el("operator").open=false;
      el("private").value="";
    }
  }
  async function change(action,privateClaim=false) {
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
          code:action==="join" ? el(privateClaim?"private":"code").value : undefined})
      });
      if (ownerId!==getCachedUser()?.id) return;
      if (!res.ok || data?.owner_id!==ownerId) {
        feedback.textContent=data?.error || "This server does not support iLearnU blocks.";
        return;
      }
      cache.ilearn_block=data.ilearn_block;
      cache.block_changed_at=data.synced_at;
      if (isBlockAdmin && !data.ilearn_block?.admin) clearManagement();
      cache.subjects=data.subjects||[];
      cache.schedule=data.schedule||[];
      cache.quizzes=[];
      cache.modules=[];
      cache.tasks=data.tasks;
      syncAgain=true;
      cache.class_reminders=data.class_reminders;
      guardIlearn(cache);
      el("code").value="";
      el("private").value="";
      if (data.ilearn_block?.admin && !isBlockAdmin) toast("Block admin activated.");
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
    document.getElementById("manage-subjects").onclick=()=>{
      showTab("profile");
      showProfileView(true);
      document.getElementById("blocks-admin")?.dispatchEvent(new Event("edit-subjects"));
    };
    el("join").onsubmit=e=>{ e.preventDefault(); change("join"); };
    el("claim").onsubmit=e=>{ e.preventDefault(); change("join",true); };
    el("leave").onclick=()=>change("leave");
  }
  return {init,render,emptyHint,get busy(){return busy;}};
})();
