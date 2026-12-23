const STATE_KEY = "sd2b_data_v2";
const OUTBOX_KEY = "sd2b_outbox_v2";
const NAME_KEY = "sd2b_name";
const MEMBER_ID_KEY = "sd2b_member_id";
const USER_KEY = "sd2b_user";
const DISMISSED_MSGS_KEY = "sd2b_dismissed_msgs";
const THEME_KEY = "sd2b_theme";

const TAB_TITLES = {
  home: "Updates",
  subjects: "Subjects",
  schedule: "Schedule",
  modules: "Modules",
  quizzes: "Quizzes",
  "quiz-create": "Create Quiz",
  profile: "Profile",
};

const DAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const DAY_LABELS = {
  MON: "Monday",
  MONDAY: "Monday",
  TUE: "Tuesday",
  TUES: "Tuesday",
  TUESDAY: "Tuesday",
  WED: "Wednesday",
  WEDNESDAY: "Wednesday",
  THU: "Thursday",
  THUR: "Thursday",
  THURS: "Thursday",
  THURSDAY: "Thursday",
  FRI: "Friday",
  FRIDAY: "Friday",
  SAT: "Saturday",
  SATURDAY: "Saturday",
  SUN: "Sunday",
  SUNDAY: "Sunday",
};

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

const compactScreen = window.matchMedia("(max-width: 759px)");
const ownerId = getCachedUser()?.id || "";
const accountKey = (key) => key + "_" + ownerId;
let cache = readJson(accountKey(STATE_KEY), {
  synced_at: null,
  tasks: [],
  schedule: [],
  modules: [],
  quizzes: [],
  attempts: [],
});
let outbox = readJson(accountKey(OUTBOX_KEY), { attempts: [], quizzes: [] });
outbox.notes ??= [];
const draftKey = accountKey("sd2b_draft");
const savedDraft = readJson(draftKey, {});
let draftQuestions = savedDraft.questions || [];
let activeQuiz = null;
let currentFilter = "all";
let hideDoneTasks = false;
let hideOverdueTasks = false;
const CLASS_NOTIFIED_KEY = accountKey("sd2b_class_notified_v1");
const tracker = createTracker();
const {taskChanges, completedTaskIds, setTaskState, taskLabel, flushTasks} = tracker;
const parseDueDate = campus.parse;

function getDueBadge(t) {
  const kind = String(t.kind || "task").toLowerCase();
  if (kind === "announcement" || !t.due_at) return null;
  const due = parseDueDate(t.due_at);
  if (!due) return null;
  const diffMs = due.getTime() - Date.now();
  const diffMins = Math.round(diffMs / 60000);
  const diffHours = diffMs / 3600000;
  if (diffMs < 0) return { label: "Overdue", cls: "pill-due-overdue", isOverdue: true };
  if (diffMins < 60) return { label: `Due in ${Math.max(1, diffMins)}m`, cls: "pill-due-urgent", isOverdue: false };
  if (diffHours < 24) return { label: `Due in ${Math.ceil(diffHours)}h`, cls: "pill-due-urgent", isOverdue: false };
  if (campus.key(due) === campus.key()+1) return { label: "Due tomorrow", cls: "pill-due-soon", isOverdue: false };
  return null;
}

function _parseTimeToMinutes(str) {
  const m = String(str || "").trim().toUpperCase().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (!m) return 9999;
  let h = Number(m[1]) % 12;
  if (m[3] === "PM") h += 12;
  return h * 60 + Number(m[2]);
}

function renderToday(laterClasses = []) {
  const clock = document.getElementById("home-date");
  clock.textContent = campus.date(campus.key(),{weekday:"long", month:"long", day:"numeric"})+" · PHT";
  const other = (cache.tasks || []).filter(t => t.kind !== "announcement" &&
    !isHiddenCourse(t.course_code) && !completedTaskIds.has(t.external_id));
  const deadlines = other
    .map(t => ({ ...t, due: parseDueDate(t.due_at) }))
    .filter(t => t.due && t.due.getTime() >= Date.now())
    .sort((a, b) => a.due - b.due);
  const rows = laterClasses.map(s => `<li><button type="button" data-open-subject="${escapeHtml(getSubjectCode(s.course_code))}"><b>${escapeHtml(s.course_code)}</b> ${escapeHtml(s.start_time)}–${escapeHtml(s.end_time)}<span class="class-room">${escapeHtml(s.room || "TBA")}</span></button></li>`);
  const tasks = deadlines.slice(0, 3).map(t => {
    const date = campus.format(t.due, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    return `<li><button type="button" data-task-link="${escapeHtml(t.external_id)}"><b>${escapeHtml(date)}</b> ${copyHtml(t.title)}</button></li>`;
  });
  const overdue = other.filter(t=>getDueBadge(t)?.isOverdue).length;
  const undated = other.filter(t=>!parseDueDate(t.due_at)).length;
  const todayCount = deadlines.filter(t => campus.key(t.due) === campus.key()).length;
  const next = todayCount ? todayCount+" due today" : deadlines.length && deadlines.length+" upcoming";
  const highlights = [next, overdue && overdue+" overdue", undated && undated+" undated"].filter(Boolean);
  document.getElementById("today-summary").textContent = highlights.join(" · ") || (laterClasses.length ? "Later today" : "No open tasks");
  const reminders = [overdue && overdue+" overdue",undated && undated+" without a due date"].filter(Boolean);
  const summary = reminders.length ? '<button type="button" class="work-link" data-work-list>'+reminders.join(" · ")+'</button>' : "";
  document.getElementById("today-strip").innerHTML = `
    ${rows.length ? '<div><strong>Later today</strong><ul>'+rows.join("")+'</ul></div>' : ""}
    <div><strong>Next deadlines</strong><ul>${tasks.join("") || "<li>No upcoming deadlines.</li>"}</ul>${summary}</div>`;
}

function renderNextClassBanner() {
  const banner = document.getElementById("next-class-banner");
  if (!banner) return;
  const list = (cache.schedule || []).filter((s) => !isHiddenCourse(s.course_code));
  if (!list.length) {
    renderToday();
    banner.classList.add("hidden");
    return;
  }
  const todayKey = DAY_NAMES[campus.weekday(campus.key())];
  const nowMins = campus.minute();
  const todays = list
    .filter((s) => String(s.day_of_week || "").trim().toUpperCase().startsWith(todayKey))
    .map((s) => ({
      ...s,
      startMins: _parseTimeToMinutes(s.start_time),
      endMins: _parseTimeToMinutes(s.end_time),
    }))
    .sort((a, b) => a.startMins - b.startMins);

  const current = todays.find((s) => nowMins >= s.startMins && nowMins < s.endMins);
  const next = todays.find((s) => s.startMins > nowMins);

  banner.classList.remove("hidden");
  banner.classList.toggle("is-live",Boolean(current));
  const lesson=current||next;
  renderToday(todays.filter(s=>s!==lesson && s.startMins>nowMins));
  if (lesson) {
    const diff = lesson.startMins-nowMins;
    const room = lesson.room==="OL" ? "Online" : lesson.room || "Room TBA";
    const minutes = current ? lesson.endMins-nowMins : diff;
    const countdown = minutes < 60 ? minutes+" min" : Math.floor(minutes/60)+"h"+(minutes%60?" "+minutes%60+"m":"");
    const subject = getSubjectCode(lesson.course_code);
    const title = lesson.course_name || getSubjectName((cache.tasks||[]).find(t=>getSubjectCode(t.course_code)===subject)?.course_code) || (lesson.room==="OL"?"Online class":"Class in "+(lesson.room || "person"));
    banner.innerHTML=`<button type="button" class="lesson" data-open-subject="${escapeHtml(subject)}">
      <span class="lesson-head"><b>${current?"In class":"Up next"} · ${escapeHtml(subject)}</b>
      <span>${current?countdown+" left":"In "+countdown}</span></span>
      <strong>${copyHtml(title || lesson.course_code)}</strong>
      <span class="lesson-meta">${escapeHtml([lesson.start_time+" – "+lesson.end_time,room,lesson.professor_name].filter(Boolean).join(" · "))}</span>
    </button>`;
    if (current) return;
    const roomLabel=room;
    // In-app alert when a class is 15 minutes or less away (deduplicated per day)
    if (diff >= 1 && diff <= 15) {
      const dateStr = campus.token(campus.key());
      const notifyKey = `${dateStr}|${next.course_code}|${next.start_time}`;
      let seen = {};
      try {
        seen = JSON.parse(localStorage.getItem(CLASS_NOTIFIED_KEY) || "{}");
      } catch (_) {}
      if (!seen[notifyKey]) {
        seen[notifyKey] = true;
        try {
          localStorage.setItem(CLASS_NOTIFIED_KEY, JSON.stringify(seen));
        } catch (_) {}
        playNotifyAlert();
        toast(`Class in ${diff}m: ${next.course_code} (${roomLabel})`);
      }
    }
    return;
  }

  banner.innerHTML = '<div class="day-finished">'+(todays.length?'No more classes today':'No classes today')+'</div>';
}
let selectedSubjectCode = null;
let subjectSubTab = "all";
let isSyncing = false;
let syncFailed = false;
let toastTimer = null;
let toastHideTimer = null;
const cachedModuleUrls = library.saved;
function moduleLink(url) {
  return escapeHtml(url);
}
let isAdmin = false;
async function loadManagement() {
  const slot = document.getElementById("management-slot");
  const panel = await fetch("/api/admin/panel");
  if (!panel.ok) return;
  const html = await panel.text();
  if (typeof bindManagement === "undefined") await new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/api/admin/panel.js";
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  if (!navigator.onLine || getCachedUser()?.id !== ownerId) return;
  isAdmin = true;
  slot.innerHTML = html;
  slot.classList.remove("hidden");
  bindManagement();
  await fetchAdminStats();
  renderAll();
  fetchPresence();
}

function clearManagement() {
  isAdmin = false;
  adminStats = null;
  onlineUsers = [];
  const slot = document.getElementById("management-slot");
  slot.replaceChildren();
  slot.classList.add("hidden");
  renderOnlineNow();
}
let adminStats = null;
let deferredInstallPrompt = null;
let leaderboardData = [];
let leaderboardQuizFilter = "";
let lanJoinUrl = "";
let arenaCode = null;
let arenaRoom = null;
let arenaPollTimer = null;
let arenaTickTimer = null;
let soloState = null;
let quizFolderCourse = null;
let quizFolderModule = null;
let arenaPickerCourse = "ALL";
let arenaPickerQuery = "";
let inboxMessages = readJson(accountKey("hub_inbox"), []);
let currentTab = "home";
let onlineUsers = [];
let presenceTimer = null;

const arcadeAudio = (() => {
  const key = "sd2b_arcade_sounds";
  const masterGain = 1.3;
  let enabled = readJson(key, true);
  let context = null;
  const cues = {
    correct: { notes: [523, 659], spacing: 0.085, duration: 0.19, peak: 0.055 },
    wrong: { notes: [155], wave: "triangle", duration: 0.16, peak: 0.05 },
    celebrate: { notes: [523, 659, 784], spacing: 0.025, duration: 0.3, peak: 0.032 },
    tap: { notes: [420], duration: 0.055, peak: 0.035 },
  };

  // Unlock during the gesture, before waiting for a server response on mobile.
  async function prepare() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!enabled || !Audio || document.hidden || (currentTab !== "quizzes" && !soloState?.practice)) return;
    try {
      if (!context || context.state === "closed") context = new Audio();
      const ctx = context;
      if (ctx.state !== "running") {
        const requested = performance.now();
        await ctx.resume();
        // Don't replay old cues if the browser deferred audio until a later gesture.
        if (performance.now() - requested > 250 || document.hidden || (currentTab !== "quizzes" && !soloState?.practice)) return;
      }
      if (ctx === context && ctx.state === "running") return ctx;
    } catch (_) {}
  }

  async function play(name) {
    const ctx = await prepare();
    if (!ctx) return;
    const { notes, spacing = 0, duration, peak, wave = "sine" } = cues[name];
    try {
      const now = ctx.currentTime;
      notes.forEach((frequency, index) => {
        const start = now + index * spacing;
        const tone = ctx.createOscillator();
        const volume = ctx.createGain();
        tone.type = wave;
        tone.frequency.value = frequency;
        volume.gain.setValueAtTime(0, start);
        volume.gain.linearRampToValueAtTime(peak * masterGain, start + 0.008);
        volume.gain.exponentialRampToValueAtTime(0.0001, start + duration);
        tone.connect(volume);
        volume.connect(ctx.destination);
        tone.start(start);
        tone.stop(start + duration);
      });
    } catch (_) {} // Audio is optional. Gameplay must still work without it.
  }

  function answer(correct, streak) {
    if (!correct) return play("wrong");
    play(streak > 0 && streak % 3 === 0 ? "celebrate" : "correct");
  }

  function close() {
    if (context) context.close().catch(() => {});
    context = null;
  }

  function bindToggle() {
    const button = document.getElementById("arcade-sound");
    if (!button) return;
    function update() {
      button.setAttribute("aria-pressed", String(enabled));
      button.title = enabled ? "Mute arcade sounds" : "Enable arcade sounds";
    }
    button.addEventListener("click", () => {
      enabled = !enabled;
      if (!enabled) close();
      try { localStorage.setItem(key, JSON.stringify(enabled)); } catch (_) {}
      update();
    });
    update();
  }

  return { prepare, play, answer, close, bindToggle };
})();

function setQuizFocusLocked(locked) {
  document.body.classList.toggle("quiz-focus-locked", locked);
  if (!locked) arcadeAudio.close();
}

// Clean display copy only. Preserve stored text, identifiers and link targets.
function uiText(value) {
  return String(value ?? "")
    .replace(/[#*0-9]\uFE0F?\u20E3|(?:\p{Extended_Pictographic}\uFE0F|\p{Emoji_Presentation}\uFE0F?)\p{Emoji_Modifier}?(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*/gu, "")
    .trim();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function copyHtml(value) {
  return escapeHtml(uiText(value));
}

function safeHref(url) {
  const s = String(url || "").trim();
  if (!s) return "";
  if (s.startsWith("/")) return s;
  try {
    const parsed = new URL(s);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return parsed.href;
  } catch (_) {}
  return "";
}

function linkifyText(text) {
  const escaped = escapeHtml(text || "");
  return escaped.replace(
    /(https?:\/\/[^\s<]+)/g,
    (match) => `<a href="${match}" target="_blank" rel="noopener noreferrer">${match}</a>`
  );
}

function makeId() {
  if (window.crypto && typeof window.crypto.randomUUID === "function") {
    return window.crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (window.crypto && typeof window.crypto.getRandomValues === "function") {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(Number(bytes))) return "";
  const n = Number(bytes);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatShortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return campus.format(d, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function toast(msg, isError = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  el.textContent = uiText(msg);
  el.className = "toast" + (isError ? " error" : "");
  // Trigger reflow if already shown so re-entering animation feels crisp
  void el.offsetWidth;
  toastTimer = setTimeout(() => {
    el.classList.add("leaving");
    toastHideTimer = setTimeout(() => {
      el.classList.add("hidden");
      el.classList.remove("leaving");
    }, 180);
  }, 3000);
}

function saveLocal() {
  try {
    localStorage.setItem(accountKey(OUTBOX_KEY), JSON.stringify(outbox));
    localStorage.setItem(accountKey(STATE_KEY), JSON.stringify(cache));
    return true;
  } catch (err) {
    toast("Could not save offline. Check your device storage.", true);
    return false;
  }
}

function setSyncingUI(active) {
  ["sync-btn", "header-sync-btn"].forEach((id) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.classList.toggle("is-syncing", active);
    btn.disabled = active;
  });
}

function updateStatus() {
  const el = document.getElementById("status-badge");
  const textEl = document.getElementById("status-text");
  planner.storage();
  const pending = taskChanges.size + (outbox.attempts || []).length + (outbox.quizzes || []).length + outbox.notes.length;

  let label = "Online";
  let stateClass = "online";
  if (!navigator.onLine || syncFailed) {
    label = pending ? `Offline · ${pending} queued` : "Offline";
    stateClass = "offline";
  } else if (isSyncing) {
    label = "Syncing";
    stateClass = "syncing";
  } else if (pending) {
    label = `Online · ${pending} queued`;
    stateClass = "syncing";
  }

  el.className = `badge ${stateClass}`;
  if (textEl) textEl.textContent = label;
  else el.textContent = label;

  const formatted = formatShortTime(cache.synced_at);
  const lastSync = formatted ? `Last synced ${formatted}` : "Waiting for first sync";
  document.getElementById("last-synced").textContent =
    compactScreen.matches && formatted ? `Synced ${formatted}` : lastSync;
  document.getElementById("profile-status").textContent = label;
  document.getElementById("profile-sync-time").textContent = lastSync;
  const profile = document.getElementById("nav-profile");
  profile.dataset.connection = stateClass;
  profile.setAttribute("aria-label", "Profile and settings, "+label);
  const banner = document.getElementById("offline-sync-banner");
  if (banner) {
    if (!navigator.onLine || syncFailed) {
      banner.classList.remove("hidden", "is-pending");
      banner.classList.add("is-offline");
      banner.innerHTML = pending
        ? `<span>Offline · <strong>${pending} item${pending === 1 ? "" : "s"} queued to sync</strong></span>`
        : `<span>You're offline · showing saved data</span>`;
    } else if (pending > 0) {
      banner.classList.remove("hidden", "is-offline");
      banner.classList.add("is-pending");
      banner.innerHTML = `<span><strong>${pending} item${pending === 1 ? "" : "s"} queued to sync</strong></span><button type="button" class="secondary banner-sync-btn" id="banner-sync-now-btn">Sync now</button>`;
    } else {
      banner.classList.add("hidden");
    }
  }
}

function renderProfileStats() {
  const grid = document.getElementById("profile-stats-grid");
  if (!grid) return;
  const mine = personalProgress();
  const completed = mine.reduce((n,row)=>n+row.runs,0);
  const totalScore = mine.reduce((s, a) => s + (Number(a.score) || 0), 0);
  const totalQs = mine.reduce((s, a) => s + (Number(a.total) || 0), 0);
  const avgPct = totalQs > 0 ? Math.round((totalScore / totalQs) * 100) : 0;

  const byCourse = new Map();
  for (const a of mine) {
    const quiz = (cache.quizzes || []).find((q) => q.id === a.quiz_id);
    const code = quiz ? getQuizFolderCode(quiz.course_code) : "SD-2B";
    if (!byCourse.has(code)) byCourse.set(code, { score: 0, total: 0 });
    const entry = byCourse.get(code);
    entry.score += Number(a.score) || 0;
    entry.total += Number(a.total) || 0;
  }
  let strongest = "—";
  let bestPct = -1;
  for (const [code, val] of byCourse.entries()) {
    if (val.total <= 0) continue;
    const pct = Math.round((val.score / val.total) * 100);
    if (pct > bestPct) {
      bestPct = pct;
      strongest = `${code} (${pct}%)`;
    }
  }
  const { streak } = computeDailyStreak((cache.attempts || []).filter(a => a.user_id === ownerId));

  grid.innerHTML = [
    ["Quizzes Done", completed],
    ["Avg Score", `${avgPct}%`],
    ["Strongest", strongest],
    ["Streak", `${streak}d`],
  ]
    .map(
      ([label, value]) => `<div class="profile-stat-tile">
        <div class="profile-stat-val">${escapeHtml(String(value))}</div>
        <div class="profile-stat-lbl">${escapeHtml(label)}</div>
      </div>`
    )
    .join("");
}

function updatePushStatus() {
  const el = document.getElementById("push-status");
  if (!el) return;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    el.textContent = "Push alerts require a supported browser over HTTPS or localhost.";
    return;
  }
  if (Notification.permission === "granted") {
    el.textContent = "Push alerts are enabled on this device.";
  } else if (Notification.permission === "denied") {
    el.textContent = "Notifications are blocked in your browser settings.";
  } else {
    el.textContent = "Receive alerts when new tasks, announcements, or modules are posted.";
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

function playNotifyAlert() {
  try {
    if ("vibrate" in navigator) navigator.vibrate([250, 100, 250]);
  } catch (_) {}
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [660, 880];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.11);
      gain.gain.setValueAtTime(0.001, now + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.16, now + i * 0.11 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.11);
      osc.stop(now + i * 0.11 + 0.2);
    });
    setTimeout(() => ctx.close().catch(() => {}), 600);
  } catch (_) {}
}

async function enablePush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    toast("Push notifications require HTTPS or localhost.", true);
    updatePushStatus();
    return;
  }
  try {
    const perm = await Notification.requestPermission();
    updatePushStatus();
    if (perm !== "granted") {
      toast("Notification permission was not granted.", true);
      return;
    }

    const keyRes = await fetch("/api/push/vapid-key");
    if (!keyRes.ok) throw new Error("Could not fetch VAPID key.");
    const { public_key } = await keyRes.json();
    if (!public_key) throw new Error("Server VAPID key is missing.");

    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      await existing.unsubscribe().catch(() => {});
    }
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(public_key),
    });
    const subJson = typeof sub.toJSON === "function" ? sub.toJSON() : sub;
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: subJson, member_name: localStorage.getItem(NAME_KEY) || "" }),
    });
    if (!res.ok) throw new Error("Failed to save subscription.");
    playNotifyAlert();
    toast("Push alerts enabled.");
  } catch (err) {
    console.warn("Push setup failed:", err);
    toast("Could not enable push alerts.", true);
  }
}

