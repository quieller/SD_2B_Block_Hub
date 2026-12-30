// Run before app.js creates the website's account-scoped caches. The old Notes
// WebView could still contain a different user even after native sign-out.
(() => {
  const data = window.androidTools;
  const done = "2byte_android_migrated";
  const id = data.user?.id;
  window.androidTools = {scale:data.scale,font:data.font,migrated:!!localStorage.getItem(done)};
  if (window.androidTools.migrated) return;
  const set = (key,value) => localStorage.setItem(key,JSON.stringify(value));
  const read = key => JSON.parse(localStorage.getItem(key) || "{}");
  try {
    localStorage.setItem("sd2b_theme",data.dark ? "dark" : "light");
    localStorage.setItem("sd2b_arcade_sounds",String(data.sound));
    if (!id) {
      for (const key of ["sd2b_user","sd2b_member_id","sd2b_name"]) localStorage.removeItem(key);
    } else {
      set("sd2b_user",data.user);
      localStorage.setItem("sd2b_member_id",id);
      localStorage.setItem("sd2b_name",data.user.display_name);
      const key = name => "sd2b_"+name+"_v2_"+id;
      const sync = JSON.parse(data.sync || "{}");
      const previous = read(key("data"));
      if (sync.owner_id === id && (!previous.synced_at || previous.synced_at < sync.synced_at)) {
        set(key("data"),sync);
      }
      const tracker = read(key("tracker"));
      const changes = Object.entries(JSON.parse(data.changes));
      const latest = read(key("data"));
      const states = new Map([...Object.entries(latest.task_states || {}),...(tracker.states || [])]);
      const queue = new Map(tracker.queue || []);
      for (const [task,state] of changes) {
        states.set(task,state);
        queue.set(task,state);
      }
      set(key("tracker"),{states:[...states],queue:[...queue]});
      const outbox = read(key("outbox"));
      outbox.attempts ??= [];
      outbox.quizzes ??= [];
      for (const run of Object.values(JSON.parse(data.runs))) {
        if (!outbox.attempts.some(a=>a.client_attempt_id===run.client_attempt_id)) outbox.attempts.push(run);
      }
      set(key("outbox"),outbox);
      if (data.decks) {
        const decks = read(key("flashcards"));
        const saved = JSON.parse(data.decks);
        for (const q of read(key("data")).quizzes || []) {
          if (saved[q.id] && saved[q.id].revision === q.updated_at) decks[q.id] = saved[q.id];
        }
        set(key("flashcards"),decks);
      }
    }
    localStorage.setItem(done,"1");
    window.androidTools.migrated = true;
  } catch (error) {
    console.warn("Could not import previous Android data",error);
  }
})();
