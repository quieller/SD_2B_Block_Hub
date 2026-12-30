// Keep a single per-account snapshot. A pending edit survives a reload, including
// changing a completed task back to pending while there is no connection.
function createTracker() {
  const taskStateKey = accountKey("sd2b_tracker_v2");
  const completedTaskIds = new Set();
  const taskChanges = new Map();
  const taskStates = new Map();
  const TASK_LABELS = {pending:"Pending", prepared:"Prepared", done:"Done", submitted:"Submitted"};
  const taskLabel = id => TASK_LABELS[taskStates.get(id)] || "Pending";
  let taskRevision = 0, flushingTasks, stored=true;

  function applyTaskState(id, state) {
    if (state === "pending") taskStates.delete(id);
    else taskStates.set(id,state);
    if (state === "submitted" || state === "done") completedTaskIds.add(id);
    else completedTaskIds.delete(id);
  }

  function restoreTracker() {
    taskStates.clear();
    completedTaskIds.clear();
    taskChanges.clear();
    const snapshot = readJson(taskStateKey, null);
    if (snapshot && Array.isArray(snapshot.states) && Array.isArray(snapshot.queue)) {
      for (const pair of snapshot.states) {
        if (Array.isArray(pair) && Object.hasOwn(TASK_LABELS,pair[1])) applyTaskState(...pair);
      }
      for (const pair of snapshot.queue) {
        if (Array.isArray(pair) && Object.hasOwn(TASK_LABELS,pair[1])) taskChanges.set(...pair);
      }
    } else if (ownerId) {
      // Preserve pre-upgrade offline work. A check mark carries no receipt.
      const legacy = name => {
        const value = readJson(accountKey(name), []);
        return Array.isArray(value) ? value : [];
      };
      for (const id of legacy("sd2b_done_tasks_v1")) applyTaskState(id,"done");
      for (const id of legacy("sd2b_prepared")) taskChanges.set(id,"prepared");
      for (const entry of legacy("sd2b_task_changes")) {
        if (Array.isArray(entry)) taskChanges.set(entry[0],entry[1]?"done":"pending");
      }
    }
    taskChanges.forEach((state,id)=>applyTaskState(id,state));
  }
  restoreTracker();

  function persistTracker() {
    if (!ownerId || ownerId !== getCachedUser()?.id) return false;
    try {
      localStorage.setItem(taskStateKey, JSON.stringify({states:[...taskStates],queue:[...taskChanges]}));
      stored=true;
      return true;
    } catch {
      stored=false;
      toast("Could not save task progress on this device. Check free space.",true);
      return false;
    }
  }

  function mergeTaskStates(states, rev) {
    if (rev !== taskRevision || !states || typeof states !== "object") return;
    taskStates.clear();
    completedTaskIds.clear();
    for (const [id,state] of Object.entries(states)) {
      if (Object.hasOwn(TASK_LABELS,state)) applyTaskState(id,state);
    }
    taskChanges.forEach((state,id)=>applyTaskState(id,state));
    persistTracker();
  }

  function flushTasks() {
    if (flushingTasks) return flushingTasks;
    if (!navigator.onLine || !ownerId || !taskChanges.size) return;
    flushingTasks = (async () => {
      while (taskChanges.size && getCachedUser()?.id === ownerId) {
        const [external_id,state] = taskChanges.entries().next().value;
        const {res,data:ack} = await fetchJson("/api/tasks/completed", {
          method:"POST", headers:{"Content-Type":"application/json"},
          body:JSON.stringify({external_id,state,owner_id:ownerId})
        });
        if (!res.ok || !ack) break;
        if (ack.external_id !== external_id || ack.state !== state || ack.owner_id !== ownerId) break;
        // Don't acknowledge an edit that arrived after the POST started.
        if (taskChanges.get(external_id) === state) {
          taskChanges.delete(external_id);
          persistTracker();
        }
      }
    })().catch(() => { /* Explicit pending count stays visible until a successful retry. */ })
      .finally(() => { flushingTasks=null; updateStatus(); });
    updateStatus();
    return flushingTasks;
  }

  function setTaskState(id,state) {
    if (!id || !ownerId || !Object.hasOwn(TASK_LABELS,state) || ownerId !== getCachedUser()?.id) return;
    taskRevision++;
    applyTaskState(id,state);
    taskChanges.set(id,state);
    persistTracker();
    renderTasks();
    renderSubjects();
    renderSchedule();
    updateStatus();
    flushTasks();
  }

  function badge(task) {
    const done=completedTaskIds.has(task.external_id);
    const label=done?"Mark as open":"Mark as done";
    return `<button type="button" class="pill pill-task task-badge" data-task-toggle="${escapeHtml(task.external_id)}"
      aria-pressed="${done}" aria-label="${label} · ${escapeHtml(task.title)}" title="Hold to ${label.toLowerCase()}">${done?"✓ Done":"Task"}</button>`;
  }

  function bindHold() {
    const selector="[data-task-card],[data-task-link],[data-task-toggle]";
    let held=null, suppress=null;
    function target(element) {
      const row=element.closest(selector);
      if (!row) return null;
      // Keep links, subject shortcuts, copy and Read more available.
      const control=element.closest("a,button,input,select,textarea");
      if (control && control!==row) return null;
      return row;
    }
    function cancel() {
      if (!held) return;
      clearTimeout(held.timer);
      held.row.classList.remove("holding");
      held=null;
    }
    function toggle(id,button) {
      const task=cache.tasks.find(t=>t.external_id===id);
      if (!task || task.kind==="announcement") return;
      const done=!completedTaskIds.has(id);
      const scope=button?.closest("#tasks-list,#subject-detail,#deadline-list");
      setTaskState(id,done?"done":"pending");
      if (stored) toast(done?"Marked done. Hold again to undo.":"Task reopened.");
      if (scope) {
        const next=Array.from(scope.querySelectorAll("[data-task-toggle]")).find(b=>b.dataset.taskToggle===id);
        (next || document.getElementById("hide-done-btn"))?.focus({preventScroll:true});
      }
    }
    document.addEventListener("pointerdown",e=>{
      cancel();
      suppress=null;
      if (!e.isPrimary || e.button!==0) return;
      const row=target(e.target);
      if (!row) return;
      const id=row.dataset.taskToggle || row.dataset.taskLink || row.dataset.postId;
      const press=held={row,id,x:e.clientX,y:e.clientY,pointer:e.pointerId};
      row.classList.add("holding");
      press.timer=setTimeout(()=>{
        if (held!==press || !row.isConnected || document.hidden) return cancel();
        cancel();
        // Re-rendering may move a different button under the released finger.
        suppress={pointer:e.pointerId,x:press.x,y:press.y};
        toggle(id);
      },520);
    },{passive:true});
    document.addEventListener("pointermove",e=>{
      if (held && (e.pointerId!==held.pointer || Math.hypot(e.clientX-held.x,e.clientY-held.y)>10)) cancel();
    },{passive:true});
    for (const event of ["pointerup","pointercancel","scroll","visibilitychange"])
      document.addEventListener(event,cancel,{capture:true,passive:true});
    window.addEventListener("blur",cancel);
    document.addEventListener("contextmenu",e=>{ if (target(e.target) && e.pointerType!=="mouse") e.preventDefault(); });
    document.addEventListener("click",e=>{
      if (suppress && e.detail && (e.pointerId===suppress.pointer || Math.hypot(e.clientX-suppress.x,e.clientY-suppress.y)<24)) {
        suppress=null;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      const button=e.target.closest("[data-task-toggle]");
      if (!button) return;
      // Keyboard and assistive technology can activate the badge directly.
      if (e.detail===0) toggle(button.dataset.taskToggle,button);
      else toast(button.getAttribute("aria-pressed")==="true"?"Hold to reopen this task.":"Hold a task to mark it done.");
    },true);
  }
  return {
    taskChanges, completedTaskIds, taskLabel, badge, bindHold, setTaskState, mergeTaskStates, flushTasks,
    get sending(){return !!flushingTasks;}, get stored(){return stored;},
    storageKey:taskStateKey, get revision(){return taskRevision;},
    reload(){ taskRevision++; restoreTracker(); }
  };
}

// Use complete per-quiz totals, even after a run drops off the public recent list.
// Include locally queued attempts once while waiting for the next server snapshot.
function personalProgress() {
  const totals = new Map((cache.progress || []).map(row => [row.quiz_id,{...row}]));
  const attempts = cache.progress ? outbox.attempts : cache.attempts;
  for (const a of attempts || []) {
    if (!ownerId || a.user_id !== ownerId) continue;
    const row = totals.get(a.quiz_id) || {quiz_id:a.quiz_id,runs:0,score:0,total:0,last_played:""};
    row.runs++;
    row.best = Math.max(row.best || 0,Number(a.score)||0);
    row.score += Number(a.score)||0;
    row.total += Number(a.total)||0;
    if (row.last_played < a.submitted_at) row.last_played=a.submitted_at;
    totals.set(a.quiz_id,row);
  }
  return [...totals.values()].sort((a,b)=>b.last_played.localeCompare(a.last_played));
}