async function syncNow(manual = false) {
  if (!ownerId || ownerId !== getCachedUser()?.id || isSyncing) return;
  if (!navigator.onLine) {
    updateStatus();
    if (manual) toast("Offline — displaying cached data.");
    return;
  }

  isSyncing = true;
  syncFailed = false;
  setSyncingUI(true);
  updateStatus();

  try {
    await flushTasks();
    if ((outbox.attempts || []).length || (outbox.quizzes || []).length || outbox.notes.length) {
      const batchAttempts = [...(outbox.attempts || [])];
      const batchQuizzes = [...(outbox.quizzes || [])];

      const pushRes = await fetch("/api/sync/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner_id: ownerId, attempts: batchAttempts, quizzes: batchQuizzes, notes: outbox.notes }),
      });

      if (pushRes.ok) {
        const pushData = await pushRes.json().catch(() => ({}));
        const ackedAttempts = new Set(pushData.accepted_attempt_ids || []);
        const ackedQuizzes = new Set(pushData.accepted_quiz_ids || []);
        const ackedNotes = new Set(pushData.accepted_note_ids || []);
        outbox = {
          notes: outbox.notes.filter(note => !ackedNotes.has(note.id)),
          attempts: (outbox.attempts || []).filter((a) => !ackedAttempts.has(a.client_attempt_id)),
          quizzes: (outbox.quizzes || []).filter((q) => !ackedQuizzes.has(q.id)),
        };
        saveLocal();
      }
    }

    const trackerVersion = tracker.revision;
    const pullRes = await fetch("/api/sync");
    if (pullRes.status === 401) return checkNameGate();
    syncFailed = !pullRes.ok;
    if (pullRes.ok) {
      const serverData = await pullRes.json();
      if (serverData.owner_id !== ownerId || getCachedUser()?.id !== ownerId) {
        syncFailed=true;
        return checkNameGate();
      }
      tracker.mergeTaskStates(serverData.task_states, trackerVersion);
      const serverQuizIds = new Set((serverData.quizzes || []).map((q) => q.id));
      const pendingQuizzes = (outbox.quizzes || []).filter((q) => !serverQuizIds.has(q.id));
      const serverAttemptIds = new Set((serverData.attempts || []).map((a) => a.client_attempt_id));
      const pendingAttempts = (outbox.attempts || []).filter((a) => !serverAttemptIds.has(a.client_attempt_id));

      cache = {
        ...serverData,
        quizzes: [...pendingQuizzes, ...(serverData.quizzes || [])],
        attempts: [...pendingAttempts, ...(serverData.attempts || [])],
      };
      const cached = saveLocal();
      await library.refresh();
      renderAll();
      library.saveAll();
      if (manual && cached) {
        const pending = taskChanges.size + outbox.attempts.length + outbox.notes.length + outbox.quizzes.length;
        toast(pending ? "Updates loaded. " + pending + " changes still waiting to sync." : "Synced with SD - 2B hub.", pending > 0);
      }
    } else if (manual) {
      toast("Sync failed. Server returned an error.", true);
    }
  } catch (err) {
    syncFailed = true;
    console.warn("Sync skipped:", err);
    if (manual) toast("Unable to reach server. Using cached data.", true);
  } finally {
    isSyncing = false;
    setSyncingUI(false);
    updateStatus();
  }
}

function scrollBehavior() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

// Run after a user action, never as a side effect of rendering a sync snapshot.
const compactMotion = window.matchMedia("(max-width:759px) and (prefers-reduced-motion:no-preference)");
function revealRows(selector) {
  if (!compactMotion.matches || !Element.prototype.animate) return;
  const list = document.querySelector(selector);
  if (!list || list.closest(".hidden, [hidden]")) return;
  // Cap the work and delay even for a full semester of posts.
  for (let i=0; i<Math.min(4,list.children.length); i++) {
    const row = list.children[i];
    row.animate([
      { opacity:0.65, transform:"translateY(6px)" },
      { opacity:1, transform:"translateY(0)" }
    ], {id:"row-entry", duration:155, delay:i*14, easing:"cubic-bezier(.22,1,.36,1)", fill:"backwards"});
  }
}

let tabPresenceTimer;
function showTab(tab) {
  const changed = currentTab !== tab;
  currentTab = tab;
  planner.navigate(tab);
  ["home", "subjects", "schedule", "modules", "quizzes", "quiz-create", "profile"].forEach((t) => {
    const panel = document.getElementById(`tab-${t}`);
    if (!panel) return;
    panel.classList.toggle("hidden", t !== tab);
  });

  if (changed) {
    const lists = {
      home:"#tasks-list", subjects:"#subjects-grid", modules:"#modules-list",
      quizzes:"#quizzes-list", schedule:"#schedule-list"
    };
    if (lists[tab]) revealRows(lists[tab]);
  }

  const navTab = tab === "quiz-create" ? "quizzes" : tab;
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === navTab);
    if (btn.dataset.tab === navTab) btn.setAttribute("aria-current","page");
    else btn.removeAttribute("aria-current");
  });

  const titleEl = document.getElementById("page-title");
  if (titleEl) {
    titleEl.textContent =
      tab === "subjects" && selectedSubjectCode ? selectedSubjectCode : TAB_TITLES[tab] || "SD - 2B";
  }

  if (tab === "profile") {
    updatePushStatus();
    renderProfileStats();
  }
  // Avoid a network request for every intermediate tab during rapid navigation.
  clearTimeout(tabPresenceTimer);
  tabPresenceTimer = setTimeout(sendPresenceHeartbeat, 450);
  window.scrollTo({ top: 0, behavior: changed ? "instant" : scrollBehavior() });
}

function isHiddenCourse(raw) {
  const s = String(raw || "").trim().replace(/^#\d+\s*-\s*/i, "");
  return /^(GEM|PE|PATHFIT)\b/i.test(s);
}

function getSubjectCode(raw) {
  const s = String(raw || "").trim();
  if (!s) return "General";
  // Extract & normalize code like "IT 2206", "IT-2211 (INTEG)" -> "IT 2211", "HCI" -> "IT 2210"
  const stripped = s.replace(/^#\d+\s*-\s*/i, "");
  const base = stripped.replace(/\s*\(.+\)\s*$/, "").trim();
  const m = base.match(/^([A-Za-z]{2,})[-\s]*(\d+[A-Za-z0-9]*)/);
  const code = m ? `${m[1].toUpperCase()} ${m[2].toUpperCase()}` : (base.toUpperCase() || "General");
  if (/^(JAVA|OOP)$/i.test(code)) return "IT 2207";
  if (/^(HCI|PC 2211|IT 2210)\b/i.test(code)) return "IT 2210";
  if (/^(INTEG|IT 2211)\b/i.test(code) || /\bINTEG\b/i.test(stripped)) return "IT 2211";
  return code;
}

function getSubjectName(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/\((.+)\)\s*$/);
  return m ? m[1].trim() : "";
}

function cleanTaskBody(raw) {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (/^(Course\s+\d+|Instructor|Term|Deadline of Submission)\s*\|/i.test(l)) return false;
      if (/^Links:?$/i.test(l)) return false;
      return true;
    });
  return lines.join("\n");
}

// Capture open rows before replacing a list, even if a change arrives
// before the browser delivers the asynchronous details toggle event.
function openPostIds(container) {
  return new Set(Array.from(container.querySelectorAll(".post-row[open]"), row => row.dataset.postId));
}

