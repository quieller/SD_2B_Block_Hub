// The private uploader key is displayed once and never written to the account cache.
const ilearn = (() => {
  const el = id => document.getElementById("ilearn-"+id);
  let busy=false, shownBlock;
  function clearKey() {
    el("key").value="";
    el("key").type="password";
    el("reveal").textContent="Show key";
    el("setup").hidden=true;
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
      clearKey();
      dismissClassAlert();
      for (const id of ["deadline-list","month-grid","hub-results"]) document.getElementById(id).replaceChildren();
      shownBlock=block?.id;
      el("feedback").textContent="";
      currentFilter="all";
      for (const b of document.querySelectorAll("[data-filter]")) {
        b.classList.toggle("active",b.dataset.filter==="all");
        b.setAttribute("aria-pressed",String(b.dataset.filter==="all"));
      }
    }
    el("status").textContent=active ?
      "Connected · Last update "+new Date(block.updated_at).toLocaleString() :
      block ? "Joined · Waiting for the first upload from the block scraper." :
      "Optional. Join with a code from your classmate, or connect one Windows scraper for your block.";
    el("join").hidden=!!block;
    el("leave").hidden=!block || block.owner;
    el("owner").hidden=!block?.owner;
    const code=block?.code || "";
    el("share").value=code ? code.slice(0,5)+"-"+code.slice(5) : "";
    el("origin").textContent=location.origin;
  }
  const prompts={
    create:"Create a shared feed? Only upload class posts you can share with everyone who joins.",
    delete:"Delete the feed for everyone and revoke the scraper key? This cannot be undone.",
    rotate:"Replace the join code? Existing members will keep access.",
    rekey:"Replace the private key? The current scraper will stop until you give it the new key.",
    leave:"Leave this block and remove its posts from this device?"
  };
  async function change(action) {
    const feedback=el("feedback");
    if (busy || !ownerId || ownerId!==getCachedUser()?.id) return;
    if (!navigator.onLine) { feedback.textContent="Connect to the internet and try again."; return; }
    if (isSyncing) { feedback.textContent="Sync in progress. Try again in a moment."; return; }
    if (prompts[action] && !confirm(prompts[action])) return;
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
      cache.tasks=data.tasks;
      cache.class_reminders=data.class_reminders;
      guardIlearn(cache);
      el("code").value="";
      const saved=saveLocal();
      renderAll();
      if (data.upload_key) {
        clearKey();
        el("key").value=data.upload_key;
        el("setup").hidden=false;
      }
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
    for (const b of document.querySelectorAll("[data-block-action]")) b.onclick=()=>change(b.dataset.blockAction);
    el("done").onclick=clearKey;
    el("reveal").onclick=()=>{
      const reveal=el("key").type==="password";
      el("key").type=reveal?"text":"password";
      el("reveal").textContent=reveal?"Hide key":"Show key";
      if (reveal) el("key").select();
    };
    el("copy").onclick=async()=>{
      try {
        await navigator.clipboard.writeText(el("share").value);
        el("feedback").textContent="Block code copied.";
      } catch {
        el("share").select();
        el("feedback").textContent="Select Copy to share your block code.";
      }
    };
    window.addEventListener("pagehide",clearKey);
  }
  return {init,render,get busy(){return busy;}};
})();