function renderTaskCard(t, idx, compactSubject, expandedPosts) {
  const kind = String(t.kind || "task").toLowerCase();
  const isAnn = kind === "announcement";
  const isDone = !isAnn && completedTaskIds.has(t.external_id);
  const dueBadge = !isDone ? getDueBadge(t) : null;
  const code = getSubjectCode(t.course_code);
  const due = parseDueDate(t.due_at);
  let note = t.posted_at || "";
  if (due) {
    const format = {month:"short", day:"numeric", hour:"numeric", minute:"2-digit"};
    const year = day => campus.token(day).slice(0,4);
    if (!compactScreen.matches || year(campus.key(due)) !== year(campus.key())) format.year="numeric";
    note = "Due " + campus.format(due,format) + " PHT";
  } else if (t.due_at) {
    note = "Due " + t.due_at;
  }

  const href = safeHref(t.source_url);
  const installed = href && isStandaloneApp();
  const cleaned = uiText(cleanTaskBody(t.body));
  const isLong = !compactScreen.matches && (cleaned.length > 155 || cleaned.split("\n").length > 3);

  const courseLink = !compactSubject ? `<button type="button" class="subject-link-pill" data-open-subject="${escapeHtml(code)}">${escapeHtml(code)}</button>` : "";
  const actions = `
        ${href ? `<a class="inline-link" href="${escapeHtml(href)}" target="${installed ? "_self" : "_blank"}" rel="noopener noreferrer">View original <svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5H4v15h15v-5M11 13 20 4m-7 0h7v7"/></svg></a>` : ""}
        ${installed ? `<button type="button" class="icon-btn copy-source" aria-label="Copy link for browser" title="Copy link for browser"><svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h1"/></svg></button>` : ""}
        ${isAdmin ? `<button type="button" class="admin-delete-btn" data-admin-delete="task" data-id="${escapeHtml(t.external_id)}">Delete</button>` : ""}`;
  const body = `
    ${
      cleaned
        ? `<div class="body-text ${isLong ? "clamped" : ""}">${linkifyText(cleaned)}</div>
           ${isLong ? `<button type="button" class="read-more-btn" aria-expanded="false">Read more</button>` : ""}`
        : ""
    }
    ${isAnn ? "" : `<div class="tracker-row">
      <span>Personal status<small>Doesn’t submit to iLearnU</small></span>
      <select class="task-state" data-task-state="${escapeHtml(t.external_id)}" aria-label="Personal status for ${escapeHtml(t.title)}">
        ${tracker.options(t.external_id)}
      </select>
    </div>`}`;
  if (compactScreen.matches) {
    const state = taskLabel(t.external_id);
    const status = !isAnn && state !== "Pending" ? state : "";
    const subject = compactSubject ? "" : `<span class="post-code">${escapeHtml(code)}</span>`;
    const idKey = String(t.external_id);
    return `<details class="card task-card post-row ${isDone ? "is-done" : ""}" data-post-id="${escapeHtml(idKey)}"
        ${expandedPosts.has(idKey) ? "open" : ""}>
      <summary>
        <span class="post-info">
          <span class="pill ${isAnn ? "pill-ann" : "pill-task"}">${isAnn ? "Announcement" : "Task"}</span>
          ${subject}
          ${status ? `<b class="pill ${isDone ? "pill-online" : "pill-ann"}">${escapeHtml(status)}</b>` : ""}
          ${dueBadge ? `<b class="pill ${dueBadge.cls}">${escapeHtml(dueBadge.label)}</b>` : ""}
        </span>
        <strong>${copyHtml(t.title)}</strong>
        ${note ? `<span class="post-time">${escapeHtml(note)}</span>` : ""}
      </summary>
      <div class="post-content">
        ${body}
        <div class="card-actions-inline">${courseLink}${actions.trim()}</div>
      </div>
    </details>`;
  }
  return `<article data-post-id="${escapeHtml(t.external_id)}" class="card card-animate task-card ${isDone ? "is-done" : ""}" style="--i:${idx}">
    <div class="card-top">
      <div class="card-actions-inline">
        <span class="pill ${isAnn ? "pill-ann" : "pill-task"}">${isAnn ? "Announcement" : "Task"}</span>
        ${dueBadge ? `<span class="pill ${dueBadge.cls}">${escapeHtml(dueBadge.label)}</span>` : ""}
        ${courseLink}
      </div>
      <div class="card-actions-inline">
        ${actions}
      </div>
    </div>
    <h3>${copyHtml(t.title)}</h3>
    ${note ? `<div class="meta">${escapeHtml(note)}</div>` : ""}
    ${body}
  </article>`;
}

function postedTime(task) {
  const time = Date.parse(String(task.posted_at || "").replace(/\s+at\s+/i, " "));
  return Number.isFinite(time) ? time : -Infinity;
}

function renderTasks() {
  renderNextClassBanner();
  const seenKeys = new Set();
  const tasks = (cache.tasks || []).filter((t) => {
    if (isHiddenCourse(t.course_code)) return false;
    const kind = String(t.kind || "task").toLowerCase();
    const isAnn = kind === "announcement";
    if (currentFilter === "announcement" && !isAnn) return false;
    if (currentFilter === "task" && isAnn) return false;
    if (hideDoneTasks && !isAnn && completedTaskIds.has(t.external_id)) return false;
    if (hideOverdueTasks && !isAnn) {
      const badge = getDueBadge(t);
      if (badge && badge.isOverdue) return false;
    }
    const dedupeKey = JSON.stringify([kind, t.external_id || t.source_url || [t.title,t.course_code,t.posted_at]]);
    if (seenKeys.has(dedupeKey)) return false;
    seenKeys.add(dedupeKey);
    return true;
  });
  tasks.sort((a, b) => postedTime(b) - postedTime(a));

  const filterToggle = document.getElementById("filter-toggle");
  const count = Number(hideDoneTasks) + Number(hideOverdueTasks);
  filterToggle.classList.toggle("applied", count > 0);
  filterToggle.setAttribute("aria-label", count ? "More filters, "+count+" active" : "More filters");
  const countEl = document.getElementById("tasks-count");
  if (countEl) countEl.textContent = `${tasks.length} item${tasks.length === 1 ? "" : "s"}`;

  const el = document.getElementById("tasks-list");
  if (!tasks.length) {
    el.innerHTML = `<div class="empty-state">${
      hideDoneTasks || hideOverdueTasks ? "No updates match these filters." : currentFilter === "all" ? "No updates synced yet." : `No ${escapeHtml(currentFilter)}s found.`
    }</div>`;
    return;
  }

  const expanded = openPostIds(el);
  el.innerHTML = tasks.map((t, idx) => renderTaskCard(t, idx, false, expanded)).join("");
}

function buildSubjectsData() {
  const map = new Map();
  const ensure = (rawCode, rawName = "", prof = "") => {
    if (!String(rawCode || "").trim() || isHiddenCourse(rawCode)) return null;
    const code = getSubjectCode(rawCode);
    if (isHiddenCourse(code)) return null;
    if (!map.has(code)) {
      map.set(code, { code, name: "", professor: "", tasks: [], quizzes: [], modules: [], schedule: [] });
    }
    const entry = map.get(code);
    const derivedName = rawName || getSubjectName(rawCode);
    if (!entry.name && derivedName) entry.name = derivedName;
    if (!entry.professor && prof) entry.professor = prof;
    return entry;
  };

  (cache.schedule || []).forEach((s) => { const e = ensure(s.course_code, s.course_name, s.professor_name); if (e) e.schedule.push(s); });
  (cache.tasks || []).forEach((t) => { const e = ensure(t.course_code, "", ""); if (e) e.tasks.push(t); });
  // Quiz and module labels can link to subjects, never create them.
  for (const q of cache.quizzes || []) map.get(getSubjectCode(q.course_code))?.quizzes.push(q);
  for (const m of cache.modules || []) map.get(getSubjectCode(m.course_code))?.modules.push(m);

  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}

function openSubject(code, subTab = "all") {
  selectedSubjectCode = code;
  if (compactScreen.matches && subTab === "all") {
    const subject = buildSubjectsData().find(s => s.code === code);
    subTab = subject?.tasks.length ? "updates" : subject?.quizzes.length ? "quizzes" : subject?.modules.length ? "modules" : "updates";
  }
  subjectSubTab = subTab;
  showTab("subjects");
  renderSubjects();
}

function populateSubjectPickers(subjects) {
  for (const id of ["quiz-course", "note-course"]) {
    const picker = document.getElementById(id);
    const selected = picker.value;
    const options = subjects.map(({ code, name }) =>
      new Option(name && name !== code ? code + " · " + name : code, code));
    picker.replaceChildren(new Option(options.length ? "Choose a subject" : "Sync to load subjects", ""), ...options);
    if (options.some(option => option.value === selected)) picker.value = selected;
  }
}

function renderSubjects() {
  const subjects = buildSubjectsData();
  populateSubjectPickers(subjects);
  const indexEl = document.getElementById("subjects-index");
  const detailEl = document.getElementById("subject-detail");
  const countEl = document.getElementById("subjects-count");
  if (!indexEl || !detailEl) return;

  if (countEl) countEl.textContent = `${subjects.length} subject${subjects.length === 1 ? "" : "s"}`;

  if (!selectedSubjectCode) {
    indexEl.classList.remove("hidden");
    detailEl.classList.add("hidden");
    detailEl.innerHTML = "";
    const grid = document.getElementById("subjects-grid");
    grid.innerHTML = subjects.length
      ? subjects
          .map((s, idx) => {
            const taskCount = s.tasks.filter((t) => String(t.kind || "").toLowerCase() !== "announcement").length;
            const annCount = s.tasks.length - taskCount;
            return `<button type="button" class="card card-animate subject-card" style="--i:${idx}" data-open-subject="${escapeHtml(s.code)}">
              <div class="subject-card-top">
                <span class="subject-code">${escapeHtml(s.code)}</span>
                ${compactScreen.matches && s.quizzes.length ? `<span class="pill pill-ann">${s.quizzes.length} quiz${s.quizzes.length === 1 ? "" : "zes"}</span>` : ""}
                <span class="subject-arrow" aria-hidden="true">→</span>
              </div>
              <div class="subject-name">${escapeHtml(s.name || "Class Subject")}</div>
              ${s.professor ? `<div class="meta">${escapeHtml(s.professor)}</div>` : ""}
              <div class="subject-stats">
                <span class="pill pill-task">${taskCount} Task${taskCount === 1 ? "" : "s"}</span>
                <span class="pill pill-task">${annCount} Ann</span>
                <span class="pill ${s.quizzes.length ? "pill-ann" : "pill-task"}">${s.quizzes.length} Quiz${s.quizzes.length === 1 ? "" : "zes"}</span>
                ${s.modules.length ? `<span class="pill pill-task">${s.modules.length} File${s.modules.length === 1 ? "" : "s"}</span>` : ""}
              </div>
            </button>`;
          })
          .join("")
      : `<div class="empty-state">No subjects found yet.</div>`;
    return;
  }

  const subj = subjects.find((s) => s.code === selectedSubjectCode);
  if (!subj) {
    selectedSubjectCode = null;
    renderSubjects();
    return;
  }

  indexEl.classList.add("hidden");
  detailEl.classList.remove("hidden");

  if (compactScreen.matches && subjectSubTab === "all") subjectSubTab = "updates";
  const showTasks = subjectSubTab === "all" || subjectSubTab === "updates";
  const showQuizzes = subjectSubTab === "all" || subjectSubTab === "quizzes";
  const showModules = subjectSubTab === "all" || subjectSubTab === "modules";

  const expanded = openPostIds(detailEl);
  const tasksHtml = subj.tasks.length
    ? `<div class="grid-updates">${subj.tasks.map((t, i) => renderTaskCard(t, i, true, expanded)).join("")}</div>`
    : `<div class="empty-state">No tasks or announcements for ${escapeHtml(subj.code)} yet.</div>`;

  const quizzesHtml = subj.quizzes.length
    ? `<div class="grid-quizzes">${subj.quizzes
        .map((q, idx) => {
          const count = (q.questions || []).length;
          const author = q.source === "bot" ? "2Byte Quiz Bank" : q.created_by || "Classmate";
          return `<article class="card card-animate" style="--i:${idx}">
            <div class="card-top">
              <span class="pill ${q.source === "bot" ? "pill-ann" : "pill-task"}">${copyHtml(author)}</span>
              <span class="meta count-label">${count} Q${count === 1 ? "" : "s"}</span>
            </div>
            <h3>${copyHtml(q.title)}</h3>
            <button type="button" class="start-quiz-btn" data-quiz-id="${escapeHtml(q.id)}">Start Quiz</button>
          </article>`;
        })
        .join("")}</div>`
    : `<div class="empty-state">No quizzes for ${escapeHtml(subj.code)} yet.</div>`;

  const modulesHtml = subj.modules.length
    ? `<div class="grid-modules">${subj.modules
        .map((m, idx) => {
          const href = library.path(m);
          const isCached = cachedModuleUrls.has(href);
          return `<article class="card card-animate" style="--i:${idx}">
            <div class="card-top">
              <span class="pill ${isCached ? "pill-ann" : "pill-task"}">${isCached ? "Offline Ready" : "Online"}</span>
            </div>
            <h3>${copyHtml(m.title)}</h3>
            <a class="link-btn" href="${moduleLink(href)}" data-module="${moduleLink(href)}" download>Download / Open</a>
          </article>`;
        })
        .join("")}</div>`
    : `<div class="empty-state">No modules uploaded for ${escapeHtml(subj.code)} yet.</div>`;

  const compact = compactScreen.matches;
  const infoOpen = detailEl.querySelector(".course-info")?.open && detailEl.dataset.code === subj.code;
  detailEl.dataset.code = subj.code;
  detailEl.innerHTML = `
    <div class="subject-hero card-surface">
      <button type="button" id="back-to-subjects-btn" class="secondary back-btn">← All Subjects</button>
      <h2 class="subject-hero-title">${compact && subj.name ? escapeHtml(subj.name) : escapeHtml(subj.code)}${!compact && subj.name ? ` — ${escapeHtml(subj.name)}` : ""}</h2>
      <div class="meta" style="margin:0;">${escapeHtml(
        compact ? subj.professor || "" : [subj.professor, `${subj.tasks.length} update${subj.tasks.length===1?"":"s"}`,
         `${subj.quizzes.length} quiz${subj.quizzes.length===1?"":"zes"}`,
         `${subj.modules.length} file${subj.modules.length===1?"":"s"}`]
          .filter(Boolean)
          .join(" · ")
      )}</div>
      ${compact ? `<details class="course-info fold-panel" ${infoOpen?"open":""}><summary>Class details &amp; study tools</summary>${planner.subject(subj)}</details>` : planner.subject(subj)}
      <div class="chips" style="margin-top:12px;">
        <button type="button" class="chip ${subjectSubTab === "all" ? "active" : ""}" data-subj-tab="all">All</button>
        <button type="button" class="chip ${subjectSubTab === "updates" ? "active" : ""}" data-subj-tab="updates">Updates<span> (${subj.tasks.length})</span></button>
        <button type="button" class="chip ${subjectSubTab === "quizzes" ? "active" : ""}" data-subj-tab="quizzes">Quizzes<span> (${subj.quizzes.length})</span></button>
        <button type="button" class="chip ${subjectSubTab === "modules" ? "active" : ""}" data-subj-tab="modules">Modules<span> (${subj.modules.length})</span></button>
      </div>
    </div>
    ${showTasks ? `<div class="subj-section"><h3 class="section-title">Tasks & Announcements</h3>${tasksHtml}</div>` : ""}
    ${showQuizzes ? `<div class="subj-section"><h3 class="section-title">Quizzes</h3>${quizzesHtml}</div>` : ""}
    ${showModules ? `<div class="subj-section"><h3 class="section-title">Modules</h3>${modulesHtml}</div>` : ""}
  `;
}

function renderSchedule() { agenda.render(); }

function renderModules() {
  planner.storage();
  const pending = outbox.notes.map(n => ({ ...n, course_code: n.course, pending: true }));
  const files = [...pending,...cache.modules].filter(m=>!isHiddenCourse(m.course_code))
    .map(m=>({...m, course_code:m.course_code?getSubjectCode(m.course_code):"General"}));
  const picker=document.getElementById("module-course");
  const selected=picker.value;
  const codes=[...new Set(files.map(m=>m.course_code))].sort();
  picker.innerHTML='<option value="">All subjects</option>'+codes.map(code=>'<option>'+escapeHtml(code)+'</option>').join("");
  if (codes.includes(selected)) picker.value=selected;
  const termFilter=document.getElementById("module-term").value;
  const modules=files.filter(m=>(!picker.value||m.course_code===picker.value)&&
    (!termFilter||(m.term||"Unassigned")===termFilter));
  const countEl = document.getElementById("modules-count");
  if (countEl) countEl.textContent = `${modules.length} file${modules.length === 1 ? "" : "s"}`;

  const el = document.getElementById("modules-list");
  if (!modules.length) {
    el.innerHTML = `<div class="empty-state">${files.length?"No files match these filters.":"No modules available yet."}</div>`;
    return;
  }

  const terms = ["Prelim", "Midterm", "Finals", ""];
  const subjects = [...new Set(modules.map(m => m.course_code || "General"))].sort();
  el.innerHTML = subjects.map(subject => terms.map(term => {
    const group = modules.filter(m => (m.course_code || "General") === subject && (m.term || "") === term);
    if (!group.length) return "";
    return `<section class="module-group"><h3>${escapeHtml(subject)} · ${term || "Unassigned"}</h3>
      <div class="grid-modules">${group.map((m, idx) => {
      if (m.pending) return `<article class="card">
        <span class="pill pill-task">Queued for sharing</span>
        <h3>${copyHtml(m.title)}</h3>
        <details><summary>Read notes</summary><div class="body-text">${escapeHtml(m.text)}</div></details>
      </article>`;
      const href = library.path(m);
      const isCached = cachedModuleUrls.has(href);
      const metaBits = compactScreen.matches ? [] : [m.course_code || "SD-2B"];
      if (m.note_author) metaBits.push("Notes by @" + m.note_author);
      const sizeStr = formatBytes(m.size_bytes);
      if (sizeStr) metaBits.push(sizeStr);
      return `<article class="card card-animate file-row" style="--i:${idx}">
        <div class="card-top">
          <span class="pill ${isCached ? "pill-ann" : "pill-task"}">${isCached ? "Offline Ready" : "Online"}</span>
          ${isAdmin ? `<button type="button" class="admin-delete-btn" data-admin-delete="module" data-id="${escapeHtml(m.id)}">Delete</button>` : ""}
        </div>
        <h3>${copyHtml(m.title)}</h3>
        <div class="meta">${escapeHtml(metaBits.join(" · "))}</div>
        ${isAdmin ? `<select aria-label="Term for ${copyHtml(m.title)}" data-term="${escapeHtml(m.id)}">
          ${terms.map(t => `<option value="${t}" ${term === t ? "selected" : ""}>${t || "Unassigned"}</option>`).join("")}
        </select>` : ""}
        ${m.note_author ? `<details class="module-note" data-note-url="${moduleLink(href)}"><summary>Read notes</summary><div class="body-text"></div></details>` : ""}
        <div class="file-actions">
        <button type="button" class="secondary" aria-pressed="${isCached}" data-cache-file="${escapeHtml(href)}" ${library.busy || (!isCached && !navigator.onLine) ? "disabled" : ""}>
          ${isCached ? "Remove offline copy" : "Save offline"}
        </button>
        <a class="link-btn" href="${moduleLink(href)}" data-module="${moduleLink(href)}" download>Download</a>
        </div>
      </article>`;
      }).join("")}</div></section>`;
  }).join("")).join("");
}

function parseQuizModule(title) {
  const m = String(title || "").match(/^(M\d+)\s*[·\-:]\s*(.+)$/i);
  if (m) return { modKey: m[1].toUpperCase(), modLabel: `Module ${m[1].slice(1)}`, shortTitle: m[2].trim() };
  return { modKey: "", modLabel: "", shortTitle: String(title || "") };
}

const MISSED_QS_KEY = accountKey("sd2b_missed_qs_v1");
const FLASHCARD_CACHE_KEY = accountKey("sd2b_flashcards_v2");
let quizSearchQuery = "";
let quizCourseFilter = "";
let flashcardState = null;

function _loadJsonMap(key) {
  try {
    const val = JSON.parse(localStorage.getItem(key) || "{}");
    return val && typeof val === "object" ? val : {};
  } catch (_) {
    return {};
  }
}

function _saveJsonMap(key, obj) {
  try {
    localStorage.setItem(key, JSON.stringify(obj));
  } catch (_) {}
}

function saveMissedQuestions(quizId, missedList) {
  if (!quizId) return;
  const map = _loadJsonMap(MISSED_QS_KEY);
  if (missedList && missedList.length) map[quizId] = missedList;
  else delete map[quizId];
  _saveJsonMap(MISSED_QS_KEY, map);
}

function getMissedQuestions(quizId) {
  const map = _loadJsonMap(MISSED_QS_KEY);
  return Array.isArray(map[quizId]) ? map[quizId] : [];
}

function computeDailyStreak(attempts) {
  const dayMs = 86400000;
  const dayNumber = ms => Math.floor((ms + 8 * 3600000) / dayMs);
  const days = new Set((cache.study_days || []).map(day => Date.parse(day) / dayMs));
  for (const a of attempts) days.add(dayNumber(Date.parse(a.submitted_at)));
  const today = dayNumber(Date.now());
  const todayDone = days.has(today);
  let cursor = todayDone ? today : today - 1;
  let streak = 0;
  let frozen = false;
  // Bridge one missed day per streak without awarding a study day for it.
  while (days.has(cursor) || (!frozen && days.has(cursor - 1))) {
    if (days.has(cursor)) streak++;
    else frozen = true;
    cursor--;
  }
  return { streak, todayDone, frozen };
}

function startRetryMissedQuiz(quizId, customQuestions = null) {
  const base = (cache.quizzes || []).find((q) => q.id === quizId);
  const missed = Array.isArray(customQuestions) ? customQuestions : getMissedQuestions(quizId);
  if (!missed.length) {
    toast("No missed questions saved for this quiz.");
    return;
  }
  activeQuiz = {
    id: quizId,
    title: `${base ? base.title : "Quiz"} (Mistake Review)`,
    course_code: base ? base.course_code : "",
    questions: missed.map((q) => ({ ...q })),
    isRetryMissed: true,
  };
  beginSoloRun();
}

async function openFlashcards(quizId) {
  const base = (cache.quizzes || []).find((q) => q.id === quizId);
  if (!base) return;
  let cards = planner.savedCards(base);
  if (navigator.onLine) {
    try {
      const res = await fetch(`/api/quizzes/${encodeURIComponent(quizId)}/flashcards`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.cards) && data.cards.length) {
          cards = data.cards;
          planner.keepDeck(base,cards);
          renderQuizzes();
          renderSubjects();
        }
      }
    } catch (_) {}
  }
  if (!cards || !cards.length) {
    toast("Flashcards need to be loaded online once first.", true);
    return;
  }
  flashcardState = {
    quizId,
    title: base.title,
    cards: cards.map((c) => ({ ...c })),
    index: 0,
    flipped: false,
  };
  renderFlashcard();
  setQuizFocusLocked(true);
}

function renderFlashcard() {
  const runner = document.getElementById("quiz-runner");
  if (!runner || !flashcardState) return;
  runner.classList.remove("hidden");
  const { title, cards, index, flipped } = flashcardState;
  const card = cards[index];
  const total = cards.length;
  const correctText = card.correct_answer || (Array.isArray(card.options) ? card.options[card.correct_index] || "" : "");

  runner.innerHTML = `<div class="card-surface runner-card arcade-runner flashcard-runner">
    <div class="card-top">
      <div class="card-actions-inline">
        <span class="game-tag">FLASHCARD ${index + 1}/${total}</span>
      </div>
      <div class="card-actions-inline">
        <button type="button" id="fc-shuffle-btn" class="secondary">Shuffle</button>
        <button type="button" id="fc-close-btn" class="secondary">Exit</button>
      </div>
    </div>
    <div class="meta" style="margin-bottom:10px;">${copyHtml(title)} · Tap card to flip</div>
    <div class="flashcard-stage ${flipped ? "is-flipped" : ""}" id="fc-flip-area" role="button" tabindex="0" aria-label="Flip flashcard">
      <div class="flashcard-inner">
        <div class="flashcard-face flashcard-front">
          <span class="game-tag game-tag-peach">QUESTION</span>
          <div class="flashcard-text">${copyHtml(card.prompt)}</div>
          <span class="meta">Tap to reveal answer</span>
        </div>
        <div class="flashcard-face flashcard-back">
          <span class="game-tag">ANSWER</span>
          <div class="flashcard-answer">${copyHtml(correctText || "—")}</div>
          ${card.explanation ? `<div class="exp-box" style="margin-top:10px;">${copyHtml(card.explanation)}</div>` : ""}
          <span class="meta" style="margin-top:8px;">Tap to flip back</span>
        </div>
      </div>
    </div>
    <div class="flashcard-controls">
      <button type="button" id="fc-prev-btn" class="secondary" ${index <= 0 ? "disabled" : ""}>← Prev</button>
      <button type="button" id="fc-toggle-btn" class="game-btn game-btn-maroon">${flipped ? "Show Question" : "Flip Card"}</button>
      <button type="button" id="fc-next-btn" class="secondary" ${index + 1 >= total ? "disabled" : ""}>Next →</button>
    </div>
  </div>`;
}

function renderQuizStageCard(q, idx, showCourse = true) {
  const count = (q.questions || []).length;
  const author = q.source === "bot" ? "2Byte Quiz Bank" : q.created_by || "Classmate";
  const myBest = planner.best(q.id);
  const badgeBest = myBest >= 0 ? `<span class="best-pill">BEST ${myBest}/${count}</span>` : "";
  const { shortTitle } = parseQuizModule(q.title);
  return `<article class="card card-animate stage-card" style="--i:${idx}">
    <div class="card-top">
      <span class="pill ${q.source === "bot" ? "pill-ann" : "pill-task"}">${copyHtml(author)}</span>
      <div class="card-actions-inline">
        ${badgeBest}
        ${planner.hasDeck(q.id)?'<span class="pill pill-task">Saved offline</span>':""}
        <span class="meta count-label">${count} Q${count === 1 ? "" : "s"}</span>
        ${isAdmin ? `<button type="button" class="admin-delete-btn" data-admin-delete="quiz" data-id="${escapeHtml(q.id)}">Delete</button>` : ""}
      </div>
    </div>
    <h3>${copyHtml(showCourse ? q.title : shortTitle)}</h3>
    ${showCourse ? `<div class="meta">${escapeHtml(q.course_code || "SD-2B")}</div>` : ""}
    <div class="stage-actions">
      <button type="button" class="game-btn game-btn-maroon start-quiz-btn" data-quiz-id="${escapeHtml(q.id)}"><svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4v16l12-8Z"/></svg> ${navigator.onLine?"Play Solo":planner.hasDeck(q.id)?"Practice offline":"Online only"}</button>
      <button type="button" class="game-btn game-btn-mint host-stage-btn" data-host-quiz-id="${escapeHtml(q.id)}"><svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12h.01M8 8a6 6 0 0 0 0 8m8-8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14"/></svg> Host Now</button>
      <button type="button" class="secondary flashcard-open-btn" data-flashcards-id="${escapeHtml(q.id)}" title="Quick-flip Flashcard Mode">Cards</button>
    </div>
  </article>`;
}

function getAvailableQuizzes() {
  const seen = new Set();
  return (cache.quizzes || []).filter((q) => {
    if (isHiddenCourse(q.course_code)) return false;
    const key = q.id;
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  });
}

function getQuizFolderCode(raw) {
  const code = getSubjectCode(raw);
  return code === "General" ? "SD-2B" : code;
}

function updateArenaQuizPickerTrigger() {
  const quizzes = getAvailableQuizzes();
  const hiddenInput = document.getElementById("arena-quiz-select");
  const triggerBtn = document.getElementById("arena-quiz-picker-btn");
  const badgeEl = document.getElementById("arena-quiz-picker-badge");
  const titleEl = document.getElementById("arena-quiz-picker-title");
  const metaEl = document.getElementById("arena-quiz-picker-meta");
  if (!hiddenInput || !triggerBtn || !titleEl) return;

  if (!quizzes.length) {
    hiddenInput.value = "";
    if (badgeEl) badgeEl.classList.add("hidden");
    titleEl.textContent = "No quizzes yet";
    if (metaEl) metaEl.textContent = "Create a quiz first to host a match.";
    triggerBtn.disabled = true;
    return;
  }

  triggerBtn.disabled = false;
  let selected = quizzes.find((q) => q.id === hiddenInput.value);
  if (!selected) {
    selected = quizzes[0];
    hiddenInput.value = selected.id;
  }
  const course = getQuizFolderCode(selected.course_code);
  const qCount = (selected.questions || []).length;
  const parsed = parseQuizModule(selected.title);
  if (badgeEl) {
    badgeEl.textContent = course;
    badgeEl.classList.remove("hidden");
  }
  titleEl.textContent = uiText(parsed.shortTitle || selected.title);
  if (metaEl) {
    metaEl.textContent = [parsed.modLabel, `${qCount} Q${qCount === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
  }
}

function renderArenaQuizPickerModal() {
  const chipsEl = document.getElementById("arena-quiz-chips");
  const optionsEl = document.getElementById("arena-quiz-options");
  const hiddenInput = document.getElementById("arena-quiz-select");
  if (!chipsEl || !optionsEl || !hiddenInput) return;

  const quizzes = getAvailableQuizzes();
  const courses = [...new Set(quizzes.map((q) => getQuizFolderCode(q.course_code)))].sort((a, b) =>
    a.localeCompare(b)
  );
  if (arenaPickerCourse !== "ALL" && !courses.includes(arenaPickerCourse)) arenaPickerCourse = "ALL";

  chipsEl.innerHTML = [`ALL`, ...courses]
    .map((c) => {
      const label = c === "ALL" ? "All" : c;
      const active = arenaPickerCourse === c;
      return `<button type="button" class="chip ${active ? "active" : ""}" data-picker-course="${escapeHtml(c)}">${escapeHtml(label)}</button>`;
    })
    .join("");

  const query = arenaPickerQuery.trim().toLowerCase();
  const filtered = quizzes.filter((q) => {
    const course = getQuizFolderCode(q.course_code);
    if (arenaPickerCourse !== "ALL" && course !== arenaPickerCourse) return false;
    if (!query) return true;
    return `${course} ${q.title}`.toLowerCase().includes(query);
  });

  if (!filtered.length) {
    optionsEl.innerHTML = `<div class="empty-state" style="margin:6px 0;">No matching quizzes found.</div>`;
    return;
  }

  optionsEl.innerHTML = filtered
    .map((q) => {
      const course = getQuizFolderCode(q.course_code);
      const parsed = parseQuizModule(q.title);
      const qCount = (q.questions || []).length;
      const isSelected = hiddenInput.value === q.id;
      const subParts = [parsed.modLabel, `${qCount} Q${qCount === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
      return `<button type="button" class="quiz-picker-option ${isSelected ? "selected" : ""}" role="option" aria-selected="${isSelected}" data-select-arena-quiz="${escapeHtml(q.id)}">
        <div class="quiz-picker-opt-body">
          <div class="quiz-picker-opt-top">
            <span class="pill pill-ann">${escapeHtml(course)}</span>
            <span class="meta count-label">${escapeHtml(subParts)}</span>
          </div>
          <div class="quiz-picker-opt-title">${copyHtml(parsed.shortTitle || q.title)}</div>
        </div>
        <span class="quiz-picker-check" aria-hidden="true">${isSelected ? '<svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>' : ''}</span>
      </button>`;
    })
    .join("");
}

function openArenaQuizPicker() {
  const modal = document.getElementById("arena-quiz-modal");
  const triggerBtn = document.getElementById("arena-quiz-picker-btn");
  const searchInput = document.getElementById("arena-quiz-search");
  if (!modal || !getAvailableQuizzes().length) return;
  arenaPickerQuery = "";
  if (searchInput) searchInput.value = "";
  renderArenaQuizPickerModal();
  modal.classList.remove("hidden");
  if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "true");
  document.body.classList.add("modal-open");
}

function closeArenaQuizPicker() {
  const modal = document.getElementById("arena-quiz-modal");
  const triggerBtn = document.getElementById("arena-quiz-picker-btn");
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
  document.body.classList.remove("modal-open");
}

function renderQuizzes() {
  planner.study();
  const quizzes = getAvailableQuizzes();
  const qCountEl = document.getElementById("quizzes-count");
  const breadcrumbEl = document.getElementById("quiz-breadcrumb");
  const listEl = document.getElementById("quizzes-list");

  // Update custom Arena quiz picker trigger & Leaderboard filter
  updateArenaQuizPickerTrigger();
  const arenaModal = document.getElementById("arena-quiz-modal");
  if (arenaModal && !arenaModal.classList.contains("hidden")) renderArenaQuizPickerModal();

  const lbFilter = document.getElementById("leaderboard-filter");
  if (lbFilter) {
    const prev = leaderboardQuizFilter;
    lbFilter.innerHTML =
      `<option value="">All Quizzes (XP)</option>` +
      quizzes
        .map(
          (q) => `<option value="${escapeHtml(q.id)}">${escapeHtml(q.course_code || "")} · ${copyHtml(q.title)}</option>`
        )
        .join("");
    lbFilter.value = prev && quizzes.some((q) => q.id === prev) ? prev : "";
  }

  // File-browser style folders: Root (Courses) -> Modules -> Quizzes
  const courseMap = new Map();
  for (const q of quizzes) {
    const course = getQuizFolderCode(q.course_code);
    if (!courseMap.has(course)) courseMap.set(course, []);
    courseMap.get(course).push(q);
  }
  const courses = [...courseMap.keys()].sort((a, b) => a.localeCompare(b));

  const coursePillsEl = document.getElementById("quiz-course-pills");
  if (coursePillsEl) {
    const allBtn = `<button type="button" class="chip ${!quizCourseFilter ? "active" : ""}" data-quiz-course-pill="">All</button>`;
    const pillBtns = courses
      .map(
        (c) => `<button type="button" class="chip ${quizCourseFilter === c ? "active" : ""}" data-quiz-course-pill="${escapeHtml(c)}">${escapeHtml(c)}</button>`
      )
      .join("");
    coursePillsEl.innerHTML = courses.length > 1 ? allBtn + pillBtns : "";
  }

  if (quizCourseFilter && !courseMap.has(quizCourseFilter)) quizCourseFilter = "";

  const picker = document.getElementById("quiz-course-select");
  picker.replaceChildren(new Option("All", ""), ...courses.map(code => new Option(code,code)));
  picker.value = quizCourseFilter;
  const searchTerm = quizSearchQuery.trim().toLowerCase();
  const isFiltering = Boolean(searchTerm || quizCourseFilter);

  if (quizFolderCourse && !courseMap.has(quizFolderCourse)) {
    quizFolderCourse = null;
    quizFolderModule = null;
  }

  if (!quizzes.length) {
    if (qCountEl) qCountEl.textContent = "0 folders";
    if (breadcrumbEl) breadcrumbEl.classList.add("hidden");
    listEl.className = "grid-folders";
    listEl.innerHTML = `<div class="empty-state">No quizzes yet. Tap <strong>+ Create Quiz</strong> to make the first folder!</div>`;
  } else if (isFiltering) {
    const matches = quizzes.filter((q) => {
      const course = getQuizFolderCode(q.course_code);
      if (quizCourseFilter && course !== quizCourseFilter) return false;
      if (!searchTerm) return true;
      const hay = `${q.title || ""} ${q.course_code || ""} ${course}`.toLowerCase();
      return hay.includes(searchTerm);
    });
    if (qCountEl) qCountEl.textContent = `${matches.length} matching quiz${matches.length === 1 ? "" : "zes"}`;
    if (breadcrumbEl) breadcrumbEl.classList.add("hidden");
    listEl.className = "grid-quizzes";
    listEl.innerHTML = matches.length
      ? matches.map((q, idx) => renderQuizStageCard(q, idx, true)).join("")
      : `<div class="empty-state">No quizzes match your search or filter.</div>`;
  } else if (!quizFolderCourse) {
    // Level 1: Course folders
    if (qCountEl) qCountEl.textContent = `${courses.length} folder${courses.length === 1 ? "" : "s"} · ${quizzes.length} quizzes`;
    if (breadcrumbEl) breadcrumbEl.classList.add("hidden");
    listEl.className = "grid-folders";
    listEl.innerHTML = courses
      .map((course, idx) => {
        const items = courseMap.get(course);
        const totalQs = items.reduce((sum, q) => sum + (q.questions || []).length, 0);
        const modSet = new Set(items.map((q) => parseQuizModule(q.title).modKey).filter(Boolean));
        const subInfo = modSet.size
          ? `${modSet.size} module${modSet.size === 1 ? "" : "s"} · ${items.length} quiz${items.length === 1 ? "" : "zes"}`
          : `${items.length} quiz${items.length === 1 ? "" : "zes"} · ${totalQs} Qs`;
        return `<div class="folder-card card-animate" role="button" tabindex="0" style="--i:${idx}" data-open-quiz-course="${escapeHtml(course)}">
          <div class="folder-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4.1l2 2h6.9A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11Z"/></svg>
          </div>
          <div class="folder-body">
            <div class="folder-title">${escapeHtml(course)}</div>
            <div class="folder-meta">${escapeHtml(subInfo)}</div>
          </div>
          ${isAdmin ? `<button type="button" class="admin-delete-btn folder-delete-btn" data-admin-delete="quiz-folder" data-id="${escapeHtml(course)}">Delete Folder</button>` : ""}
          <span class="folder-arrow" aria-hidden="true">›</span>
        </div>`;
      })
      .join("");
  } else {
    const items = courseMap.get(quizFolderCourse) || [];
    const modMap = new Map();
    const ungrouped = [];
    for (const q of items) {
      const parsed = parseQuizModule(q.title);
      if (parsed.modKey) {
        if (!modMap.has(parsed.modKey)) modMap.set(parsed.modKey, { label: parsed.modLabel, items: [] });
        modMap.get(parsed.modKey).items.push(q);
      } else {
        ungrouped.push(q);
      }
    }

    if (quizFolderModule && !modMap.has(quizFolderModule)) quizFolderModule = null;

    if (breadcrumbEl) {
      breadcrumbEl.classList.remove("hidden");
      const parts = [
        `<button type="button" class="crumb-btn" data-crumb="root">All Folders</button>`,
        `<span class="crumb-sep">/</span>`,
        quizFolderModule
          ? `<button type="button" class="crumb-btn" data-crumb="course">${escapeHtml(quizFolderCourse)}</button><span class="crumb-sep">/</span><span class="crumb-current">${escapeHtml(modMap.get(quizFolderModule).label)}</span>`
          : `<span class="crumb-current">${escapeHtml(quizFolderCourse)}</span>`,
      ];
      breadcrumbEl.innerHTML = parts.join("");
    }

    if (!quizFolderModule && modMap.size > 0) {
      // Level 2: Module subfolders (+ any ungrouped quizzes)
      const modKeys = [...modMap.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      if (qCountEl) qCountEl.textContent = `${modKeys.length} module${modKeys.length === 1 ? "" : "s"}`;
      listEl.className = "grid-folders";
      const foldersHtml = modKeys
        .map((mk, idx) => {
          const entry = modMap.get(mk);
          const totalQs = entry.items.reduce((sum, q) => sum + (q.questions || []).length, 0);
          return `<div class="folder-card folder-sub card-animate" role="button" tabindex="0" style="--i:${idx}" data-open-quiz-module="${escapeHtml(mk)}">
            <div class="folder-icon folder-icon-sub" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4h4.1l2 2h6.9A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5v-11Z"/></svg>
            </div>
            <div class="folder-body">
              <div class="folder-title">${escapeHtml(entry.label)}</div>
              <div class="folder-meta">${entry.items.length} lesson${entry.items.length === 1 ? "" : "s"} · ${totalQs} Qs</div>
            </div>
            ${isAdmin ? `<button type="button" class="admin-delete-btn folder-delete-btn" data-admin-delete="quiz-module" data-id="${escapeHtml(quizFolderCourse)}" data-module="${escapeHtml(mk)}" data-label="${escapeHtml(entry.label)}">Delete Folder</button>` : ""}
            <span class="folder-arrow" aria-hidden="true">›</span>
          </div>`;
        })
        .join("");
      const ungroupedHtml = ungrouped.map((q, idx) => renderQuizStageCard(q, idx, false)).join("");
      listEl.innerHTML = foldersHtml + (ungroupedHtml ? `<div class="grid-quizzes ungrouped-span">${ungroupedHtml}</div>` : "");
    } else {
      // Level 3: Individual quiz files
      const showList = quizFolderModule ? modMap.get(quizFolderModule).items : items;
      if (qCountEl) qCountEl.textContent = `${showList.length} quiz${showList.length === 1 ? "" : "zes"}`;
      listEl.className = "grid-quizzes";
      listEl.innerHTML = showList.map((q, idx) => renderQuizStageCard(q, idx, false)).join("");
    }
  }

  const draftListEl = document.getElementById("draft-list");
  draftListEl.innerHTML = draftQuestions
    .map(
      (dq, i) => `<div class="draft-item">
        <span><strong>${i + 1}.</strong> ${copyHtml(dq.prompt)} <span class="meta">(${dq.kind === "identification" ? "Identification" : dq.kind === "boolean" ? "True / False" : dq.options.length + " choices"})</span></span>
        <button type="button" class="secondary remove-draft-btn" data-idx="${i}">Remove</button>
      </div>`
    )
    .join("");
  document.getElementById("draft-review").classList.toggle("hidden", !draftQuestions.length);
  document.getElementById("draft-count").textContent = `${draftQuestions.length} question${draftQuestions.length === 1 ? "" : "s"}`;
  if (!draftQuestions.length) document.getElementById("quiz-visibility").value = "draft";
  updateSaveLabel();
  document.getElementById("practice-draft").classList.toggle("hidden", !draftQuestions.length);

  const scoresEl = document.getElementById("scores-list");
  const attempts = cache.attempts || [];
  scoresEl.innerHTML = attempts.length
    ? attempts
        .slice(0, 15)
        .map((a) => {
          const qTitle = a.quiz_title || (cache.quizzes.find((q) => q.id === a.quiz_id) || {}).title || "Quiz";
          const when = formatShortTime(a.submitted_at);
          const missedCount = a.user_id === ownerId ? getMissedQuestions(a.quiz_id).length : 0;
          return `<div class="score-row">
            <div>
              <strong>${playerLabel(a)}</strong>
              <div class="meta" style="margin:0;">${copyHtml(qTitle)}${when ? ` · ${escapeHtml(when)}` : ""}</div>
            </div>
            <div class="card-actions-inline">
              ${missedCount > 0 ? `<button type="button" class="secondary retry-missed-btn" data-retry-quiz-id="${escapeHtml(a.quiz_id)}">Retry Missed (${missedCount})</button>` : ""}
              <span class="score-pill">${escapeHtml(a.score)}/${escapeHtml(a.total)}</span>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="meta" style="margin:0;">Play a solo quiz or join a live room to see recent scores here.</div>`;

  updateArcadeHud();
  renderProfileStats();
  renderLeaderboard();
}

function updateArcadeHud() {
  const lvlEl = document.getElementById("hud-level");
  const txtEl = document.getElementById("hud-xp-text");
  const barEl = document.getElementById("hud-xp-bar");
  if (!lvlEl || !txtEl || !barEl) return;

  const mine = (cache.attempts || []).filter((a) => ownerId && a.user_id === ownerId);
  const progress = personalProgress();
  const runs = progress.reduce((n,row)=>n+row.runs,0);
  const totalCorrect = progress.reduce((acc, a) => acc + (Number(a.score) || 0), 0);
  const xp = totalCorrect * 100 + runs * 20;
  const level = Math.max(1, Math.floor(xp / 500) + 1);
  const intoLevel = xp % 500;
  const pct = Math.min(100, Math.round((intoLevel / 500) * 100));

  lvlEl.textContent = `LVL ${level}`;
  const compactLevel = document.getElementById("compact-level");
  if (compactLevel) compactLevel.textContent = lvlEl.textContent;
  txtEl.textContent = `${xp} XP · ${500 - intoLevel} XP to Level ${level + 1} · ${runs} run${runs === 1 ? "" : "s"}`;
  barEl.style.width = `${pct}%`;

  const { streak, todayDone, frozen } = computeDailyStreak(mine);
  const streakEl = document.getElementById("hud-streak-pill");
  const goalEl = document.getElementById("hud-goal-pill");
  if (streakEl) {
    const label = streakEl.querySelector("span") || streakEl;
    label.textContent = `${streak}-day streak`;
    streakEl.classList.toggle("is-active", streak > 0);
  }
  if (goalEl) {
    goalEl.textContent = todayDone ? "Studied today" : frozen ? "Freeze used · Play today" : "One missed day covered";
    goalEl.classList.toggle("is-done", todayDone);
  }
}

function playerLabel(p) {
  const handle = p.username ? "@" + p.username : "legacy score";
  return "<bdi>" + copyHtml(p.member_name || p.name) + "</bdi> <small dir=\"ltr\">" + escapeHtml(handle) + "</small>";
}

function computeLocalLeaderboard(quizId = "") {
  const map = new Map();
  for (const a of cache.attempts || []) {
    if (quizId && a.quiz_id !== quizId) continue;
    const rawName = String(a.member_name || "Anonymous").trim();
    const key = a.user_id;
    if (!key || !a.username) continue;
    if (!map.has(key)) {
      map.set(key, {
        member_name: rawName, username: a.username,
        attempts_count: 0,
        total_score: 0,
        total_questions: 0,
        best_score: 0,
      });
    }
    const row = map.get(key);
    row.attempts_count += 1;
    row.total_score += Number(a.score) || 0;
    row.total_questions += Number(a.total) || 0;
    row.best_score = Math.max(row.best_score, Number(a.score) || 0);
  }
  return [...map.values()]
    .map((r) => {
      const accuracy = r.total_questions ? Math.round((r.total_score / r.total_questions) * 100) : 0;
      const xp = r.total_score * 100 + r.attempts_count * 20;
      return { ...r, accuracy, xp, level: Math.max(1, Math.floor(xp / 500) + 1) };
    })
    .sort((a, b) => b.xp - a.xp || b.accuracy - a.accuracy || b.total_score - a.total_score);
}

async function fetchLeaderboard(quizId = leaderboardQuizFilter) {
  if (!navigator.onLine) {
    leaderboardData = computeLocalLeaderboard(quizId);
    renderLeaderboard();
    return;
  }
  try {
    const qs = quizId ? `?quiz_id=${encodeURIComponent(quizId)}` : "";
    const res = await fetch(`/api/leaderboard${qs}`);
    if (res.ok) {
      const data = await res.json();
      leaderboardData = data.leaderboard || [];
      renderLeaderboard();
      return;
    }
  } catch (_) {}
  leaderboardData = computeLocalLeaderboard(quizId);
  renderLeaderboard();
}

function renderLeaderboard() {
  const podiumEl = document.getElementById("leaderboard-podium");
  const listEl = document.getElementById("leaderboard-list");
  if (!podiumEl || !listEl) return;

  const board = (leaderboardData.length ? leaderboardData : computeLocalLeaderboard(leaderboardQuizFilter)).slice(0, 5);
  podiumEl.innerHTML = "";
  podiumEl.classList.add("hidden");
  if (!board.length) {
    listEl.innerHTML = `<div class="meta" style="text-align:center;padding:12px 0;">Finish a quiz to claim the first spot on this leaderboard.</div>`;
    return;
  }

  listEl.innerHTML = `<div class="lb-table-wrap">
    <table class="lb-table">
      <thead>
        <tr>
          <th class="lb-col-rank">#</th>
          <th class="lb-col-player">Player</th>
          <th class="lb-col-num">LVL</th>
          <th class="lb-col-num">Acc</th>
          <th class="lb-col-num">Runs</th>
          <th class="lb-col-xp">XP</th>
        </tr>
      </thead>
      <tbody>
        ${board
          .map((p, i) => {
            const rank = i + 1;
            return `<tr class="lb-tr rank-${rank}">
              <td class="lb-col-rank"><span class="lb-rank-badge">${rank}</span></td>
              <td class="lb-col-player"><strong>${playerLabel(p)}</strong></td>
              <td class="lb-col-num">${escapeHtml(p.level)}</td>
              <td class="lb-col-num">${escapeHtml(p.accuracy)}%</td>
              <td class="lb-col-num">${escapeHtml(p.attempts_count)}</td>
              <td class="lb-col-xp">${escapeHtml(p.xp)} XP</td>
            </tr>`;
          })
          .join("")}
      </tbody>
    </table>
  </div>`;
}

async function fetchLanInfo() {
  if (!navigator.onLine) return;
  try {
    const res = await fetch("/api/lan-info");
    if (!res.ok) return;
    const data = await res.json();
    lanJoinUrl = data.join_url || "";
    const pill = document.getElementById("arena-lan-pill");
    if (pill && lanJoinUrl) {
      pill.textContent = data.is_local ? `Wi-Fi: ${lanJoinUrl}` : `Online: ${lanJoinUrl}`;
      pill.classList.remove("hidden");
    }
  } catch (_) {}
}

function stopArenaPolling() {
  clearInterval(arenaPollTimer);
  clearInterval(arenaTickTimer);
  arenaPollTimer = null;
  arenaTickTimer = null;
}

// A response and a poll can both report the same answer or podium.
function updateArenaRoom(room) {
  const previous = arenaRoom;
  if (!previous || room.code !== arenaCode) return false;
  arenaRoom = room;
  const sameQuestion = previous.question_index === room.question_index &&
    (previous.status === "playing" || previous.status === "reveal");
  if (room.status === "finished" && previous.status !== "finished") {
    arcadeAudio.play("celebrate");
  } else if (room.viewer_answer && (!sameQuestion || !previous.viewer_answer)) {
    const player = room.players.find((p) => p.id === ownerId);
    arcadeAudio.answer(room.viewer_answer.is_correct, player?.streak);
  } else if (room.status === "playing" && !room.viewer_answer &&
      room.remaining_seconds > 0 && room.remaining_seconds <= 4 &&
      (!sameQuestion || room.remaining_seconds < previous.remaining_seconds)) {
    arcadeAudio.play("tap");
  }
  return true;
}

function startArenaPolling() {
  stopArenaPolling();
  arenaPollTimer = setInterval(async () => {
    if (!arenaCode || !navigator.onLine) return;
    const previous = arenaRoom;
    try {
      const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}`);
      if (previous !== arenaRoom) return;
      if (!res.ok) {
        if (res.status === 404) {
          toast("Arena room ended or expired.", true);
          arenaCode = null;
          arenaRoom = null;
          stopArenaPolling();
          renderArenaStage();
        }
        return;
      }
      const data = await res.json();
      if (previous !== arenaRoom || !updateArenaRoom(data.room)) return;
      // Preserve input, selection and the mobile keyboard across live polling.
      if (arenaRoom.status === "playing" && previous.question_index === arenaRoom.question_index &&
          !arenaRoom.viewer_answer && document.getElementById("arena-answer")) {
        const timer = document.querySelector("#arena-stage .timer-pill");
        timer.textContent = arenaRoom.remaining_seconds + "s";
        timer.classList.toggle("urgent", arenaRoom.remaining_seconds <= 5);
        document.querySelector("#arena-stage .battery-fill").style.width =
          (100 * arenaRoom.remaining_seconds / arenaRoom.question_seconds) + "%";
        return;
      }
      renderArenaStage();
      if (arenaRoom.status === "finished" && previous.status !== "finished") {
        fetchLeaderboard();
        syncNow(false);
      }
    } catch (_) {}
  }, 1100);
}

async function createArenaRoom(quizIdOverride = "") {
  if (!navigator.onLine) {
    toast("Connect to Wi-Fi or internet to host a live battle.", true);
    return;
  }
  const select = document.getElementById("arena-quiz-select");
  const quizId = quizIdOverride || (select && select.value);
  if (!quizId) {
    toast("Pick a quiz first.", true);
    return;
  }
  try {
    const res = await fetch("/api/arena/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quiz_id: quizId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Could not create room.", true);
      return;
    }
    arenaRoom = data.room;
    arenaCode = arenaRoom.code;
    closeQuizRunner();
    showTab("quizzes");
    renderArenaStage();
    startArenaPolling();
    toast(`Room ${arenaCode} ready! Share the code.`);
    document.getElementById("arena-stage").scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  } catch (_) {
    toast("Unable to reach host server.", true);
  }
}

async function joinArenaRoom() {
  if (!navigator.onLine) {
    toast("Connect to Wi-Fi or internet to join a battle.", true);
    return;
  }
  const codeInput = document.getElementById("arena-join-code");
  const code = (codeInput.value || "").trim().toUpperCase();
  if (code.length < 4) {
    toast("Enter the 4-character room code.", true);
    codeInput.focus();
    return;
  }
  arcadeAudio.prepare();
  try {
    const res = await fetch("/api/arena/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Could not join room.", true);
      return;
    }
    arenaRoom = data.room;
    arenaCode = arenaRoom.code;
    codeInput.value = "";
    closeQuizRunner();
    renderArenaStage();
    startArenaPolling();
    toast(`Joined room ${arenaCode}!`);
    document.getElementById("arena-stage").scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  } catch (_) {
    toast("Unable to reach host server.", true);
  } finally {
    if (!arenaRoom) arcadeAudio.close();
  }
}

async function arenaStartMatch() {
  if (!arenaCode) return;
  arcadeAudio.prepare();
  const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({  }),
  });
  if (res.ok && updateArenaRoom((await res.json()).room)) renderArenaStage();
}

async function arenaSubmitAnswer(choiceIdx) {
  if (!arenaCode || !arenaRoom || arenaRoom.status !== "playing") return;
  arcadeAudio.prepare();
  const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(typeof choiceIdx === "string" ? { answer: choiceIdx } : { choice_index: choiceIdx }),
  });
  if (res.ok) {
    const { room } = await res.json();
    if (arenaRoom?.status !== "playing" || arenaRoom.question_index !== room.question_index) return;
    if (updateArenaRoom(room)) renderArenaStage();
  }
}

async function arenaNextQuestion() {
  if (!arenaCode) return;
  arcadeAudio.prepare();
  const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}/next`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({  }),
  });
  if (res.ok && updateArenaRoom((await res.json()).room)) {
    renderArenaStage();
    if (arenaRoom.status === "finished") {
      fetchLeaderboard();
      syncNow(false);
    }
  }
}

async function arenaLeaveRoom() {
  if (arenaCode) {
    fetch(`/api/arena/${encodeURIComponent(arenaCode)}/leave`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({  }),
    }).catch(() => {});
  }
  stopArenaPolling();
  arenaCode = null;
  arenaRoom = null;
  renderArenaStage();
}

function shortAnswerForm(mode) {
  return `<form class="short-answer" data-mode="${mode}">
    <label class="field-label" for="${mode}-answer">Your answer</label>
    <input id="${mode}-answer" name="answer" required maxlength="500" autocomplete="off" />
    <button type="submit" class="full-btn">Submit Answer</button>
  </form>`;
}

function renderArenaStage() {
  const stage = document.getElementById("arena-stage");
  if (!stage) return;
  if (!arenaRoom) {
    stage.classList.add("hidden");
    stage.innerHTML = "";
    if (!activeQuiz) setQuizFocusLocked(false);
    return;
  }
  stage.classList.remove("hidden");
  setQuizFocusLocked(true);
  const r = arenaRoom;
  const letters = ["1", "2", "3", "4", "5", "6"];

  if (r.status === "lobby") {
    const playersHtml = r.players
      .map(
        (p) => `<div class="lobby-player">
          <span>${playerLabel(p)}</span>
          <span class="pill ${p.is_host ? "pill-today" : "pill-ann"}">${p.is_host ? "HOST" : "READY"}</span>
        </div>`
      )
      .join("");
    stage.innerHTML = `<div class="card-surface arena-card">
      <div class="card-top">
        <span class="game-tag">LOBBY · LIVE</span>
        <button type="button" class="secondary arena-leave-btn">Leave</button>
      </div>
      <div class="arena-code-banner">
        <div class="meta" style="margin:0;color:inherit;">ROOM CODE</div>
        <div class="arena-code">${escapeHtml(r.code)}</div>
        ${lanJoinUrl ? `<div class="arena-join-hint">Join at: <strong>${escapeHtml(lanJoinUrl)}</strong></div>` : ""}
      </div>
      <div class="meta" style="margin:8px 0;">Quiz · <strong>${copyHtml(r.quiz_title)}</strong> · ${r.total_questions} Qs · ${r.player_count} player${r.player_count === 1 ? "" : "s"}</div>
      <div class="lobby-list">${playersHtml}</div>
      ${
        r.is_host
          ? `<button type="button" id="arena-start-btn" class="game-btn game-btn-mint full-btn" style="margin-top:12px;">Start Match (${r.player_count})</button>`
          : `<div class="waiting-banner">Waiting for the host to start the match...</div>`
      }
    </div>`;
    return;
  }

  if (r.status === "playing" || r.status === "reveal") {
    const q = r.current_question || { index: 0, total: r.total_questions, prompt: "", options: [] };
    const va = r.viewer_answer;
    const isReveal = r.status === "reveal";
    const pct = r.question_seconds ? Math.round((r.remaining_seconds / r.question_seconds) * 100) : 0;

    const optsHtml = q.options
      .map((opt, oi) => {
        let cls = "arcade-opt";
        if (isReveal) {
          if (oi === q.correct_index) cls += " opt-correct";
          else if (va && va.choice_index === oi && !va.is_correct) cls += " opt-wrong";
          else cls += " opt-dim";
        } else if (va) {
          if (va.choice_index === oi) cls += va.is_correct ? " opt-correct" : " opt-wrong";
          else cls += " opt-dim";
        }
        return `<button type="button" class="${cls}" data-arena-choice="${oi}" ${va || isReveal ? "disabled" : ""}>
          <span class="opt-key">${letters[oi] || oi + 1}</span>
          <span class="opt-text">${copyHtml(opt)}</span>
        </button>`;
      })
      .join("");

    const miniBoard = r.players
      .slice(0, 6)
      .map(
        (p) => `<span class="mini-chip ${p.answered_current ? "locked" : ""}">${playerLabel(p)}: <strong>${p.points}</strong></span>`
      )
      .join("");

    stage.innerHTML = `<div class="card-surface arena-card">
      <div class="card-top">
        <span class="game-tag">Q ${q.index + 1} / ${q.total}</span>
        <div class="card-actions-inline">
          <span class="timer-pill ${r.remaining_seconds <= 5 && !isReveal ? "urgent" : ""}">${isReveal ? "REVEAL" : `${r.remaining_seconds}s`}</span>
          <button type="button" class="secondary arena-leave-btn" style="min-height:28px;padding:2px 8px;font-size:11px;">Exit</button>
        </div>
      </div>
      <div class="battery-bar" style="margin:6px 0 12px;">
        <div class="battery-fill ${r.remaining_seconds <= 5 && !isReveal ? "bar-urgent" : ""}" style="width:${isReveal ? 0 : pct}%"></div>
      </div>
      <h3 class="arcade-prompt">${copyHtml(q.prompt)}</h3>
      ${q.kind === "identification"
        ? (isReveal ? `<p>Answer · ${copyHtml(q.answer)}</p>` : va ? "" : shortAnswerForm("arena"))
        : `<div class="arcade-opts-grid">${optsHtml}</div>`}
      ${
        va
          ? `<div class="feedback-banner ${va.is_correct ? "fb-correct" : "fb-wrong"}">
              ${va.is_correct ? `Correct! +${va.points_earned} pts` : "Not quite. Keep going!"}
              <span class="meta" style="margin:0;color:inherit;"> (${r.answered_count}/${r.player_count} locked in)</span>
            </div>`
          : !isReveal
          ? `<div class="meta" style="margin-top:8px;">${r.answered_count}/${r.player_count} players answered</div>`
          : ""
      }
      ${isReveal && q.explanation ? `<div class="exp-box">${copyHtml(q.explanation)}</div>` : ""}
      <div class="mini-board">${miniBoard}</div>
      ${
        r.is_host && isReveal
          ? `<button type="button" id="arena-next-btn" class="game-btn game-btn-peach full-btn" style="margin-top:12px;">${
              q.index + 1 >= q.total ? "Show Podium" : "Next Question →"
            }</button>`
          : isReveal
          ? `<div class="waiting-banner">Waiting for host to continue...</div>`
          : ""
      }
    </div>`;
    return;
  }

  // Finished podium
  const rows = r.players
    .map(
      (p, i) => `<div class="lb-row ${i === 0 ? "lb-row-top" : ""}">
        <span class="lb-rank">${i + 1}</span>
        <div class="lb-player">
          <strong>${playerLabel(p)}</strong>
          <span class="meta" style="margin:0;">${p.correct_count}/${r.total_questions} correct</span>
        </div>
        <span class="lb-xp">${p.points} pts</span>
      </div>`
    )
    .join("");
  stage.innerHTML = `<div class="card-surface arena-card">
    <div class="card-top">
      <span class="game-tag game-tag-peach">MATCH COMPLETE</span>
      <button type="button" class="secondary arena-leave-btn">Done</button>
    </div>
    <h2 class="arena-title" style="margin-bottom:10px;">Final Standings — ${copyHtml(r.quiz_title)}</h2>
    <div class="lb-list">${rows}</div>
    ${
      r.is_host
        ? `<button type="button" id="arena-start-btn" class="game-btn game-btn-mint full-btn" style="margin-top:12px;">Rematch</button>`
        : `<div class="waiting-banner">Scores saved to the global leaderboard!</div>`
    }
  </div>`;
}

function isStandaloneApp() {
  return (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
    window.navigator.standalone === true;
}

async function copySourceLink(href) {
  try {
    await navigator.clipboard.writeText(href);
    toast("Link copied. Paste it into your browser.");
  } catch (_) {
    window.prompt("Copy this link and open it in your browser.", href);
  }
}

function updateInstallUI() {
  const isStandalone = isStandaloneApp();
  const headerBtn = document.getElementById("install-app-btn");
  const profileBtn = document.getElementById("profile-install-btn");
  const statusEl = document.getElementById("install-status");

  if (headerBtn) headerBtn.classList.toggle("hidden", isStandalone || !deferredInstallPrompt);
  if (profileBtn) {
    profileBtn.disabled = isStandalone;
    profileBtn.textContent = isStandalone ? "App Installed" : "Download / Install App";
  }
  if (statusEl) {
    if (isStandalone) {
      statusEl.textContent = "2Byte Block Hub is installed on this device.";
    } else if (deferredInstallPrompt) {
      statusEl.textContent = "Ready to install on your device for quick offline access.";
    } else {
      statusEl.textContent = "On iPhone/Safari: tap Share → Add to Home Screen. On Android/Chrome: tap ⋮ → Install app.";
    }
  }
}

async function triggerInstall() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice.catch(() => ({ outcome: "dismissed" }));
    if (choice.outcome === "accepted") {
      toast("Installing 2Byte Block Hub...");
    }
    deferredInstallPrompt = null;
    updateInstallUI();
    return;
  }
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  if (isIOS) {
    toast("Tap Share → Add to Home Screen to install.");
  } else {
    toast("Open your browser menu (⋮) and select Install app / Add to Home screen.");
  }
}

function renderAll() {
  renderTasks();
  renderQuizzes();
  renderSubjects();
  renderSchedule();
  renderModules();

  const name = localStorage.getItem(NAME_KEY) || getCachedUser()?.display_name || "";
  let username = "";
  try {
    const u = JSON.parse(localStorage.getItem(USER_KEY) || "null");
    if (u && u.username) username = u.username;
  } catch (_) {}
  const initials = (name || username || "Me").trim().split(/\s+/).slice(0,2).map(word=>Array.from(word)[0]).join("");
  document.getElementById("profile-initials").textContent = initials.toUpperCase();
  document.getElementById("member-name-input").value = name;
  document.getElementById("greeting").textContent = name
    ? `Signed in as ${uiText(name)}${username ? ` (@${username})` : ""}.`
    : "Sign in or register so classmates recognize your quiz scores.";
  updatePushStatus();
  updateInstallUI();
  if (isAdmin) renderAdminUI();
  updateStatus();
}

function getDismissedMsgIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(accountKey(DISMISSED_MSGS_KEY)) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function dismissAdminMessage(msgId) {
  const ids = getDismissedMsgIds();
  if (!ids.includes(msgId)) {
    ids.push(msgId);
    try {
      localStorage.setItem(accountKey(DISMISSED_MSGS_KEY), JSON.stringify(ids.slice(-100)));
    } catch (_) {}
  }
  renderAdminMessagesBar();
}

function getCurrentActivity() {
  if (arenaRoom) {
    const code = arenaRoom.code ? ` (${arenaRoom.code})` : "";
    if (arenaRoom.status === "lobby") return `In Arena Lobby${code}`;
    if (arenaRoom.status === "finished") return `Viewing Battle Results${code}`;
    return `In Live Battle${code}`;
  }
  if (activeQuiz && soloState) {
    if (soloState.practice) return "Private practice";
    const title = String(activeQuiz.title || "Quiz").slice(0, 44);
    return `Taking quiz: ${title}`;
  }
  const pickerModal = document.getElementById("arena-quiz-modal");
  if (pickerModal && !pickerModal.classList.contains("hidden")) {
    return "Choosing a battle quiz";
  }
  if (currentTab === "subjects" && selectedSubjectCode) {
    return `Viewing ${selectedSubjectCode}`;
  }
  if (currentTab === "quizzes") {
    return quizFolderCourse ? `Browsing ${quizFolderCourse} quizzes` : "In Quiz Arcade";
  }
  const map = {
    home: "Checking Updates",
    subjects: "Browsing Subjects",
    schedule: "Viewing Schedule",
    modules: "Viewing Modules",
    "quiz-create": "Creating a quiz",
    profile: "Viewing Profile",
  };
  return map[currentTab] || "Browsing Hub";
}

function renderOnlineNow() {
  const card = document.getElementById("online-now-card");
  const listEl = document.getElementById("online-now-list");
  const countEl = document.getElementById("online-now-count");
  if (!card || !listEl || !countEl) return;

  const list = isAdmin && Array.isArray(onlineUsers) ? onlineUsers : [];
  countEl.textContent = String(list.length);
  if (!isAdmin || !list.length) {
    card.classList.add("hidden");
    listEl.innerHTML = "";
    return;
  }
  card.classList.remove("hidden");
  listEl.innerHTML = list
    .map(
      (u) => `<div class="online-user-chip">
        <span class="online-user-dot" aria-hidden="true"></span>
        <span class="online-user-name">${copyHtml(u.display_name || u.username)}</span>
        <span class="online-user-activity">${escapeHtml(u.activity || "Online")}</span>
      </div>`
    )
    .join("");
}

async function fetchPresence() {
  if (!isAdmin) {
    onlineUsers = [];
    renderOnlineNow();
    return;
  }
  if (!navigator.onLine) return;
  try {
    const res = await fetch("/api/presence");
    if (res.status === 403) { clearManagement(); renderAll(); return; }
    if (!res.ok) return;
    const data = await res.json();
    onlineUsers = Array.isArray(data.online) ? data.online : [];
    renderOnlineNow();
  } catch (_) {}
}

async function sendPresenceHeartbeat() {
  if (!navigator.onLine || !getCachedUser()) return;
  try {
    const res = await fetch("/api/presence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ activity: getCurrentActivity() }),
    });
    if (res.status === 401) return checkNameGate();
    if (res.ok && isAdmin) fetchPresence();
  } catch (_) {}
}

async function refreshArenaActivity() {
  if (currentTab !== "quizzes" || !ownerId || document.hidden || document.querySelector(".arena-hub").hidden) return;
  const el = document.getElementById("arena-activity");
  try {
    if (!navigator.onLine) throw new Error();
    const res = await fetch("/api/arena/activity");
    if (!res.ok) throw new Error();
    const { classmates, lobbies } = await res.json();
    const names = classmates.map(p => playerLabel({ ...p, name: p.display_name })).join(" · ");
    el.innerHTML = `<strong>Online classmates · ${classmates.length}</strong>
      <div class="meta">${names || "No other classmates online yet."}</div>
      <strong>Open rooms</strong>
      ${lobbies.map(r => `<button type="button" class="secondary" data-lobby="${escapeHtml(r.code)}">Join ${copyHtml(r.title)} · @${escapeHtml(r.host)} · ${r.count}/40</button>`).join("") ||
        '<div class="meta">No open rooms. Host a match above.</div>'}`;
  } catch (_) {
    el.textContent = "Connect to see classmates and open rooms.";
  }
}

function startPresenceLoop() {
  setInterval(refreshArenaActivity, 12000);
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = setInterval(() => {
    if (document.visibilityState === "visible" && navigator.onLine) {
      sendPresenceHeartbeat();
    }
  }, 25000);
}

function renderAdminMessagesBar() {
  const bar = document.getElementById("admin-messages-bar");
  if (!bar) return;
  const dismissed = new Set(getDismissedMsgIds());
  const visible = (inboxMessages || []).filter((m) => !dismissed.has(m.id));
  const inbox = planner.messages(visible);
  if (inbox === null) return;
  if (!inbox) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = visible
    .map((m) => {
      const isDirect = Boolean(m.target_user_id);
      const when = formatShortTime(m.created_at);
      return `<div class="admin-msg-banner">
        <div class="admin-msg-banner-body">
          <div class="admin-msg-banner-top">
            <span class="pill ${isDirect ? "pill-today" : "pill-ann"}">${isDirect ? "Direct Message" : "Admin Notice"}</span>
            ${when ? `<span class="meta">${escapeHtml(when)}</span>` : ""}
          </div>
          <div class="admin-msg-banner-title">${copyHtml(m.title || "Message from Admin")}</div>
          <div class="admin-msg-banner-text">${copyHtml(m.body)}</div>
        </div>
        <button type="button" class="secondary admin-msg-dismiss-btn" data-dismiss-msg="${escapeHtml(m.id)}" aria-label="Dismiss message">Dismiss</button>
      </div>`;
    })
    .join("");
}

let _seenMsgIds = new Set();
let _msgsInitialized = false;

async function fetchUserMessages() {
  if (!navigator.onLine) return;
  try {
    const res = await fetch("/api/messages");
    if (!res.ok) return;
    const data = await res.json();
    if (data.owner_id !== ownerId || getCachedUser()?.id !== ownerId) return;
    const next = Array.isArray(data.messages) ? data.messages : [];
    if (_msgsInitialized) {
      const hasNew = next.some((m) => m && m.id && !_seenMsgIds.has(m.id));
      if (hasNew) playNotifyAlert();
    }
    _seenMsgIds = new Set(next.map((m) => m && m.id).filter(Boolean));
    _msgsInitialized = true;
    inboxMessages = next;
    try {localStorage.setItem(accountKey("hub_inbox"),JSON.stringify(next));} catch { /* Memory only */ }
    renderAdminMessagesBar();
  } catch (_) {}
}

async function syncPushSubscriptionIfGranted() {
  if (
    !navigator.onLine ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window) ||
    Notification.permission !== "granted"
  ) {
    return;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (!sub) return;
    const subJson = typeof sub.toJSON === "function" ? sub.toJSON() : sub;
    await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: subJson, member_name: localStorage.getItem(NAME_KEY) || "" }),
    });
  } catch (_) {}
}

const draftFields = ["quiz-title", "quiz-course", "q-kind", "q-prompt", "q-answer", "q-boolean",
  "q-opt-0", "q-opt-1", "q-opt-2", "q-opt-3", "q-explanation", "paste-text", "lecture-text",
  "note-title", "note-course", "note-term"];

function restoreLegacyQueue() {
  const old = readJson(OUTBOX_KEY, null);
  if (!ownerId || !old || !(old.attempts?.length || old.quizzes?.length)) return;
  const button = document.getElementById("recover-queue");
  button.classList.remove("hidden");
  button.onclick = () => {
    const count = old.attempts.length + old.quizzes.length;
    if (!confirm(`This device has ${count} unsynced items from before account separation. Only continue if all of them belong to @${getCachedUser().username}. Sync them now?`)) return;
    outbox.attempts.push(...old.attempts);
    outbox.quizzes.push(...old.quizzes);
    if (!saveLocal()) return;
    localStorage.removeItem(OUTBOX_KEY);
    button.classList.add("hidden");
    syncNow(true);
  };
}

function showQuestionFields() {
  const kind = document.getElementById("q-kind").value;
  document.getElementById("choice-fields").classList.toggle("hidden", kind !== "choice");
  document.getElementById("short-fields").classList.toggle("hidden", kind !== "identification");
  document.getElementById("boolean-fields").classList.toggle("hidden", kind !== "boolean");
}

function saveDraft() {
  if (!ownerId) return false;
  const fields = Object.fromEntries(draftFields.map(id => [id, document.getElementById(id).value]));
  const correct = document.querySelector('input[name="q-correct"]:checked')?.value;
  try {
    localStorage.setItem(draftKey, JSON.stringify({ fields, correct, questions: draftQuestions }));
    document.getElementById("open-create-quiz-btn").textContent = "Resume Draft";
    return true;
  } catch (_) {
    toast("Draft could not be saved. Check device storage.", true);
    return false;
  }
}

function pasteQuestions() {
  const field = document.getElementById("paste-text");
  const items = [];
  for (const line of field.value.split("\n")) {
    if (!line.trim()) continue;
    const [prompt, answer, ...others] = line.split("|").map(v => v.trim());
    if (!prompt || !answer || answer.length > 500 || others.some(v => !v) || others.length > 3) {
      return toast("Use a prompt, answer and up to three alternatives on each line.", true);
    }
    if (others.length) {
      const index = Math.floor(Math.random() * (others.length + 1));
      others.splice(index, 0, answer);
      items.push({ prompt, kind: "choice", options: others, correct_index: index });
    } else if (/^(true|false)$/i.test(answer)) {
      items.push({ prompt, kind: "boolean", options: ["True", "False"], correct_index: Number(/^false$/i.test(answer)) });
    } else {
      items.push({ prompt, kind: "identification", answer, options: [] });
    }
  }
  if (!items.length) return toast("Paste at least one question.", true);
  draftQuestions.push(...items);
  field.value = "";
  saveDraft();
  renderQuizzes();
}

function addDraftQuestion() {
  const prompt = document.getElementById("q-prompt").value.trim();
  const rawOpts = [0, 1, 2, 3].map((i) => document.getElementById(`q-opt-${i}`).value.trim());
  const selectedRadio = document.querySelector('input[name="q-correct"]:checked');
  const selectedIdx = selectedRadio ? Number(selectedRadio.value) : 0;
  const explanation = document.getElementById("q-explanation").value.trim();

  if (!prompt) {
    toast("Enter a question prompt.", true);
    return;
  }

  const compact = [];
  let correctIndex = -1;
  rawOpts.forEach((opt, i) => {
    if (opt) {
      if (i === selectedIdx) correctIndex = compact.length;
      compact.push(opt);
    }
  });

  const kind = document.getElementById("q-kind").value;
  const answer = document.getElementById("q-answer").value.trim();
  if (kind === "identification") {
    if (!answer) return toast("Enter the correct answer.", true);
    draftQuestions.push({ prompt, kind, answer, options: [], explanation });
  } else if (kind === "boolean") {
    draftQuestions.push({ prompt, kind, options: ["True", "False"],
      correct_index: document.getElementById("q-boolean").selectedIndex, explanation });
  } else if (compact.length < 2) {
    toast("Enter at least 2 answer options.", true);
    return;
  } else if (correctIndex === -1) {
    toast("The selected correct option is blank.", true);
    return;
  } else {
    draftQuestions.push({ prompt, kind, options: compact, correct_index: correctIndex, explanation });
  }
  document.getElementById("q-answer").value = "";
  ["q-prompt", "q-opt-0", "q-opt-1", "q-opt-2", "q-opt-3", "q-explanation"].forEach(
    (id) => (document.getElementById(id).value = "")
  );
  const firstRadio = document.querySelector('input[name="q-correct"][value="0"]');
  if (firstRadio) firstRadio.checked = true;
  saveDraft();
  renderQuizzes();
  toast("Question added to draft.");
}

function updateSaveLabel() {
  document.getElementById("save-quiz-btn").textContent =
    document.getElementById("quiz-visibility").value === "published" ? "Publish quiz" : "Save draft";
}

function saveQuizBuilder() {
  if (document.getElementById("quiz-visibility").value === "draft") {
    if (saveDraft()) { showTab("quizzes"); toast("Private draft saved on this device."); }
    return;
  }
  if (document.getElementById("q-prompt").value.trim() || document.getElementById("paste-text").value.trim()) {
    const unfinished = document.getElementById("q-prompt").value.trim() ? "q-prompt" : "paste-text";
    document.getElementById(unfinished).closest("details").open = true;
    document.getElementById(unfinished).focus();
    return toast("Add or clear the unfinished question before publishing.", true);
  }
  const title = document.getElementById("quiz-title").value.trim();
  const course = document.getElementById("quiz-course").value;
  if (!title) {
    toast("Enter a quiz title.", true);
    return;
  }
  if (!course || !buildSubjectsData().some(s => s.code === course)) {
    document.getElementById("quiz-course").focus();
    return toast("Choose a subject before publishing.", true);
  }
  if (!draftQuestions.length) {
    toast("Add at least one question.", true);
    return;
  }

  const newQuiz = {
    id: makeId(),
    title,
    course_code: course,
    source: "student",
    created_by: localStorage.getItem(NAME_KEY) || "Classmate",
    questions: [...draftQuestions],
  };
  cache.quizzes = [newQuiz, ...(cache.quizzes || [])];
  outbox.quizzes = [...(outbox.quizzes || []), newQuiz];
  if (!saveLocal()) {
    cache.quizzes.shift();
    outbox.quizzes.pop();
    return;
  }
  draftQuestions = [];
  lectureBuilder.clear();
  localStorage.removeItem(draftKey);
  document.getElementById("quiz-visibility").value = "draft";
  document.getElementById("open-create-quiz-btn").textContent = "+ Create Quiz";
  document.getElementById("quiz-title").value = "";
  quizFolderCourse = course;
  quizFolderModule = null;
  renderQuizzes();
  updateStatus();
  showTab("quizzes");
  toast("Quiz queued for publication.");
  syncNow();
}

function updateQuizProgress() {
  if (!activeQuiz) return;
  const total = (activeQuiz.questions || []).length;
  let answered = 0;
  for (let i = 0; i < total; i++) {
    if (document.querySelector(`input[name="q${i}"]:checked`)) answered++;
  }
  const pct = total ? Math.round((answered / total) * 100) : 0;
  const fill = document.getElementById("quiz-progress-fill");
  const label = document.getElementById("quiz-progress-text");
  if (fill) fill.style.width = `${pct}%`;
  if (label) label.textContent = `${answered} of ${total} answered`;
}

function startQuiz(quizId) {
  if (!navigator.onLine) return planner.offlinePractice(quizId);
  if (outbox.quizzes.some(q => q.id === quizId)) return toast("Sync this quiz before playing.", true);
  const source = cache.quizzes.find(q=>q.id===quizId);
  if (!source?.questions?.length) return;
  activeQuiz = {...source,questions:source.questions.map(q=>({...q}))};
  beginSoloRun();
}

function practiceDraft() {
  if (!draftQuestions.length) return;
  activeQuiz = {
    title: document.getElementById("quiz-title").value.trim() || "Untitled draft",
    questions: draftQuestions.map(q => q.kind === "identification"
      ? { ...q, options: [q.answer], correct_index: 0 } : { ...q }),
  };
  beginSoloRun(true);
}

function beginSoloRun(practice = false) {
  soloState = {
    practice,
    index: 0,
    score: 0,
    streak: 0,
    bestStreak: 0,
    answered: false,
    lastChoice: null,
    lastCorrect: false,
    xpEarned: 0,
    review: [],
  };
  renderSoloQuestion();
  setQuizFocusLocked(true);
}

function renderSoloQuestion() {
  const runner = document.getElementById("quiz-runner");
  if (!activeQuiz || !soloState) return;
  runner.classList.remove("hidden");
  setQuizFocusLocked(true);

  const total = activeQuiz.questions.length;
  const q = activeQuiz.questions[soloState.index];
  const letters = ["1", "2", "3", "4", "5", "6"];
  const pct = Math.round(((soloState.index + (soloState.answered ? 1 : 0)) / total) * 100);

  const optsHtml = (q.options || [])
    .map((opt, oi) => {
      let cls = "arcade-opt";
      if (soloState.answered) {
        if (oi === q.correct_index) cls += " opt-correct";
        else if (oi === soloState.lastChoice && !soloState.lastCorrect) cls += " opt-wrong";
        else cls += " opt-dim";
      }
      return `<button type="button" class="${cls}" data-solo-choice="${oi}" ${soloState.answered ? "disabled" : ""}>
        <span class="opt-key">${letters[oi] || oi + 1}</span>
        <span class="opt-text">${copyHtml(opt)}</span>
      </button>`;
    })
    .join("");

  runner.innerHTML = `<div class="card-surface runner-card arcade-runner">
    <div class="card-top">
      <div class="card-actions-inline">
        <span class="game-tag">QUESTION ${soloState.index + 1}/${total}</span>
        ${soloState.streak >= 2 ? `<span class="streak-pill">${soloState.streak} in a row</span>` : ""}
      </div>
      <button type="button" id="cancel-quiz-btn" class="secondary">Exit</button>
    </div>
    <div class="meta" style="margin-bottom:6px;">${copyHtml(activeQuiz.title)} · <strong>${soloState.practice ? "Private practice" : soloState.xpEarned + " XP"}</strong></div>
    <div class="battery-bar" style="margin-bottom:14px;">
      <div class="battery-fill" style="width:${pct}%"></div>
    </div>
    <h3 class="arcade-prompt">${copyHtml(q.prompt)}</h3>
    ${q.kind === "identification"
      ? (soloState.answered ? "" : shortAnswerForm("solo"))
      : `<div class="arcade-opts-grid">${optsHtml}</div>`}
    ${
      soloState.answered
        ? `<div class="feedback-banner ${soloState.lastCorrect ? "fb-correct" : "fb-wrong"}">
            ${
              soloState.lastCorrect
                ? (soloState.practice ? "Correct!" : `Nailed it! +${100 + Math.min(60, (soloState.streak - 1) * 15)} XP`)
                : `Correct answer: ${copyHtml(q.options[q.correct_index])}`
            }
          </div>
          ${q.explanation ? `<div class="exp-box">${copyHtml(q.explanation)}</div>` : ""}
          <button type="button" id="solo-next-btn" class="game-btn game-btn-peach full-btn" style="margin-top:12px;">
            ${soloState.index + 1 >= total ? "Finish Quiz" : "Next Question →"}
          </button>`
        : ""
    }
  </div>`;
  runner.querySelector("#solo-answer, #solo-next-btn, [data-solo-choice]:not(:disabled)")?.focus({ preventScroll: true });
}

async function answerSoloChoice(choiceIdx) {
  if (!activeQuiz || !soloState || soloState.answered || soloState.checking) return;
  const q = activeQuiz.questions[soloState.index];
  if (soloState.practice) {
    const normalize = value => String(value).trim().replace(/\s+/g, " ").toLowerCase();
    const correct = q.kind === "identification"
      ? normalize(choiceIdx) === normalize(q.answer) : choiceIdx === q.correct_index;
    return recordSoloAnswer(q, choiceIdx, correct);
  }
  if (!navigator.onLine) return planner.offerPractice();
  arcadeAudio.prepare();
  const run = soloState;
  soloState.checking = true;
  let isCorrect = false;
  try {
    const res = await fetch(`/api/quizzes/${encodeURIComponent(activeQuiz.id)}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question_id: q.id, ...(typeof choiceIdx === "string" ? { answer: choiceIdx } : { choice_index: choiceIdx }) }),
    });
    const data = await res.json().catch(() => ({}));
    if (soloState !== run) return;
    if (!res.ok) {
      if (res.status>=500) planner.offerPractice();
      else toast(data.error || "Unable to verify answer.", true);
      soloState.checking = false;
      return;
    }
    isCorrect = Boolean(data.is_correct);
    if (q.kind === "identification") q.options = [data.answer];
    q.correct_index = data.correct_index;
    q.explanation = data.explanation || "";
  } catch (_) {
    if (soloState !== run) return;
    soloState.checking = false;
    planner.offerPractice();
    return;
  }
  soloState.checking = false;
  recordSoloAnswer(q, choiceIdx, isCorrect);
}

function recordSoloAnswer(q, choiceIdx, isCorrect) {
  soloState.answered = true;
  soloState.lastChoice = choiceIdx;
  soloState.lastCorrect = isCorrect;
  if (isCorrect) {
    soloState.score += 1;
    soloState.streak += 1;
    soloState.bestStreak = Math.max(soloState.bestStreak, soloState.streak);
    soloState.xpEarned += 100 + Math.min(60, (soloState.streak - 1) * 15);
  } else {
    soloState.streak = 0;
  }
  soloState.review.push({ q, chosenIdx: choiceIdx, isCorrect });
  arcadeAudio.answer(isCorrect, soloState.streak);
  renderSoloQuestion();
}

function advanceSoloQuiz() {
  if (!activeQuiz || !soloState) return;
  if (soloState.index + 1 >= activeQuiz.questions.length) {
    finishSoloQuiz();
    return;
  }
  soloState.index += 1;
  soloState.answered = false;
  soloState.lastChoice = null;
  soloState.lastCorrect = false;
  renderSoloQuestion();
}

function saveSoloAttempt(score, total, missedQuestions) {
  const attempt = {
    client_attempt_id: makeId(),
    quiz_id: activeQuiz.id,
    quiz_title: activeQuiz.title,
    user_id: ownerId, username: getCachedUser()?.username,
    member_name: localStorage.getItem(NAME_KEY) || "Anonymous",
    score,
    total,
    submitted_at: new Date().toISOString(),
  };
  cache.attempts = [attempt, ...(cache.attempts || [])];
  outbox.attempts = [...(outbox.attempts || []), attempt];
  saveLocal();

  saveMissedQuestions(activeQuiz.id, missedQuestions);
}

function finishSoloQuiz() {
  arcadeAudio.play("celebrate");
  const { score, bestStreak, review, practice } = soloState;
  const total = activeQuiz.questions.length;
  const pct = total ? Math.round((score / total) * 100) : 0;
  const tier = pct >= 80 ? "score-high" : pct >= 50 ? "score-mid" : "score-low";
  const rankLabel = pct === 100 ? "PERFECT RUN!" : pct >= 80 ? "GREAT JOB!" : pct >= 50 ? "NICE TRY!" : "LEVEL UP NEXT RUN!";
  const xpBonus = score * 100 + 20;
  const missedQuestions = review.filter((r) => !r.isCorrect).map((r) => r.q);
  if (!practice) saveSoloAttempt(score, total, missedQuestions);
  else if (review.some(r=>r.q.reviewKey)) planner.recordReview(review);
  const retryQuizId = activeQuiz.id;

  const runner = document.getElementById("quiz-runner");
  runner.innerHTML = `<div class="card-surface runner-card arcade-runner">
    <div class="card-top">
      <span class="game-tag game-tag-peach">${rankLabel}</span>
      <button type="button" id="cancel-quiz-btn" class="secondary">Done</button>
    </div>
    <div class="score-summary">
      <span class="score-big"><span id="score-num">0</span>/${total}</span>
      <span class="xp-gain-pill">${practice ? "Private practice" : "+" + xpBonus + " XP"}</span>
      ${bestStreak >= 2 ? `<span class="streak-pill">Best ${bestStreak}</span>` : ""}
    </div>
    <div class="meta" style="margin-bottom:8px;">${pct}% accuracy · ${practice ? "This run stays off the leaderboard" : navigator.onLine ? "Saved & syncing" : "Saved offline"}</div>
    <div class="battery-bar" style="margin-bottom:14px;">
      <div id="score-bar-fill" class="battery-fill ${tier}" style="width:0%"></div>
    </div>
    ${
      practice ? '<button type="button" class="secondary full-btn" id="practice-again">Practice again</button>' : missedQuestions.length
        ? `<button type="button" id="retry-missed-summary-btn" class="game-btn game-btn-maroon full-btn" style="margin-bottom:12px;" data-retry-quiz-id="${escapeHtml(retryQuizId)}">
             Retry ${missedQuestions.length} Wrong Answer${missedQuestions.length === 1 ? "" : "s"} Only
           </button>`
        : ""
    }
    ${review
      .map(({ q, chosenIdx, isCorrect }, i) => {
        const chosenText = typeof chosenIdx === "string" ? chosenIdx : chosenIdx === null ? "No answer" : q.options[chosenIdx];
        const correctText = q.options[q.correct_index];
        return `<div class="review-item ${isCorrect ? "correct" : "wrong"}" style="--i:${i}">
          <div><strong>${i + 1}. ${copyHtml(q.prompt)}</strong></div>
          <div class="meta" style="margin:4px 0 0;">Your answer: ${copyHtml(chosenText)}</div>
          ${isCorrect ? "" : `<div class="meta" style="margin:2px 0 0;">Correct answer: ${copyHtml(correctText)}</div>`}
          ${q.explanation ? `<div class="meta" style="margin:2px 0 0;">${copyHtml(q.explanation)}</div>` : ""}
        </div>`;
      })
      .join("")}
  </div>`;

  const scoreEl = document.getElementById("score-num");
  const replay = activeQuiz;
  runner.querySelector("#practice-again")?.addEventListener("click", () => {
    activeQuiz = replay;
    beginSoloRun(true);
  });
  if (scoreEl) animateScoreValue(scoreEl, score);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const bar = document.getElementById("score-bar-fill");
      if (bar) bar.style.width = `${pct}%`;
    });
  });

  activeQuiz = null;
  soloState = null;
  if (practice) {
    runner.scrollTop = 0;
    return;
  }
  renderQuizzes();
  fetchLeaderboard();
  updateStatus();
  runner.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  syncNow();
}

function closeQuizRunner() {
  activeQuiz = null;
  soloState = null;
  const runner = document.getElementById("quiz-runner");
  runner.classList.add("hidden");
  runner.innerHTML = "";
  if (!arenaRoom) setQuizFocusLocked(false);
}

function animateScoreValue(el, target) {
  const prefersReduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReduced || target <= 0) {
    el.textContent = String(target);
    return;
  }
  const duration = 420;
  const start = performance.now();
  function frame(now) {
    const t = Math.min(1, (now - start) / duration);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = String(Math.round(target * eased));
    if (t < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function submitQuiz() {
  if (!activeQuiz) return;
  const questions = activeQuiz.questions || [];
  let unanswered = 0;
  let score = 0;
  const review = questions.map((q, i) => {
    const picked = document.querySelector(`input[name="q${i}"]:checked`);
    const chosenIdx = picked ? Number(picked.value) : null;
    if (chosenIdx === null) unanswered++;
    const isCorrect = chosenIdx === q.correct_index;
    if (isCorrect) score++;
    return { q, chosenIdx, isCorrect };
  });

  if (unanswered > 0 && !confirm(`${unanswered} question(s) unanswered. Submit anyway?`)) {
    return;
  }

  arcadeAudio.play("celebrate");
  const total = questions.length;
  const pct = total ? Math.round((score / total) * 100) : 0;
  const tier = pct >= 80 ? "score-high" : pct >= 50 ? "score-mid" : "score-low";
  const attempt = {
    client_attempt_id: makeId(),
    quiz_id: activeQuiz.id,
    quiz_title: activeQuiz.title,
    user_id: ownerId, username: getCachedUser()?.username,
    member_name: localStorage.getItem(NAME_KEY) || "Anonymous",
    score,
    total,
    submitted_at: new Date().toISOString(),
  };
  cache.attempts = [attempt, ...(cache.attempts || [])];
  outbox.attempts = [...(outbox.attempts || []), attempt];
  saveLocal();

  const runner = document.getElementById("quiz-runner");
  runner.innerHTML = `<div class="card-surface runner-card">
    <div class="card-top">
      <h2 style="margin:0;font-size:18px;">Quiz Result</h2>
      <button type="button" id="cancel-quiz-btn" class="secondary">Done</button>
    </div>
    <div class="score-summary">
      <span class="score-big"><span id="score-num">0</span>/${total}</span>
      <span class="meta">${pct}% · ${navigator.onLine ? "Saved & syncing" : "Saved offline"}</span>
    </div>
    <div class="progress-track" style="margin-bottom:14px;">
      <div id="score-bar-fill" class="progress-fill ${tier}"></div>
    </div>
    ${review
      .map(({ q, chosenIdx, isCorrect }, i) => {
        const chosenText = typeof chosenIdx === "string" ? chosenIdx : chosenIdx === null ? "No answer" : q.options[chosenIdx];
        const correctText = q.options[q.correct_index];
        return `<div class="review-item ${isCorrect ? "correct" : "wrong"}" style="--i:${i}">
          <div><strong>${i + 1}. ${copyHtml(q.prompt)}</strong></div>
          <div class="meta" style="margin:4px 0 0;">Your answer: ${copyHtml(chosenText)}</div>
          ${isCorrect ? "" : `<div class="meta" style="margin:2px 0 0;">Correct answer: ${copyHtml(correctText)}</div>`}
          ${q.explanation ? `<div class="meta" style="margin:2px 0 0;">${copyHtml(q.explanation)}</div>` : ""}
        </div>`;
      })
      .join("")}
  </div>`;

  const scoreEl = document.getElementById("score-num");
  if (scoreEl) animateScoreValue(scoreEl, score);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const bar = document.getElementById("score-bar-fill");
      if (bar) bar.style.width = `${pct}%`;
    });
  });

  activeQuiz = null;
  renderQuizzes();
  updateStatus();
  runner.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  syncNow();
}

async function persistMemberName(name) {
  localStorage.setItem(NAME_KEY, name);
  const cachedUser = getCachedUser();
  if (cachedUser) {
    setCachedUser({ ...cachedUser, display_name: name });
  }
  renderAll();
  if (navigator.onLine) {
    try {
      const res = await fetch("/api/member", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: localStorage.getItem(MEMBER_ID_KEY) || "", display_name: name }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.id) localStorage.setItem(MEMBER_ID_KEY, data.id);
      }
    } catch (_) {}
  }
}

async function saveName() {
  const name = document.getElementById("member-name-input").value.trim();
  if (name.length < 2) {
    toast("Please enter a display name (at least 2 characters).", true);
    return;
  }
  await persistMemberName(name);
  if (compactScreen.matches) document.getElementById("edit-name").open=false;
  toast("Display name saved.");
}

function setAppLocked(locked) {
  document.body.classList.toggle("gate-locked", locked);
  const shell = document.querySelector(".app-shell");
  const bottomNav = document.querySelector(".bottom-nav");
  [shell, bottomNav].forEach((el) => {
    if (!el) return;
    if (locked) {
      el.setAttribute("inert", "");
      el.setAttribute("aria-hidden", "true");
    } else {
      el.removeAttribute("inert");
      el.removeAttribute("aria-hidden");
    }
  });
}

function getCachedUser() {
  try {
    const u = JSON.parse(localStorage.getItem(USER_KEY) || "null");
    if (u && u.id && u.username && u.display_name) return u;
  } catch (_) {}
  return null;
}

function setCachedUser(user) {
  if (!user) {
    localStorage.removeItem(USER_KEY);
    return;
  }
  const { id, username, display_name } = user;
  localStorage.setItem(USER_KEY, JSON.stringify({ id, username, display_name }));
  localStorage.setItem(NAME_KEY, user.display_name);
  localStorage.setItem(MEMBER_ID_KEY, user.id);
}

function setAuthMode(mode) {
  const isRegister = mode === "register";
  document.getElementById("reset-error").classList.add("hidden");
  document.getElementById("auth-reset-form").classList.toggle("hidden", mode !== "reset");
  const loginTab = document.getElementById("auth-tab-login");
  const regTab = document.getElementById("auth-tab-register");
  const loginForm = document.getElementById("auth-login-form");
  const regForm = document.getElementById("auth-register-form");
  const loginErr = document.getElementById("auth-login-error");
  const regErr = document.getElementById("auth-register-error");
  if (!loginTab || !regTab || !loginForm || !regForm) return;

  loginTab.classList.toggle("active", !isRegister);
  loginTab.setAttribute("aria-selected", String(!isRegister));
  regTab.classList.toggle("active", isRegister);
  regTab.setAttribute("aria-selected", String(isRegister));
  loginForm.classList.toggle("hidden", mode !== "login");
  regForm.classList.toggle("hidden", !isRegister);
  if (loginErr) loginErr.classList.add("hidden");
  if (regErr) regErr.classList.add("hidden");
}

function showAuthGate(mode = "login") {
  const gate = document.getElementById("name-gate");
  if (!gate) return;
  setAuthMode(mode);
  gate.classList.remove("hidden", "leaving");
  setAppLocked(true);
  const focusId = mode === "register" ? "reg-name" : "login-username";
  const input = document.getElementById(focusId);
  if (input) setTimeout(() => input.focus(), 80);
}

async function checkNameGate() {
  const cachedUser = getCachedUser();
  if (cachedUser) {
    const gate = document.getElementById("name-gate");
    if (gate) gate.classList.add("hidden");
    setAppLocked(false);
  } else {
    showAuthGate("login");
  }

  if (!navigator.onLine) return;
  try {
    const pending = localStorage.getItem("sd2b_logout_pending");
    if (pending) {
      const res = await logoutRequest(pending);
      if (!res.ok) return;
      localStorage.removeItem("sd2b_logout_pending");
    }
    const res = await fetch("/api/auth/me");
    if (!res.ok) return;
    const data = await res.json();
    if (data.authenticated && data.user) {
      setCachedUser(data.user);
      if (ownerId !== data.user.id) return location.reload();
      if (data.user.role === "admin" && !isAdmin) loadManagement().catch(() => clearManagement());
      if (data.user.role !== "admin" && isAdmin) clearManagement();
      const gate = document.getElementById("name-gate");
      if (gate) gate.classList.add("hidden");
      setAppLocked(false);
      renderAll();
    } else if (!cachedUser) {
      showAuthGate("login");
    } else {
      // Session expired on server; clear cached user so user can sign back in
      clearManagement();
      setCachedUser(null);
      localStorage.removeItem(NAME_KEY);
      localStorage.removeItem(MEMBER_ID_KEY);
      location.reload();
    }
  } catch (_) {}
}

async function handleAuthLogin(event) {
  event.preventDefault();
  const userInput = document.getElementById("login-username");
  const passInput = document.getElementById("login-password");
  const errorEl = document.getElementById("auth-login-error");
  const btn = document.getElementById("auth-login-btn");

  const username = (userInput.value || "").trim().toLowerCase();
  const password = passInput.value || "";

  if (!username || !password) {
    errorEl.textContent = "Enter both username and password.";
    errorEl.classList.remove("hidden");
    return;
  }
  if (!navigator.onLine) {
    errorEl.textContent = "You must be online to log in.";
    errorEl.classList.remove("hidden");
    return;
  }

  errorEl.classList.add("hidden");
  btn.disabled = true;
  btn.textContent = "Logging in...";
  try {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.user) {
      errorEl.textContent = data.error || "Login failed.";
      errorEl.classList.remove("hidden");
      return;
    }
    passInput.value = "";
    localStorage.removeItem("sd2b_logout_pending");
    setCachedUser(data.user);
    location.reload();
  } catch (_) {
    errorEl.textContent = "Unable to reach server.";
    errorEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Log In";
  }
}

async function handleAuthRegister(event) {
  event.preventDefault();
  const nameInput = document.getElementById("reg-name");
  const userInput = document.getElementById("reg-username");
  const passInput = document.getElementById("reg-password");
  const confirmInput = document.getElementById("reg-password-confirm");
  const errorEl = document.getElementById("auth-register-error");
  const btn = document.getElementById("auth-register-btn");

  const display_name = (nameInput.value || "").trim().replace(/\s+/g, " ");
  const username = (userInput.value || "").trim().toLowerCase();
  const password = passInput.value || "";
  const confirm = confirmInput.value || "";

  if (display_name.length < 2) {
    errorEl.textContent = "Please enter a display name (at least 2 characters).";
    errorEl.classList.remove("hidden");
    nameInput.focus();
    return;
  }
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    errorEl.textContent = "Username must be 3–32 chars (letters, numbers, ., _, -).";
    errorEl.classList.remove("hidden");
    userInput.focus();
    return;
  }
  if (password.length < 6) {
    errorEl.textContent = "Password must be at least 6 characters.";
    errorEl.classList.remove("hidden");
    passInput.focus();
    return;
  }
  if (password !== confirm) {
    errorEl.textContent = "Passwords do not match.";
    errorEl.classList.remove("hidden");
    confirmInput.focus();
    return;
  }
  if (!navigator.onLine) {
    errorEl.textContent = "You must be online to create an account.";
    errorEl.classList.remove("hidden");
    return;
  }

  errorEl.classList.add("hidden");
  btn.disabled = true;
  btn.textContent = "Creating account...";
  try {
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name, username, password, invite_code: document.getElementById("reg-invite").value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.user) {
      errorEl.textContent = data.error || "Registration failed.";
      errorEl.classList.remove("hidden");
      return;
    }
    passInput.value = "";
    confirmInput.value = "";
    localStorage.removeItem("sd2b_logout_pending");
    setCachedUser(data.user);
    location.reload();
  } catch (_) {
    errorEl.textContent = "Unable to reach server.";
    errorEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Create Account";
  }
}

function logoutRequest(endpoint) {
  return fetch("/api/auth/logout", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
}

async function handleAuthLogout() {
  clearManagement();
  let endpoint = "";
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    endpoint = sub?.endpoint || "";
  } catch (_) {}
  try {
    const res = await logoutRequest(endpoint);
    if (!res.ok) throw new Error();
  } catch (_) {
    localStorage.setItem("sd2b_logout_pending", endpoint || "1");
  }
  setCachedUser(null);
  localStorage.removeItem(NAME_KEY);
  localStorage.removeItem(MEMBER_ID_KEY);
  location.reload();
}

function applyTheme(theme) {
  const isDark = theme === "dark";
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  localStorage.setItem(THEME_KEY, isDark ? "dark" : "light");
  const toggle = document.getElementById("theme-toggle-btn");
  toggle.title = isDark ? "Switch to light mode" : "Switch to dark mode";
  toggle.setAttribute("aria-label", toggle.title);
  const btn = document.getElementById("profile-theme-btn");
  if (btn) btn.textContent = isDark ? "Switch to Light Mode" : "Switch to Dark Mode";
  const status = document.getElementById("theme-status");
  if (status) status.textContent = isDark ? "Dark mode is active." : "Light mode is active.";
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(saved || (prefersDark ? "dark" : "light"));
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  applyTheme(current === "dark" ? "light" : "dark");
}

function quizShortcut(e) {
  if (e.repeat || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
      e.target.closest("input, select, textarea, [contenteditable=true]")) return;
  if (e.target.closest("#fc-flip-area") && ["Enter", " "].includes(e.key)) {
    e.preventDefault();
    e.target.closest("#fc-flip-area").click();
    document.getElementById("fc-flip-area")?.focus();
    return;
  }
  if ((!soloState && !arenaRoom) || flashcardState || document.body.classList.contains("gate-locked")) return;
  const mode = arenaRoom ? "arena" : "solo";
  let button;
  if (/^[1-4]$/.test(e.key)) {
    button = document.querySelector(`[data-${mode}-choice="${Number(e.key) - 1}"]:not(:disabled)`);
  } else if (e.key === "Enter") {
    if (e.target.closest("button")) return;
    button = document.getElementById(mode + "-next-btn");
  }
  if (button) {
    e.preventDefault();
    button.click();
  }
}

function bindEvents() {
  document.getElementById("modules-list").addEventListener("toggle", async event => {
    const details = event.target;
    if (!details.open || !details.dataset.noteUrl) return;
    const body = details.querySelector(".body-text");
    body.textContent = "Loading notes…";
    try {
      const response = await library.read(details.dataset.noteUrl);
      if (!response.ok) throw new Error();
      body.textContent = await response.text();
    } catch (_) {
      body.textContent = "Notes unavailable. Reconnect and try again.";
    }
  }, true);
  document.addEventListener("keydown", quizShortcut);
  document.getElementById("modules-list").addEventListener("click", e => {
    const button = e.target.closest("[data-cache-file]");
    if (button) library.toggle(button.dataset.cacheFile);
  });
  document.addEventListener("submit", e => {
    if (!e.target.matches(".short-answer")) return;
    e.preventDefault();
    const answer = e.target.elements.answer.value.trim();
    if (!answer) return;
    if (e.target.dataset.mode === "arena") arenaSubmitAnswer(answer);
    else answerSoloChoice(answer);
  });
  restoreLegacyQueue();
  populateSubjectPickers(buildSubjectsData());
  if (savedDraft.fields) {
    draftFields.forEach(id => { document.getElementById(id).value = savedDraft.fields[id] || ""; });
    const radio = document.querySelectorAll('input[name="q-correct"]')[Number(savedDraft.correct)];
    if (radio) radio.checked = true;
    document.getElementById("open-create-quiz-btn").textContent = "Resume Draft";
  }
  lectureBuilder.init();
  document.getElementById("quiz-visibility").addEventListener("change", updateSaveLabel);
  const methods = document.querySelectorAll('[name="question-method"]');
  for (const method of methods) {
    method.addEventListener("toggle", () => {
      if (method.open) methods.forEach(other => { if (other !== method) other.open = false; });
    });
  }
  if (document.getElementById("q-explanation").value) document.getElementById("explanation-panel").open = true;
  if (document.getElementById("q-prompt").value) document.getElementById("write-question").open = true;
  else if (document.getElementById("paste-text").value) document.querySelector(".paste-questions").open = true;
  document.getElementById("practice-draft").addEventListener("click", practiceDraft);
  showQuestionFields();
  document.getElementById("q-kind").addEventListener("change", showQuestionFields);
  document.getElementById("tab-quiz-create").addEventListener("input", saveDraft);
  document.getElementById("paste-add").addEventListener("click", pasteQuestions);
  document.getElementById("auth-reset-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const error = document.getElementById("reset-error");
    error.classList.add("hidden");
    if (!form.reportValidity()) return;
    try {
      const res = await fetch("/api/auth/reset", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      if (!res.ok) {
        error.textContent = (await res.json()).error || "Unable to reset the password.";
        error.classList.remove("hidden");
        return;
      }
      form.reset();
      error.textContent = "";
      showAuthGate();
      toast("Password updated. Sign in with your new password.");
    } catch (_) {
      error.textContent = "Connect to reset your password.";
      error.classList.remove("hidden");
    }
  });
  document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setAuthMode(btn.dataset.authMode));
  });
  document.getElementById("auth-login-form").addEventListener("submit", handleAuthLogin);
  document.getElementById("auth-register-form").addEventListener("submit", handleAuthRegister);
  document.getElementById("logout-btn").addEventListener("click", handleAuthLogout);
  arcadeAudio.bindToggle();
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => showTab(btn.dataset.tab));
  });

  const filterButton = document.getElementById("filter-toggle");
  filterButton.onclick = () => {
    const expanded = document.getElementById("more-filters").classList.toggle("expanded");
    filterButton.setAttribute("aria-expanded", String(expanded));
  };
  document.getElementById("quiz-course-select").onchange = e => {
    quizCourseFilter = e.target.value;
    renderQuizzes();
    revealRows("#quizzes-list");
  };
  document.querySelectorAll(".chip[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (currentFilter === btn.dataset.filter) return;
      currentFilter = btn.dataset.filter;
      document.querySelectorAll(".chip[data-filter]").forEach(b => {
        b.classList.toggle("active", b === btn);
        b.setAttribute("aria-pressed", String(b === btn));
      });
      renderTasks();
      revealRows("#tasks-list");
    });
  });

  const hideDoneBtn = document.getElementById("hide-done-btn");
  if (hideDoneBtn) {
    hideDoneBtn.addEventListener("click", () => {
      hideDoneTasks = !hideDoneTasks;
      hideDoneBtn.classList.toggle("active", hideDoneTasks);
      hideDoneBtn.setAttribute("aria-pressed", String(hideDoneTasks));
      renderTasks();
    });
  }

  const hideOverdueBtn = document.getElementById("hide-overdue-btn");
  if (hideOverdueBtn) {
    hideOverdueBtn.addEventListener("click", () => {
      hideOverdueTasks = !hideOverdueTasks;
      hideOverdueBtn.classList.toggle("active", hideOverdueTasks);
      hideOverdueBtn.setAttribute("aria-pressed", String(hideOverdueTasks));
      renderTasks();
    });
  }

  document.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-task-state]");
    if (cb) {
      const scope = cb.closest("#subject-detail, #tasks-list");
      setTaskState(cb.dataset.taskState, cb.value);
      if (scope) Array.from(scope.querySelectorAll("[data-task-state]"))
        .find(item => item.dataset.taskState === cb.dataset.taskState)?.focus({preventScroll:true});
    }
  });

  const quizSearchEl = document.getElementById("quiz-library-search");
  if (quizSearchEl) {
    quizSearchEl.addEventListener("input", (e) => {
      quizSearchQuery = e.target.value || "";
      renderQuizzes();
    });
  }

  document.addEventListener("click", (e) => {
    const coursePill = e.target.closest("[data-quiz-course-pill]");
    if (coursePill) {
      quizCourseFilter = coursePill.dataset.quizCoursePill || "";
      renderQuizzes();
      return;
    }
    const fcOpen = e.target.closest("[data-flashcards-id]");
    if (fcOpen) {
      openFlashcards(fcOpen.dataset.flashcardsId);
      return;
    }
    const retryBtn = e.target.closest("[data-retry-quiz-id]");
    if (retryBtn) {
      if (!navigator.onLine) return planner.offlinePractice(retryBtn.dataset.retryQuizId, true);
      startRetryMissedQuiz(retryBtn.dataset.retryQuizId);
      return;
    }
    if (flashcardState) {
      if (e.target.closest("#fc-close-btn")) {
        flashcardState = null;
        closeQuizRunner();
        return;
      }
      if (e.target.closest("#fc-flip-area") || e.target.closest("#fc-toggle-btn")) {
        flashcardState.flipped = !flashcardState.flipped;
        arcadeAudio.play("tap");
        renderFlashcard();
        return;
      }
      if (e.target.closest("#fc-prev-btn") && flashcardState.index > 0) {
        flashcardState.index -= 1;
        flashcardState.flipped = false;
        renderFlashcard();
        return;
      }
      if (e.target.closest("#fc-next-btn") && flashcardState.index + 1 < flashcardState.cards.length) {
        flashcardState.index += 1;
        flashcardState.flipped = false;
        renderFlashcard();
        return;
      }
      if (e.target.closest("#fc-shuffle-btn")) {
        for (let i = flashcardState.cards.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [flashcardState.cards[i], flashcardState.cards[j]] = [flashcardState.cards[j], flashcardState.cards[i]];
        }
        flashcardState.index = 0;
        flashcardState.flipped = false;
        renderFlashcard();
      }
    }
  });

  document.getElementById("sync-btn").addEventListener("click", () => syncNow(true));
  document.getElementById("header-sync-btn").addEventListener("click", () => syncNow(true));
  document.getElementById("add-question-btn").addEventListener("click", addDraftQuestion);
  document.getElementById("save-quiz-btn").addEventListener("click", saveQuizBuilder);
  document.getElementById("save-name-btn").addEventListener("click", saveName);
  document.getElementById("theme-toggle-btn").addEventListener("click", toggleTheme);
  document.getElementById("profile-theme-btn").addEventListener("click", toggleTheme);
  document.getElementById("enable-push-btn").addEventListener("click", enablePush);
  document.getElementById("install-app-btn").addEventListener("click", triggerInstall);
  document.getElementById("profile-install-btn").addEventListener("click", triggerInstall);
  document.addEventListener("click", (e) => {
    if (e.target.closest("#banner-sync-now-btn")) syncNow(true);
  });
  document.getElementById("arena-activity").addEventListener("click", (e) => {
    const room = e.target.closest("[data-lobby]");
    if (!room) return;
    document.getElementById("arena-join-code").value = room.dataset.lobby;
    joinArenaRoom();
  });
  document.getElementById("arena-create-btn").addEventListener("click", () => createArenaRoom());
  document.getElementById("arena-join-btn").addEventListener("click", joinArenaRoom);
  document.getElementById("arena-quiz-picker-btn").addEventListener("click", openArenaQuizPicker);
  document.getElementById("arena-quiz-modal-close").addEventListener("click", closeArenaQuizPicker);
  document.getElementById("arena-quiz-search").addEventListener("input", (e) => {
    arenaPickerQuery = e.target.value;
    renderArenaQuizPickerModal();
  });
  document.getElementById("arena-quiz-modal").addEventListener("click", (e) => {
    if (e.target.closest("[data-close-quiz-picker]")) {
      closeArenaQuizPicker();
      return;
    }
    const chip = e.target.closest("[data-picker-course]");
    if (chip) {
      arenaPickerCourse = chip.dataset.pickerCourse;
      renderArenaQuizPickerModal();
      return;
    }
    const opt = e.target.closest("[data-select-arena-quiz]");
    if (opt) {
      const hiddenInput = document.getElementById("arena-quiz-select");
      if (hiddenInput) hiddenInput.value = opt.dataset.selectArenaQuiz;
      updateArenaQuizPickerTrigger();
      closeArenaQuizPicker();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeArenaQuizPicker();
  });
  document.getElementById("leaderboard-filter").addEventListener("change", (e) => {
    leaderboardQuizFilter = e.target.value;
    fetchLeaderboard(leaderboardQuizFilter);
  });

  document.addEventListener("click", (e) => {
    const dismissMsgBtn = e.target.closest("[data-dismiss-msg]");
    if (dismissMsgBtn) {
      dismissAdminMessage(dismissMsgBtn.dataset.dismissMsg);
      return;
    }

    const copyBtn = e.target.closest(".copy-source");
    if (copyBtn) {
      copySourceLink(copyBtn.parentElement.querySelector("a.inline-link").href);
      return;
    }
    const source = e.target.closest(".task-card a.inline-link");
    if (source && isStandaloneApp() && /Android/i.test(navigator.userAgent) &&
        source.protocol === "https:" && source.origin !== location.origin &&
        !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
      // Keep the real href for long-press and pass the original URL as Chrome's fallback.
      e.preventDefault();
      const href = source.href;
      location.assign("intent://" + href.slice("https://".length) +
        "#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=" +
        encodeURIComponent(href) + ";end");
      return;
    }
    if (e.target.closest("[data-work-list]")) {
      if (!hideDoneTasks) document.getElementById("hide-done-btn").click();
      if (hideOverdueTasks) document.getElementById("hide-overdue-btn").click();
      document.querySelector('[data-filter="task"]').click();
      document.querySelector("#tab-home .toolbar").scrollIntoView({block:"start"});
      return;
    }
    const moreBtn = e.target.closest(".read-more-btn");
    if (moreBtn) {
      const body = moreBtn.previousElementSibling;
      if (body && body.classList.contains("body-text")) {
        const expanded = !body.classList.toggle("clamped");
        moreBtn.textContent = expanded ? "Show less" : "Read more";
        moreBtn.setAttribute("aria-expanded", String(expanded));
      }
      return;
    }

    const openSubj = e.target.closest("[data-open-subject]");
    if (openSubj) {
      openSubject(openSubj.dataset.openSubject);
      return;
    }

    if (e.target.closest("#back-to-subjects-btn")) {
      selectedSubjectCode = null;
      showTab("subjects");
      renderSubjects();
      revealRows("#subjects-grid");
      return;
    }

    const subjTabBtn = e.target.closest("[data-subj-tab]");
    if (subjTabBtn) {
      if (subjectSubTab === subjTabBtn.dataset.subjTab) return;
      subjectSubTab = subjTabBtn.dataset.subjTab;
      renderSubjects();
      revealRows("#subject-detail .subj-section > div");
      document.querySelector("#subject-detail .chip.active")?.focus({preventScroll:true});
      return;
    }

    // Allow starting quizzes directly from a Subject Detail Page
    const subjQuizBtn = e.target.closest("#subject-detail .start-quiz-btn");
    if (subjQuizBtn) {
      showTab("quizzes");
      startQuiz(subjQuizBtn.dataset.quizId);
    }
  });

  document.getElementById("open-create-quiz-btn").addEventListener("click", () => showTab("quiz-create"));
  document.getElementById("back-from-create-btn").addEventListener("click", () => showTab("quizzes"));
  document.getElementById("quizzes-list").addEventListener("click", (e) => {
    if (e.target.closest(".admin-delete-btn")) return;
    const folder = e.target.closest("[data-open-quiz-course], [data-open-quiz-module]");
    if (folder) {
      if (folder.hasAttribute("data-open-quiz-course")) {
        quizFolderCourse = folder.dataset.openQuizCourse;
        quizFolderModule = null;
      } else {
        quizFolderModule = folder.dataset.openQuizModule;
      }
      renderQuizzes();
      revealRows("#quizzes-list");
      return;
    }
    const startBtn = e.target.closest(".start-quiz-btn");
    if (startBtn) {
      startQuiz(startBtn.dataset.quizId);
      return;
    }
    const hostBtn = e.target.closest(".host-stage-btn");
    if (hostBtn) createArenaRoom(hostBtn.dataset.hostQuizId);
  });

  document.getElementById("quizzes-list").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest(".admin-delete-btn")) return;
    const folder = e.target.closest("[data-open-quiz-course], [data-open-quiz-module]");
    if (folder) {
      e.preventDefault();
      folder.click();
    }
  });

  document.getElementById("quiz-breadcrumb").addEventListener("click", (e) => {
    const crumb = e.target.closest("[data-crumb]");
    if (!crumb) return;
    if (crumb.dataset.crumb === "root") {
      quizFolderCourse = null;
      quizFolderModule = null;
    } else if (crumb.dataset.crumb === "course") {
      quizFolderModule = null;
    }
    renderQuizzes();
    revealRows("#quizzes-list");
  });

  document.getElementById("arena-stage").addEventListener("click", (e) => {
    if (e.target.closest(".arena-leave-btn")) {
      arenaLeaveRoom();
      return;
    }
    if (e.target.closest("#arena-start-btn")) {
      arenaStartMatch();
      return;
    }
    if (e.target.closest("#arena-next-btn")) {
      arenaNextQuestion();
      return;
    }
    const choiceBtn = e.target.closest("[data-arena-choice]");
    if (choiceBtn) arenaSubmitAnswer(Number(choiceBtn.dataset.arenaChoice));
  });

  document.getElementById("draft-list").addEventListener("click", (e) => {
    const btn = e.target.closest(".remove-draft-btn");
    if (btn) {
      draftQuestions.splice(Number(btn.dataset.idx), 1);
      saveDraft();
      renderQuizzes();
    }
  });

  const runner = document.getElementById("quiz-runner");
  runner.addEventListener("click", (e) => {
    if (e.target.closest("#cancel-quiz-btn")) {
      closeQuizRunner();
      return;
    }
    if (e.target.closest("#solo-next-btn")) {
      advanceSoloQuiz();
      return;
    }
    const choiceBtn = e.target.closest("[data-solo-choice]");
    if (choiceBtn) answerSoloChoice(Number(choiceBtn.dataset.soloChoice));
  });

  compactScreen.addEventListener("change", updateStatus);
  window.addEventListener("online", async () => { await checkNameGate(); if(ownerId) fetchUserMessages(); syncNow(false); });
  window.addEventListener("storage", (e) => {
    if (e.key === tracker.storageKey && e.newValue === localStorage.getItem(e.key)) {
      tracker.reload();
      renderAll();
    }
    if (e.key === USER_KEY && ownerId !== (getCachedUser()?.id || "")) location.reload();
  });
  window.addEventListener("offline", () => { clearManagement(); renderAll(); });
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    updateInstallUI();
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    updateInstallUI();
    toast("2Byte Block Hub installed!");
  });
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("SW register failed:", err));
}

const fontSheet = document.getElementById("app-font");
if (fontSheet) fontSheet.media = "all";
initTheme();
library.init();
planner.init();
bindEvents();
checkNameGate();
library.refresh().then(() => {
  renderAll();
  if (!ownerId) return;
  renderAdminMessagesBar();
  fetchUserMessages();
  syncPushSubscriptionIfGranted();
  setInterval(() => {
    renderNextClassBanner();
    if (currentTab === "schedule" && !document.activeElement.closest("#month-grid")) renderSchedule();
    if (taskChanges.size && !isSyncing) flushTasks();
  },60000);
  sendPresenceHeartbeat();
  startPresenceLoop();
  fetchLanInfo();
  fetchLeaderboard();
  syncNow(false);
});
