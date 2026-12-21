const STATE_KEY = "sd2b_data_v2";
const OUTBOX_KEY = "sd2b_outbox_v2";
const NAME_KEY = "sd2b_name";
const MEMBER_ID_KEY = "sd2b_member_id";
const USER_KEY = "sd2b_user";
const DISMISSED_MSGS_KEY = "sd2b_dismissed_msgs";
const THEME_KEY = "sd2b_theme";
const MODULE_CACHE = "sd2b-modules-v1";

const TAB_TITLES = {
  home: "Updates",
  subjects: "Subjects",
  schedule: "Schedule",
  modules: "Modules",
  quizzes: "Quizzes",
  "quiz-create": "New Quiz",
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

let cache = readJson(STATE_KEY, {
  synced_at: null,
  tasks: [],
  schedule: [],
  modules: [],
  quizzes: [],
  attempts: [],
});
let outbox = readJson(OUTBOX_KEY, { attempts: [], quizzes: [] });
let draftQuestions = [];
let activeQuiz = null;
let currentFilter = "all";
let hideDoneTasks = false;
let hideOverdueTasks = false;
const DONE_TASKS_KEY_PREFIX = "sd2b_done_tasks_v1_";
const CLASS_NOTIFIED_KEY = "sd2b_class_notified_v1";
let completedTaskIds = new Set();

function _doneTasksStorageKey() {
  const user = getCachedUser();
  return `${DONE_TASKS_KEY_PREFIX}${user && user.id ? user.id : "guest"}`;
}

function loadLocalDoneTasks() {
  try {
    const raw = JSON.parse(localStorage.getItem(_doneTasksStorageKey()) || "[]");
    completedTaskIds = new Set(Array.isArray(raw) ? raw : []);
  } catch (_) {
    completedTaskIds = new Set();
  }
}

function saveLocalDoneTasks() {
  try {
    localStorage.setItem(_doneTasksStorageKey(), JSON.stringify([...completedTaskIds]));
  } catch (_) {}
}

async function fetchCompletedTasks() {
  loadLocalDoneTasks();
  if (!navigator.onLine || !getCachedUser()) return;
  try {
    const res = await fetch("/api/tasks/completed");
    if (!res.ok) return;
    const data = await res.json();
    const serverIds = Array.isArray(data.completed_ids) ? data.completed_ids : [];
    completedTaskIds = new Set([...completedTaskIds, ...serverIds]);
    saveLocalDoneTasks();
    renderTasks();
  } catch (_) {}
}

async function toggleTaskDone(extId) {
  if (!extId) return;
  const done = !completedTaskIds.has(extId);
  if (done) completedTaskIds.add(extId);
  else completedTaskIds.delete(extId);
  saveLocalDoneTasks();
  renderTasks();
  renderSubjects();
  if (navigator.onLine && getCachedUser()) {
    try {
      await fetch("/api/tasks/completed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ external_id: extId, done }),
      });
    } catch (_) {}
  }
}

function parseDueDate(dueStr) {
  if (!dueStr) return null;
  const s = String(dueStr).trim();
  if (!s) return null;
  const direct = Date.parse(s.replace(/\s+at\s+/i, " "));
  if (!Number.isNaN(direct)) return new Date(direct);
  const now = new Date();
  const m = s.match(/([A-Za-z]{3,9})\s+(\d{1,2})(?:,?\s*(\d{4}))?(?:\s*(?:at|@)?\s*(\d{1,2}):(\d{2})\s*(AM|PM)?)?/i);
  if (m) {
    const year = m[3] ? Number(m[3]) : now.getFullYear();
    const hourRaw = m[4] ? Number(m[4]) : 23;
    const min = m[5] ? Number(m[5]) : 59;
    const ampm = (m[6] || "").toUpperCase();
    let hour = hourRaw;
    if (ampm === "PM" && hour < 12) hour += 12;
    if (ampm === "AM" && hour === 12) hour = 0;
    const parsed = new Date(`${m[1]} ${m[2]}, ${year} ${String(hour).padStart(2, "0")}:${String(min).padStart(2, "0")}:00`);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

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
  if (diffHours <= 48) return { label: "Due Tomorrow", cls: "pill-due-soon", isOverdue: false };
  return null;
}

function _parseTimeToMinutes(str) {
  const m = String(str || "").trim().toUpperCase().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (!m) return 9999;
  let h = Number(m[1]) % 12;
  if (m[3] === "PM") h += 12;
  return h * 60 + Number(m[2]);
}

function renderNextClassBanner() {
  const banner = document.getElementById("next-class-banner");
  if (!banner) return;
  const list = (cache.schedule || []).filter((s) => !isHiddenCourse(s.course_code));
  if (!list.length) {
    banner.classList.add("hidden");
    return;
  }
  const now = new Date();
  const todayKey = DAY_NAMES[now.getDay()];
  const nowMins = now.getHours() * 60 + now.getMinutes();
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
  if (current) {
    const roomLabel = current.room === "OL" ? "Online" : current.room || "Room TBA";
    banner.classList.add("is-live");
    banner.innerHTML = `<span class="next-class-dot" aria-hidden="true"></span>
      <div class="next-class-text">
        <strong>Now: ${escapeHtml(current.course_code)}</strong>
        <span class="meta" style="margin:0;">${escapeHtml(current.start_time)}–${escapeHtml(current.end_time)} · ${escapeHtml(roomLabel)}${current.professor_name ? ` · ${escapeHtml(current.professor_name)}` : ""}</span>
      </div>
      <span class="pill pill-online">In Progress</span>`;
    return;
  }

  banner.classList.remove("is-live");
  if (next) {
    const diff = next.startMins - nowMins;
    const roomLabel = next.room === "OL" ? "Online" : next.room || "Room TBA";
    const countdown = diff < 60 ? `in ${diff}m` : `in ${Math.floor(diff / 60)}h ${diff % 60}m`;
    banner.innerHTML = `<span class="next-class-icon" aria-hidden="true">🗓️</span>
      <div class="next-class-text">
        <strong>Next: ${escapeHtml(next.course_code)} · ${escapeHtml(next.start_time)} · ${escapeHtml(roomLabel)}</strong>
        <span class="meta" style="margin:0;">Starts ${escapeHtml(countdown)}${next.professor_name ? ` · ${escapeHtml(next.professor_name)}` : ""}</span>
      </div>
      ${diff <= 15 ? `<span class="pill pill-due-urgent">Soon</span>` : ""}`;

    // In-app alert when a class is 15 minutes or less away (deduplicated per day)
    if (diff >= 1 && diff <= 15) {
      const dateStr = now.toISOString().slice(0, 10);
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

  banner.innerHTML = `<span class="next-class-icon" aria-hidden="true">✨</span>
    <div class="next-class-text">
      <strong>No more classes today</strong>
      <span class="meta" style="margin:0;">You're all clear for the rest of ${escapeHtml(DAY_LABELS[todayKey] || "today")}.</span>
    </div>`;
}
let selectedSubjectCode = null;
let subjectSubTab = "all";
let isSyncing = false;
let toastTimer = null;
let toastHideTimer = null;
let cachedModuleUrls = new Set();
let isAdmin = false;
let adminConfigured = false;
let adminStats = null;
let deferredInstallPrompt = null;
let leaderboardData = [];
let leaderboardQuizFilter = "";
let lanJoinUrl = "";
let arenaCode = null;
let arenaPlayerId = localStorage.getItem("sd2b_arena_pid") || "";
if (!arenaPlayerId) {
  arenaPlayerId = makeId();
  localStorage.setItem("sd2b_arena_pid", arenaPlayerId);
}
let arenaRoom = null;
let arenaPollTimer = null;
let arenaTickTimer = null;
let soloState = null;
let quizFolderCourse = null;
let quizFolderModule = null;
let arenaPickerCourse = "ALL";
let arenaPickerQuery = "";
let inboxMessages = [];
let currentTab = "home";
let onlineUsers = [];
let presenceTimer = null;

function setQuizFocusLocked(locked) {
  document.body.classList.toggle("quiz-focus-locked", locked);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function toast(msg, isError = false) {
  const el = document.getElementById("toast");
  if (!el) return;
  clearTimeout(toastTimer);
  clearTimeout(toastHideTimer);
  el.textContent = msg;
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
    localStorage.setItem(STATE_KEY, JSON.stringify(cache));
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
  } catch (err) {
    console.warn("Local storage save failed:", err);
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
  const pending = (outbox.attempts || []).length + (outbox.quizzes || []).length;

  let label = "Online";
  let stateClass = "online";
  if (!navigator.onLine) {
    label = pending ? `Offline (${pending})` : "Offline";
    stateClass = "offline";
  } else if (isSyncing) {
    label = "Syncing";
    stateClass = "syncing";
  } else if (pending) {
    label = `Pending (${pending})`;
    stateClass = "syncing";
  }

  el.className = `badge ${stateClass}`;
  if (textEl) textEl.textContent = label;
  else el.textContent = label;

  const syncedEl = document.getElementById("last-synced");
  if (syncedEl) {
    const formatted = formatShortTime(cache.synced_at);
    syncedEl.textContent = formatted ? `Last synced ${formatted}` : "Ready offline";
  }

  const banner = document.getElementById("offline-sync-banner");
  if (banner) {
    if (!navigator.onLine) {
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
  const myName = (localStorage.getItem(NAME_KEY) || "").trim().toLowerCase();
  const mine = (cache.attempts || []).filter(
    (a) => myName && String(a.member_name || "").trim().toLowerCase() === myName
  );
  const completed = mine.length;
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
  const { streak } = computeDailyStreak(mine);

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

async function importQuizJsonFile(file) {
  if (!file || !isAdmin) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const res = await fetch("/api/admin/quizzes/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Quiz import failed.", true);
      return;
    }
    toast(`Imported ${data.imported_quizzes} quiz(zes) · ${data.imported_questions} questions!`);
    await syncNow(false);
    await fetchAdminStats();
    renderAdminUI();
  } catch (_) {
    toast("Invalid JSON file.", true);
  }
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

async function refreshCachedModuleSet() {
  if (!("caches" in window)) return;
  try {
    const modCache = await caches.open(MODULE_CACHE);
    const reqs = await modCache.keys();
    cachedModuleUrls = new Set(reqs.map((r) => new URL(r.url).pathname));
  } catch (_) {}
}

async function autoCacheModules() {
  if (!navigator.onLine || !("caches" in window)) return;
  try {
    const modCache = await caches.open(MODULE_CACHE);
    let updated = false;
    for (const m of cache.modules || []) {
      const url = `/modules/${encodeURIComponent(m.file_name)}`;
      const existing = await modCache.match(url);
      if (!existing) {
        try {
          const res = await fetch(url);
          if (res.ok) {
            await modCache.put(url, res);
            cachedModuleUrls.add(url);
            updated = true;
          }
        } catch (_) {}
      } else {
        cachedModuleUrls.add(url);
      }
    }
    if (updated) renderModules();
  } catch (_) {}
}

async function syncNow(manual = false) {
  if (isSyncing) return;
  if (!navigator.onLine) {
    updateStatus();
    if (manual) toast("Offline — displaying cached data.");
    return;
  }

  isSyncing = true;
  setSyncingUI(true);
  updateStatus();

  try {
    if ((outbox.attempts || []).length || (outbox.quizzes || []).length) {
      const batchAttempts = [...(outbox.attempts || [])];
      const batchQuizzes = [...(outbox.quizzes || [])];
      const sentAttemptIds = new Set(batchAttempts.map((a) => a.client_attempt_id));
      const sentQuizIds = new Set(batchQuizzes.map((q) => q.id));

      const pushRes = await fetch("/api/sync/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attempts: batchAttempts, quizzes: batchQuizzes }),
      });

      if (pushRes.ok) {
        const pushData = await pushRes.json().catch(() => ({}));
        const ackedAttempts = new Set(pushData.accepted_attempt_ids || [...sentAttemptIds]);
        const ackedQuizzes = new Set(pushData.accepted_quiz_ids || [...sentQuizIds]);
        outbox = {
          attempts: (outbox.attempts || []).filter((a) => !ackedAttempts.has(a.client_attempt_id)),
          quizzes: (outbox.quizzes || []).filter((q) => !ackedQuizzes.has(q.id)),
        };
        saveLocal();
      }
    }

    const pullRes = await fetch("/api/sync");
    if (pullRes.ok) {
      const serverData = await pullRes.json();
      const serverQuizIds = new Set((serverData.quizzes || []).map((q) => q.id));
      const pendingQuizzes = (outbox.quizzes || []).filter((q) => !serverQuizIds.has(q.id));
      const serverAttemptIds = new Set((serverData.attempts || []).map((a) => a.client_attempt_id));
      const pendingAttempts = (outbox.attempts || []).filter((a) => !serverAttemptIds.has(a.client_attempt_id));

      cache = {
        ...serverData,
        quizzes: [...pendingQuizzes, ...(serverData.quizzes || [])],
        attempts: [...pendingAttempts, ...(serverData.attempts || [])],
      };
      saveLocal();
      await refreshCachedModuleSet();
      renderAll();
      autoCacheModules();
      if (manual) toast("Synced with SD - 2B hub.");
    } else if (manual) {
      toast("Sync failed. Server returned an error.", true);
    }
  } catch (err) {
    console.warn("Sync skipped:", err);
    if (manual) toast("Unable to reach server. Using cached data.", true);
  } finally {
    isSyncing = false;
    setSyncingUI(false);
    updateStatus();
  }
}

function showTab(tab) {
  currentTab = tab;
  ["home", "subjects", "schedule", "modules", "quizzes", "quiz-create", "profile"].forEach((t) => {
    const panel = document.getElementById(`tab-${t}`);
    if (!panel) return;
    const isTarget = t === tab;
    if (isTarget) {
      panel.classList.remove("hidden");
      panel.style.animation = "none";
      void panel.offsetWidth;
      panel.style.animation = "";
    } else {
      panel.classList.add("hidden");
    }
  });

  const navTab = tab === "quiz-create" ? "quizzes" : tab;
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === navTab);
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
  sendPresenceHeartbeat();
  window.scrollTo({ top: 0, behavior: "smooth" });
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

function renderTaskCard(t, idx, compactSubject = false) {
  const kind = String(t.kind || "task").toLowerCase();
  const isAnn = kind === "announcement";
  const isDone = !isAnn && completedTaskIds.has(t.external_id);
  const dueBadge = !isDone ? getDueBadge(t) : null;
  const code = getSubjectCode(t.course_code);
  const metaBits = compactSubject ? [] : [code];
  if (t.due_at) metaBits.push(`Due ${t.due_at}`);
  else if (t.posted_at) metaBits.push(t.posted_at);

  const href = safeHref(t.source_url);
  const cleaned = cleanTaskBody(t.body);
  const isLong = cleaned.length > 155 || cleaned.split("\n").length > 3;

  return `<article class="card card-animate task-card ${isDone ? "is-done" : ""}" style="--i:${idx}">
    <div class="card-top">
      <div class="card-actions-inline">
        ${
          !isAnn
            ? `<label class="task-done-toggle" title="${isDone ? "Mark as not done" : "Mark as done"}">
                 <input type="checkbox" class="task-done-checkbox" data-toggle-done="${escapeHtml(t.external_id)}" ${isDone ? "checked" : ""} />
                 <span class="task-done-label">${isDone ? "Done" : "Mark done"}</span>
               </label>`
            : ""
        }
        <span class="pill ${isAnn ? "pill-ann" : "pill-task"}">${isAnn ? "Announcement" : "Task"}</span>
        ${dueBadge ? `<span class="pill ${dueBadge.cls}">${escapeHtml(dueBadge.label)}</span>` : ""}
        ${!compactSubject ? `<button type="button" class="subject-link-pill" data-open-subject="${escapeHtml(code)}">${escapeHtml(code)}</button>` : ""}
      </div>
      <div class="card-actions-inline">
        ${href ? `<a class="inline-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">Open ↗</a>` : ""}
        ${isAdmin ? `<button type="button" class="admin-delete-btn" data-admin-delete="task" data-id="${escapeHtml(t.external_id)}">Delete</button>` : ""}
      </div>
    </div>
    <h3>${escapeHtml(t.title)}</h3>
    ${metaBits.length ? `<div class="meta">${escapeHtml(metaBits.join(" · "))}</div>` : ""}
    ${
      cleaned
        ? `<div class="body-text ${isLong ? "clamped" : ""}">${linkifyText(cleaned)}</div>
           ${isLong ? `<button type="button" class="read-more-btn" aria-expanded="false">Read more</button>` : ""}`
        : ""
    }
  </article>`;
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
    const dedupeKey = `${kind}|${String(t.course_code || "").trim().toLowerCase()}|${String(t.title || "").trim().toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) return false;
    seenKeys.add(dedupeKey);
    return true;
  });

  const countEl = document.getElementById("tasks-count");
  if (countEl) countEl.textContent = `${tasks.length} item${tasks.length === 1 ? "" : "s"}`;

  const el = document.getElementById("tasks-list");
  if (!tasks.length) {
    el.innerHTML = `<div class="empty-state">${
      currentFilter === "all" ? "No updates synced yet." : `No ${escapeHtml(currentFilter)}s found.`
    }</div>`;
    return;
  }

  el.innerHTML = tasks.map((t, idx) => renderTaskCard(t, idx, false)).join("");
}

function buildSubjectsData() {
  const map = new Map();
  const ensure = (rawCode, rawName = "", prof = "") => {
    if (isHiddenCourse(rawCode)) return null;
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
  (cache.quizzes || []).forEach((q) => { const e = ensure(q.course_code, "", ""); if (e) e.quizzes.push(q); });
  (cache.modules || []).forEach((m) => { const e = ensure(m.course_code, "", ""); if (e) e.modules.push(m); });

  return [...map.values()].sort((a, b) => a.code.localeCompare(b.code));
}

function openSubject(code, subTab = "all") {
  selectedSubjectCode = code;
  subjectSubTab = subTab;
  showTab("subjects");
  renderSubjects();
}

function renderSubjects() {
  const subjects = buildSubjectsData();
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
                <span class="subject-arrow" aria-hidden="true">→</span>
              </div>
              <div class="subject-name">${escapeHtml(s.name || "Class Subject")}</div>
              ${s.professor ? `<div class="meta" style="margin:0 0 10px;">${escapeHtml(s.professor)}</div>` : ""}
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

  const showTasks = subjectSubTab === "all" || subjectSubTab === "updates";
  const showQuizzes = subjectSubTab === "all" || subjectSubTab === "quizzes";
  const showModules = subjectSubTab === "all" || subjectSubTab === "modules";

  const tasksHtml = subj.tasks.length
    ? `<div class="grid-updates">${subj.tasks.map((t, i) => renderTaskCard(t, i, true)).join("")}</div>`
    : `<div class="empty-state">No tasks or announcements for ${escapeHtml(subj.code)} yet.</div>`;

  const quizzesHtml = subj.quizzes.length
    ? `<div class="grid-quizzes">${subj.quizzes
        .map((q, idx) => {
          const count = (q.questions || []).length;
          const author = q.source === "bot" ? "2Byte Quiz Bank" : q.created_by || "Classmate";
          return `<article class="card card-animate" style="--i:${idx}">
            <div class="card-top">
              <span class="pill ${q.source === "bot" ? "pill-ann" : "pill-task"}">${escapeHtml(author)}</span>
              <span class="meta count-label">${count} Q${count === 1 ? "" : "s"}</span>
            </div>
            <h3>${escapeHtml(q.title)}</h3>
            <button type="button" class="start-quiz-btn" data-quiz-id="${escapeHtml(q.id)}">Start Quiz</button>
          </article>`;
        })
        .join("")}</div>`
    : `<div class="empty-state">No quizzes for ${escapeHtml(subj.code)} yet.</div>`;

  const modulesHtml = subj.modules.length
    ? `<div class="grid-modules">${subj.modules
        .map((m, idx) => {
          const href = `/modules/${encodeURIComponent(m.file_name)}`;
          const isCached = cachedModuleUrls.has(href);
          return `<article class="card card-animate" style="--i:${idx}">
            <div class="card-top">
              <span class="pill ${isCached ? "pill-ann" : "pill-task"}">${isCached ? "Offline Ready" : "Online"}</span>
            </div>
            <h3>${escapeHtml(m.title)}</h3>
            <a class="link-btn" href="${escapeHtml(href)}" download>Download / Open</a>
          </article>`;
        })
        .join("")}</div>`
    : `<div class="empty-state">No modules uploaded for ${escapeHtml(subj.code)} yet.</div>`;

  detailEl.innerHTML = `
    <div class="subject-hero card-surface">
      <button type="button" id="back-to-subjects-btn" class="secondary back-btn">← All Subjects</button>
      <h2 class="subject-hero-title">${escapeHtml(subj.code)}${subj.name ? ` — ${escapeHtml(subj.name)}` : ""}</h2>
      <div class="meta" style="margin:0;">${escapeHtml(
        [subj.professor, `${subj.tasks.length} updates`, `${subj.quizzes.length} quizzes`, `${subj.modules.length} files`]
          .filter(Boolean)
          .join(" · ")
      )}</div>
      <div class="chips" style="margin-top:12px;">
        <button type="button" class="chip ${subjectSubTab === "all" ? "active" : ""}" data-subj-tab="all">All</button>
        <button type="button" class="chip ${subjectSubTab === "updates" ? "active" : ""}" data-subj-tab="updates">Tasks & Ann (${subj.tasks.length})</button>
        <button type="button" class="chip ${subjectSubTab === "quizzes" ? "active" : ""}" data-subj-tab="quizzes">Quizzes (${subj.quizzes.length})</button>
        <button type="button" class="chip ${subjectSubTab === "modules" ? "active" : ""}" data-subj-tab="modules">Files (${subj.modules.length})</button>
      </div>
    </div>
    ${showTasks ? `<div class="subj-section"><h3 class="section-title">Tasks & Announcements</h3>${tasksHtml}</div>` : ""}
    ${showQuizzes ? `<div class="subj-section"><h3 class="section-title">Quizzes</h3>${quizzesHtml}</div>` : ""}
    ${showModules ? `<div class="subj-section"><h3 class="section-title">Modules & Files</h3>${modulesHtml}</div>` : ""}
  `;
}

function renderSchedule() {
  const list = (cache.schedule || []).filter((s) => !isHiddenCourse(s.course_code));
  const el = document.getElementById("schedule-list");
  if (!list.length) {
    el.innerHTML = `<div class="empty-state">No schedule synced yet.</div>`;
    return;
  }

  const today = DAY_NAMES[new Date().getDay()];
  const groups = new Map();
  for (const s of list) {
    const key = String(s.day_of_week || "TBA").trim().toUpperCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }

  el.innerHTML = [...groups.entries()]
    .map(([dayKey, items], idx) => {
      const isToday = dayKey.startsWith(today);
      const dayTitle = DAY_LABELS[dayKey] || dayKey;
      const rows = items
        .map((s) => {
          const timeStr =
            s.start_time && s.end_time
              ? `${s.start_time}–${s.end_time}`
              : s.start_time || s.end_time || "Time TBA";
          const roomLabel = s.room === "OL" ? "Online" : s.room || "Room TBA";
          const details = [timeStr, roomLabel];
          if (s.professor_name) details.push(s.professor_name);
          return `<div class="sched-row">
            <div class="sched-main">
              <h3>${escapeHtml(s.course_code)}${s.course_name ? `<span class="course-sub">${escapeHtml(s.course_name)}</span>` : ""}</h3>
              <div class="meta">${escapeHtml(details.join(" · "))}</div>
            </div>
            <span class="pill ${s.room === "OL" ? "pill-ann" : "pill-task"}">${escapeHtml(s.room || "TBA")}</span>
          </div>`;
        })
        .join("");
      return `<section class="day-group ${isToday ? "is-today" : ""}" style="--i:${idx}">
        <div class="day-header">
          <span>${escapeHtml(dayTitle)}</span>
          ${isToday ? `<span class="pill pill-today">Today</span>` : `<span class="count-label">${items.length}</span>`}
        </div>
        ${rows}
      </section>`;
    })
    .join("");
}

function renderModules() {
  const modules = (cache.modules || []).filter((m) => !isHiddenCourse(m.course_code));
  const countEl = document.getElementById("modules-count");
  if (countEl) countEl.textContent = `${modules.length} file${modules.length === 1 ? "" : "s"}`;

  const el = document.getElementById("modules-list");
  if (!modules.length) {
    el.innerHTML = `<div class="empty-state">No modules available yet.</div>`;
    return;
  }

  el.innerHTML = modules
    .map((m, idx) => {
      const href = `/modules/${encodeURIComponent(m.file_name)}`;
      const isCached = cachedModuleUrls.has(href);
      const metaBits = [m.course_code || "SD-2B"];
      const sizeStr = formatBytes(m.size_bytes);
      if (sizeStr) metaBits.push(sizeStr);
      return `<article class="card card-animate" style="--i:${idx}">
        <div class="card-top">
          <span class="pill ${isCached ? "pill-ann" : "pill-task"}">${isCached ? "Offline Ready" : "Online"}</span>
          ${isAdmin ? `<button type="button" class="admin-delete-btn" data-admin-delete="module" data-id="${escapeHtml(m.id)}">Delete</button>` : ""}
        </div>
        <h3>${escapeHtml(m.title)}</h3>
        <div class="meta">${escapeHtml(metaBits.join(" · "))}</div>
        <a class="link-btn" href="${escapeHtml(href)}" download>Download / Open</a>
      </article>`;
    })
    .join("");
}

function parseQuizModule(title) {
  const m = String(title || "").match(/^(M\d+)\s*[·\-:]\s*(.+)$/i);
  if (m) return { modKey: m[1].toUpperCase(), modLabel: `Module ${m[1].slice(1)}`, shortTitle: m[2].trim() };
  return { modKey: "", modLabel: "", shortTitle: String(title || "") };
}

const MISSED_QS_KEY = "sd2b_missed_qs_v1";
const FLASHCARD_CACHE_KEY = "sd2b_flashcards_v1";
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
  const daySet = new Set();
  for (const a of attempts || []) {
    if (!a.submitted_at) continue;
    const d = new Date(a.submitted_at);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    daySet.add(key);
  }
  const today = new Date();
  const toKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const todayDone = daySet.has(toKey(today));
  let streak = 0;
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (!todayDone) cursor.setDate(cursor.getDate() - 1);
  while (daySet.has(toKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return { streak, todayDone };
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
  soloState = {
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

async function openFlashcards(quizId) {
  const base = (cache.quizzes || []).find((q) => q.id === quizId);
  if (!base) return;
  const cacheMap = _loadJsonMap(FLASHCARD_CACHE_KEY);
  let cards = Array.isArray(cacheMap[quizId]) ? cacheMap[quizId] : null;
  if (navigator.onLine) {
    try {
      const res = await fetch(`/api/quizzes/${encodeURIComponent(quizId)}/flashcards`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.cards) && data.cards.length) {
          cards = data.cards;
          cacheMap[quizId] = cards;
          _saveJsonMap(FLASHCARD_CACHE_KEY, cacheMap);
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
    <div class="meta" style="margin-bottom:10px;">${escapeHtml(title)} · Tap card to flip</div>
    <div class="flashcard-stage ${flipped ? "is-flipped" : ""}" id="fc-flip-area" role="button" tabindex="0" aria-label="Flip flashcard">
      <div class="flashcard-inner">
        <div class="flashcard-face flashcard-front">
          <span class="game-tag game-tag-peach">QUESTION</span>
          <div class="flashcard-text">${escapeHtml(card.prompt)}</div>
          <span class="meta">Tap to reveal answer</span>
        </div>
        <div class="flashcard-face flashcard-back">
          <span class="game-tag">ANSWER</span>
          <div class="flashcard-answer">${escapeHtml(correctText || "—")}</div>
          ${card.explanation ? `<div class="exp-box" style="margin-top:10px;">${escapeHtml(card.explanation)}</div>` : ""}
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
  const myBest = (cache.attempts || [])
    .filter(
      (a) =>
        a.quiz_id === q.id &&
        String(a.member_name || "").toLowerCase() === String(localStorage.getItem(NAME_KEY) || "").toLowerCase()
    )
    .reduce((best, a) => Math.max(best, Number(a.score) || 0), -1);
  const badgeBest = myBest >= 0 ? `<span class="best-pill">BEST ${myBest}/${count}</span>` : "";
  const { shortTitle } = parseQuizModule(q.title);
  return `<article class="card card-animate stage-card" style="--i:${idx}">
    <div class="card-top">
      <span class="pill ${q.source === "bot" ? "pill-ann" : "pill-task"}">${escapeHtml(author)}</span>
      <div class="card-actions-inline">
        ${badgeBest}
        <span class="meta count-label">${count} Q${count === 1 ? "" : "s"}</span>
        ${isAdmin ? `<button type="button" class="admin-delete-btn" data-admin-delete="quiz" data-id="${escapeHtml(q.id)}">Delete</button>` : ""}
      </div>
    </div>
    <h3>${escapeHtml(showCourse ? q.title : shortTitle)}</h3>
    ${showCourse ? `<div class="meta">${escapeHtml(q.course_code || "SD-2B")}</div>` : ""}
    <div class="stage-actions">
      <button type="button" class="game-btn game-btn-maroon start-quiz-btn" data-quiz-id="${escapeHtml(q.id)}">▶ Play Solo</button>
      <button type="button" class="game-btn game-btn-mint host-stage-btn" data-host-quiz-id="${escapeHtml(q.id)}">⚡ Battle</button>
      <button type="button" class="secondary flashcard-open-btn" data-flashcards-id="${escapeHtml(q.id)}" title="Quick-flip Flashcard Mode">🗂 Cards</button>
    </div>
  </article>`;
}

function getAvailableQuizzes() {
  const seen = new Set();
  return (cache.quizzes || []).filter((q) => {
    if (isHiddenCourse(q.course_code)) return false;
    const key = String(q.title || "").trim().replace(/\s+/g, " ").toLowerCase();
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
  titleEl.textContent = parsed.shortTitle || selected.title;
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
          <div class="quiz-picker-opt-title">${escapeHtml(parsed.shortTitle || q.title)}</div>
        </div>
        <span class="quiz-picker-check" aria-hidden="true">${isSelected ? "✓" : ""}</span>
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
          (q) => `<option value="${escapeHtml(q.id)}">${escapeHtml(q.course_code || "")} · ${escapeHtml(q.title)}</option>`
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
        <span><strong>${i + 1}.</strong> ${escapeHtml(dq.prompt)} <span class="meta">(${dq.options.length} opts)</span></span>
        <button type="button" class="secondary remove-draft-btn" data-idx="${i}">Remove</button>
      </div>`
    )
    .join("");
  document.getElementById("draft-count").textContent = `${draftQuestions.length} question(s) added`;

  const scoresEl = document.getElementById("scores-list");
  const attempts = cache.attempts || [];
  scoresEl.innerHTML = attempts.length
    ? attempts
        .slice(0, 15)
        .map((a) => {
          const qTitle = a.quiz_title || (cache.quizzes.find((q) => q.id === a.quiz_id) || {}).title || "Quiz";
          const when = formatShortTime(a.submitted_at);
          const missedCount = getMissedQuestions(a.quiz_id).length;
          return `<div class="score-row">
            <div>
              <strong>${escapeHtml(a.member_name)}</strong>
              <div class="meta" style="margin:0;">${escapeHtml(qTitle)}${when ? ` · ${escapeHtml(when)}` : ""}</div>
            </div>
            <div class="card-actions-inline">
              ${missedCount > 0 ? `<button type="button" class="secondary retry-missed-btn" data-retry-quiz-id="${escapeHtml(a.quiz_id)}">Retry Missed (${missedCount})</button>` : ""}
              <span class="score-pill">${escapeHtml(a.score)}/${escapeHtml(a.total)}</span>
            </div>
          </div>`;
        })
        .join("")
    : `<div class="meta" style="margin:0;">No attempts recorded yet.</div>`;

  updateArcadeHud();
  renderProfileStats();
  renderLeaderboard();
}

function updateArcadeHud() {
  const lvlEl = document.getElementById("hud-level");
  const txtEl = document.getElementById("hud-xp-text");
  const barEl = document.getElementById("hud-xp-bar");
  if (!lvlEl || !txtEl || !barEl) return;

  const myName = (localStorage.getItem(NAME_KEY) || "").trim().toLowerCase();
  const mine = (cache.attempts || []).filter((a) => myName && String(a.member_name || "").trim().toLowerCase() === myName);
  const totalCorrect = mine.reduce((acc, a) => acc + (Number(a.score) || 0), 0);
  const xp = totalCorrect * 100 + mine.length * 20;
  const level = Math.max(1, Math.floor(xp / 500) + 1);
  const intoLevel = xp % 500;
  const pct = Math.min(100, Math.round((intoLevel / 500) * 100));

  lvlEl.textContent = `LVL ${level}`;
  txtEl.textContent = `${xp} XP · ${500 - intoLevel} XP to Level ${level + 1} · ${mine.length} run${mine.length === 1 ? "" : "s"}`;
  barEl.style.width = `${pct}%`;

  const { streak, todayDone } = computeDailyStreak(mine);
  const streakEl = document.getElementById("hud-streak-pill");
  const goalEl = document.getElementById("hud-goal-pill");
  if (streakEl) {
    streakEl.textContent = `🔥 ${streak}-day streak`;
    streakEl.classList.toggle("is-active", streak > 0);
  }
  if (goalEl) {
    goalEl.textContent = todayDone ? "Today: 1/1 goal ✓" : "Today: 0/1 quiz";
    goalEl.classList.toggle("is-done", todayDone);
  }
}

function computeLocalLeaderboard(quizId = "") {
  const map = new Map();
  for (const a of cache.attempts || []) {
    if (quizId && a.quiz_id !== quizId) continue;
    const rawName = String(a.member_name || "Anonymous").trim();
    const key = rawName.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        member_name: rawName,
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
    listEl.innerHTML = `<div class="meta" style="text-align:center;padding:12px 0;">No champions yet. Play a quiz to claim #1!</div>`;
    return;
  }

  const medals = ["👑", "🥈", "🥉"];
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
            const rankLabel = medals[i] || `#${rank}`;
            return `<tr class="lb-tr rank-${rank}">
              <td class="lb-col-rank"><span class="lb-rank-badge">${rankLabel}</span></td>
              <td class="lb-col-player"><strong>${escapeHtml(p.member_name)}</strong></td>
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

function startArenaPolling() {
  stopArenaPolling();
  arenaPollTimer = setInterval(async () => {
    if (!arenaCode || !navigator.onLine) return;
    try {
      const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}?player_id=${encodeURIComponent(arenaPlayerId)}`);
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
      const prevStatus = arenaRoom && arenaRoom.status;
      const prevQ = arenaRoom && arenaRoom.question_index;
      arenaRoom = data.room;
      renderArenaStage();
      if (arenaRoom.status === "finished" && prevStatus !== "finished") {
        fetchLeaderboard();
        syncNow(false);
      } else if (arenaRoom.question_index !== prevQ || arenaRoom.status !== prevStatus) {
        // state transitioned cleanly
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
    toast("Pick a quiz stage first.", true);
    return;
  }
  const name = (localStorage.getItem(NAME_KEY) || "Host").trim();
  try {
    const res = await fetch("/api/arena/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quiz_id: quizId, player_name: name, player_id: arenaPlayerId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Could not create room.", true);
      return;
    }
    arenaRoom = data.room;
    arenaCode = arenaRoom.code;
    arenaPlayerId = data.player_id;
    closeQuizRunner();
    showTab("quizzes");
    renderArenaStage();
    startArenaPolling();
    toast(`Room ${arenaCode} ready! Share the code.`);
    document.getElementById("arena-stage").scrollIntoView({ behavior: "smooth", block: "start" });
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
  const name = (localStorage.getItem(NAME_KEY) || "Player").trim();
  try {
    const res = await fetch("/api/arena/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, player_name: name, player_id: arenaPlayerId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Could not join room.", true);
      return;
    }
    arenaRoom = data.room;
    arenaCode = arenaRoom.code;
    arenaPlayerId = data.player_id;
    codeInput.value = "";
    closeQuizRunner();
    renderArenaStage();
    startArenaPolling();
    toast(`Joined room ${arenaCode}!`);
    document.getElementById("arena-stage").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (_) {
    toast("Unable to reach host server.", true);
  }
}

async function arenaStartMatch() {
  if (!arenaCode) return;
  const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ player_id: arenaPlayerId }),
  });
  if (res.ok) {
    arenaRoom = (await res.json()).room;
    renderArenaStage();
  }
}

async function arenaSubmitAnswer(choiceIdx) {
  if (!arenaCode || !arenaRoom || arenaRoom.status !== "playing") return;
  const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ player_id: arenaPlayerId, choice_index: choiceIdx }),
  });
  if (res.ok) {
    arenaRoom = (await res.json()).room;
    renderArenaStage();
  }
}

async function arenaNextQuestion() {
  if (!arenaCode) return;
  const res = await fetch(`/api/arena/${encodeURIComponent(arenaCode)}/next`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ player_id: arenaPlayerId }),
  });
  if (res.ok) {
    arenaRoom = (await res.json()).room;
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
      body: JSON.stringify({ player_id: arenaPlayerId }),
    }).catch(() => {});
  }
  stopArenaPolling();
  arenaCode = null;
  arenaRoom = null;
  renderArenaStage();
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
  const letters = ["A", "B", "C", "D", "E", "F"];

  if (r.status === "lobby") {
    const playersHtml = r.players
      .map(
        (p) => `<div class="lobby-player">
          <span>${p.is_host ? "👑 " : "⚡ "}${escapeHtml(p.name)}</span>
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
        <div class="meta" style="margin:0;color:rgba(255,242,227,.8);">ROOM CODE</div>
        <div class="arena-code">${escapeHtml(r.code)}</div>
        ${lanJoinUrl ? `<div class="arena-join-hint">Join at: <strong>${escapeHtml(lanJoinUrl)}</strong></div>` : ""}
      </div>
      <div class="meta" style="margin:8px 0;">Stage: <strong>${escapeHtml(r.quiz_title)}</strong> · ${r.total_questions} Qs · ${r.player_count} player${r.player_count === 1 ? "" : "s"}</div>
      <div class="lobby-list">${playersHtml}</div>
      ${
        r.is_host
          ? `<button type="button" id="arena-start-btn" class="game-btn game-btn-mint full-btn" style="margin-top:12px;">🚀 Start Match (${r.player_count})</button>`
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
          <span class="opt-text">${escapeHtml(opt)}</span>
        </button>`;
      })
      .join("");

    const miniBoard = r.players
      .slice(0, 6)
      .map(
        (p) => `<span class="mini-chip ${p.answered_current ? "locked" : ""}">${escapeHtml(p.name)}: <strong>${p.points}</strong></span>`
      )
      .join("");

    stage.innerHTML = `<div class="card-surface arena-card">
      <div class="card-top">
        <span class="game-tag">Q ${q.index + 1} / ${q.total}</span>
        <div class="card-actions-inline">
          <span class="timer-pill ${r.remaining_seconds <= 5 && !isReveal ? "urgent" : ""}">${isReveal ? "REVEAL" : `⏱ ${r.remaining_seconds}s`}</span>
          <button type="button" class="secondary arena-leave-btn" style="min-height:28px;padding:2px 8px;font-size:11px;">Exit</button>
        </div>
      </div>
      <div class="battery-bar" style="margin:6px 0 12px;">
        <div class="battery-fill ${r.remaining_seconds <= 5 && !isReveal ? "bar-urgent" : ""}" style="width:${isReveal ? 0 : pct}%"></div>
      </div>
      <h3 class="arcade-prompt">${escapeHtml(q.prompt)}</h3>
      <div class="arcade-opts-grid">${optsHtml}</div>
      ${
        va
          ? `<div class="feedback-banner ${va.is_correct ? "fb-correct" : "fb-wrong"}">
              ${va.is_correct ? `🔥 Correct! +${va.points_earned} pts` : "✕ Not quite — keep pushing!"}
              <span class="meta" style="margin:0;color:inherit;opacity:.85;"> (${r.answered_count}/${r.player_count} locked in)</span>
            </div>`
          : !isReveal
          ? `<div class="meta" style="margin-top:8px;">${r.answered_count}/${r.player_count} players answered</div>`
          : ""
      }
      ${isReveal && q.explanation ? `<div class="exp-box">${escapeHtml(q.explanation)}</div>` : ""}
      <div class="mini-board">${miniBoard}</div>
      ${
        r.is_host && isReveal
          ? `<button type="button" id="arena-next-btn" class="game-btn game-btn-peach full-btn" style="margin-top:12px;">${
              q.index + 1 >= q.total ? "🏆 Show Podium" : "Next Question →"
            }</button>`
          : isReveal
          ? `<div class="waiting-banner">Waiting for host to continue...</div>`
          : ""
      }
    </div>`;
    return;
  }

  // Finished podium
  const medals = ["👑", "🥈", "🥉"];
  const rows = r.players
    .map(
      (p, i) => `<div class="lb-row ${i === 0 ? "lb-row-top" : ""}">
        <span class="lb-rank">${medals[i] || `#${i + 1}`}</span>
        <div class="lb-player">
          <strong>${escapeHtml(p.name)}</strong>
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
    <h2 class="arena-title" style="margin-bottom:10px;">Final Standings — ${escapeHtml(r.quiz_title)}</h2>
    <div class="lb-list">${rows}</div>
    ${
      r.is_host
        ? `<button type="button" id="arena-start-btn" class="game-btn game-btn-mint full-btn" style="margin-top:12px;">🔄 Rematch</button>`
        : `<div class="waiting-banner">Scores saved to the global leaderboard!</div>`
    }
  </div>`;
}

function updateInstallUI() {
  const isStandalone =
    (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
    window.navigator.standalone === true;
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
      statusEl.textContent = "2Byte Hub is installed on this device.";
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
      toast("Installing 2Byte Hub...");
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
  renderSubjects();
  renderSchedule();
  renderModules();
  renderQuizzes();

  const name = localStorage.getItem(NAME_KEY) || "";
  let username = "";
  try {
    const u = JSON.parse(localStorage.getItem(USER_KEY) || "null");
    if (u && u.username) username = u.username;
  } catch (_) {}
  document.getElementById("member-name-input").value = name;
  document.getElementById("greeting").textContent = name
    ? `Signed in as ${name}${username ? ` (@${username})` : ""}.`
    : "Sign in or register so classmates recognize your quiz scores.";
  updatePushStatus();
  updateInstallUI();
  renderAdminUI();
  updateStatus();
}

function getDismissedMsgIds() {
  try {
    const arr = JSON.parse(localStorage.getItem(DISMISSED_MSGS_KEY) || "[]");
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
      localStorage.setItem(DISMISSED_MSGS_KEY, JSON.stringify(ids.slice(-100)));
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
        <span class="online-user-name">${escapeHtml(u.display_name || u.username)}</span>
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
    if (res.ok && isAdmin) fetchPresence();
  } catch (_) {}
}

function startPresenceLoop() {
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
  if (!visible.length) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.classList.remove("hidden");
  bar.innerHTML = visible
    .slice(0, 3)
    .map((m) => {
      const isDirect = Boolean(m.target_user_id);
      const when = formatShortTime(m.created_at);
      return `<div class="admin-msg-banner">
        <div class="admin-msg-banner-body">
          <div class="admin-msg-banner-top">
            <span class="pill ${isDirect ? "pill-today" : "pill-ann"}">${isDirect ? "Direct Message" : "Admin Notice"}</span>
            ${when ? `<span class="meta">${escapeHtml(when)}</span>` : ""}
          </div>
          <div class="admin-msg-banner-title">${escapeHtml(m.title || "Message from Admin")}</div>
          <div class="admin-msg-banner-text">${escapeHtml(m.body)}</div>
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
    const next = Array.isArray(data.messages) ? data.messages : [];
    if (_msgsInitialized) {
      const hasNew = next.some((m) => m && m.id && !_seenMsgIds.has(m.id));
      if (hasNew) playNotifyAlert();
    }
    _seenMsgIds = new Set(next.map((m) => m && m.id).filter(Boolean));
    _msgsInitialized = true;
    inboxMessages = next;
    renderAdminMessagesBar();
  } catch (_) {}
}

function renderAdminUI() {
  const badge = document.getElementById("admin-badge");
  const textEl = document.getElementById("admin-status-text");
  const form = document.getElementById("admin-login-form");
  const panel = document.getElementById("admin-panel");
  const statsGrid = document.getElementById("admin-stats-grid");
  const targetSelect = document.getElementById("admin-msg-target");
  const membersList = document.getElementById("admin-members-list");
  const membersCount = document.getElementById("admin-members-count");
  const sentList = document.getElementById("admin-sent-messages");
  if (!badge || !form || !panel) return;

  badge.textContent = isAdmin ? "Active" : "Locked";
  badge.className = `pill ${isAdmin ? "pill-ann" : "pill-task"}`;
  form.classList.toggle("hidden", isAdmin);
  panel.classList.toggle("hidden", !isAdmin);

  if (isAdmin) {
    textEl.textContent = "Admin mode is unlocked. Manage members, messages, updates, and quizzes.";
    const counts = (adminStats && adminStats.counts) || {};
    const users = (adminStats && adminStats.users) || [];
    const members = (adminStats && adminStats.members) || [];
    const messages = (adminStats && adminStats.messages) || [];

    const items = [
      ["Online Now", counts.online ?? 0],
      ["Accounts", users.length || counts.members || 0],
      ["Updates", counts.tasks ?? "—"],
      ["Quizzes", counts.quizzes ?? "—"],
    ];
    statsGrid.innerHTML = items
      .map(
        ([label, val]) => `<div class="admin-stat"><div class="admin-stat-val">${escapeHtml(val)}</div><div class="admin-stat-label">${escapeHtml(label)}</div></div>`
      )
      .join("");

    // Populate message recipient dropdown
    if (targetSelect) {
      const prev = targetSelect.value;
      targetSelect.innerHTML =
        `<option value="">All Members (Broadcast)</option>` +
        users
          .map(
            (u) =>
              `<option value="${escapeHtml(u.id)}">${escapeHtml(u.display_name)} (@${escapeHtml(u.username)})${u.is_banned ? " [Banned]" : ""}</option>`
          )
          .join("");
      if (prev && users.some((u) => u.id === prev)) targetSelect.value = prev;
    }

    // Merge users + any legacy name-only members
    const userIds = new Set(users.map((u) => u.id));
    const userNames = new Set(users.map((u) => String(u.display_name || "").trim().toLowerCase()));
    const legacyMembers = members.filter(
      (m) => !userIds.has(m.id) && !userNames.has(String(m.display_name || "").trim().toLowerCase())
    );
    const totalCount = users.length + legacyMembers.length;
    if (membersCount) membersCount.textContent = `${totalCount} total`;

    if (membersList) {
      if (!totalCount) {
        membersList.innerHTML = `<div class="meta" style="margin:0;">No members yet.</div>`;
      } else {
        const usersHtml = users
          .map((u) => {
            const banned = Boolean(u.is_banned);
            const isOnline = Boolean(u.is_online) && !banned;
            const joined = formatShortTime(u.created_at);
            return `<div class="admin-member-row ${banned ? "is-banned" : ""}">
              <div class="admin-member-info">
                <div class="admin-member-top">
                  <strong>${escapeHtml(u.display_name)}</strong>
                  ${
                    banned
                      ? `<span class="pill pill-today">Banned</span>`
                      : isOnline
                      ? `<span class="pill pill-online"><span class="online-user-dot" aria-hidden="true"></span> Online</span>`
                      : `<span class="pill pill-task">Offline</span>`
                  }
                </div>
                <div class="meta" style="margin:2px 0 0;">@${escapeHtml(u.username)}${isOnline && u.activity ? ` · <strong>${escapeHtml(u.activity)}</strong>` : ""}${!isOnline && joined ? ` · Joined ${escapeHtml(joined)}` : ""}${banned && u.ban_reason ? ` · ${escapeHtml(u.ban_reason)}` : ""}</div>
              </div>
              <div class="admin-member-actions">
                <button type="button" class="secondary admin-mini-btn" data-user-action="msg" data-user-id="${escapeHtml(u.id)}" data-user-name="${escapeHtml(u.display_name)}">Message</button>
                <button type="button" class="secondary admin-mini-btn" data-user-action="kick" data-user-id="${escapeHtml(u.id)}" data-user-name="${escapeHtml(u.display_name)}">Kick</button>
                ${
                  banned
                    ? `<button type="button" class="admin-mini-btn admin-unban-btn" data-user-action="unban" data-user-id="${escapeHtml(u.id)}" data-user-name="${escapeHtml(u.display_name)}">Unban</button>`
                    : `<button type="button" class="admin-delete-btn admin-mini-btn" data-user-action="ban" data-user-id="${escapeHtml(u.id)}" data-user-name="${escapeHtml(u.display_name)}">Ban</button>`
                }
              </div>
            </div>`;
          })
          .join("");
        const legacyHtml = legacyMembers
          .map(
            (m) => `<div class="admin-member-row">
              <div class="admin-member-info">
                <div class="admin-member-top">
                  <strong>${escapeHtml(m.display_name)}</strong>
                  <span class="pill pill-task">Guest</span>
                </div>
                <div class="meta" style="margin:2px 0 0;">Legacy name entry</div>
              </div>
            </div>`
          )
          .join("");
        membersList.innerHTML = usersHtml + legacyHtml;
      }
    }

    if (sentList) {
      if (!messages.length) {
        sentList.innerHTML = `<div class="meta" style="margin:0;">No messages sent yet.</div>`;
      } else {
        const userMap = new Map(users.map((u) => [u.id, u]));
        sentList.innerHTML = messages
          .map((m) => {
            const target = m.target_user_id ? userMap.get(m.target_user_id) : null;
            const targetLabel = m.target_user_id
              ? target
                ? `To: ${target.display_name}`
                : "To: Member"
              : "Broadcast (All)";
            const when = formatShortTime(m.created_at);
            return `<div class="admin-sent-row">
              <div class="admin-sent-info">
                <div class="admin-member-top">
                  <strong>${escapeHtml(m.title)}</strong>
                  <span class="pill ${m.target_user_id ? "pill-task" : "pill-ann"}">${escapeHtml(targetLabel)}</span>
                </div>
                <div class="meta" style="margin:3px 0 0;">${escapeHtml(m.body)}</div>
                ${when ? `<div class="meta" style="margin:2px 0 0;font-size:11px;">${escapeHtml(when)}</div>` : ""}
              </div>
              <button type="button" class="admin-delete-btn admin-mini-btn" data-delete-msg-id="${escapeHtml(m.id)}">Delete</button>
            </div>`;
          })
          .join("");
      }
    }
  } else {
    textEl.textContent = adminConfigured
      ? "Enter the admin password to manage members, messages, updates, and quizzes."
      : "Set ADMIN_PASSWORD in .env or Railway Variables to enable admin login.";
  }
}

async function handleAdminSendMessage(event) {
  event.preventDefault();
  if (!isAdmin) return;
  const targetEl = document.getElementById("admin-msg-target");
  const titleEl = document.getElementById("admin-msg-title");
  const bodyEl = document.getElementById("admin-msg-body");
  const btn = document.getElementById("admin-send-msg-btn");
  const target_user_id = (targetEl.value || "").trim();
  const title = (titleEl.value || "").trim() || "Message from Admin";
  const body = (bodyEl.value || "").trim();
  if (!body) {
    toast("Type a message first.", true);
    return;
  }
  btn.disabled = true;
  btn.textContent = "Sending...";
  try {
    const res = await fetch("/api/admin/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target_user_id, title, body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Failed to send message.", true);
      return;
    }
    titleEl.value = "";
    bodyEl.value = "";
    const pushed = Number(data.push_sent || 0);
    const total = Number(data.push_total || 0);
    const errs = Array.isArray(data.push_errors) ? data.push_errors : [];
    const label = target_user_id ? "Direct message sent" : "Broadcast sent";
    if (errs.length && pushed === 0) {
      toast(`${label} · push failed (${pushed}/${total}): ${errs[0]}`, true);
    } else if (target_user_id && total === 0) {
      toast(`${label} · no subscribed device for this user yet.`);
    } else {
      toast(`${label} · pushed to ${pushed}/${total} device${total === 1 ? "" : "s"}.`);
    }
    await fetchAdminStats();
    await fetchUserMessages();
    renderAdminUI();
  } catch (_) {
    toast("Unable to reach server.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Send Message";
  }
}

async function handleAdminTestPush() {
  if (!isAdmin) return;
  const btn = document.getElementById("admin-test-push-btn");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Sending Test...";
  }
  try {
    const res = await fetch("/api/admin/push/test", { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Test push failed.", true);
      return;
    }
    const sent = Number(data.sent || 0);
    const total = Number(data.total || 0);
    const errs = Array.isArray(data.errors) ? data.errors : [];
    if (total === 0) {
      toast("No subscribed devices found. Tap Enable Push Alerts on your phone first.", true);
    } else if (errs.length && sent === 0) {
      toast(`Test push failed (${sent}/${total}): ${errs[0]}`, true);
    } else {
      toast(`Test push sent to ${sent}/${total} device${total === 1 ? "" : "s"}.`);
    }
  } catch (_) {
    toast("Unable to reach server.", true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Send Test Push Alert";
    }
  }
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

async function handleAdminDeleteMessage(msgId) {
  if (!isAdmin || !msgId) return;
  if (!confirm("Delete this sent message?")) return;
  try {
    const res = await fetch(`/api/admin/messages/${encodeURIComponent(msgId)}`, { method: "DELETE" });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      toast(data.error || "Delete failed.", true);
      return;
    }
    toast("Message deleted.");
    await fetchAdminStats();
    await fetchUserMessages();
    renderAdminUI();
  } catch (_) {
    toast("Delete failed.", true);
  }
}

async function handleAdminUserAction(action, userId, name) {
  if (!isAdmin || !userId) return;
  if (action === "msg") {
    const targetEl = document.getElementById("admin-msg-target");
    const bodyEl = document.getElementById("admin-msg-body");
    if (targetEl) targetEl.value = userId;
    if (bodyEl) {
      bodyEl.scrollIntoView({ behavior: "smooth", block: "center" });
      bodyEl.focus();
    }
    return;
  }

  let endpoint = "";
  let payload = {};
  let successMsg = "";
  if (action === "kick") {
    if (!confirm(`Kick ${name}? They will be logged out immediately and can log back in later.`)) return;
    endpoint = `/api/admin/users/${encodeURIComponent(userId)}/kick`;
    successMsg = `${name} was kicked.`;
  } else if (action === "ban") {
    const reason = prompt(`Ban ${name}? Optional reason (leave blank for none):`);
    if (reason === null) return;
    endpoint = `/api/admin/users/${encodeURIComponent(userId)}/ban`;
    payload = { reason: reason.trim() };
    successMsg = `${name} was banned.`;
  } else if (action === "unban") {
    if (!confirm(`Unban ${name}?`)) return;
    endpoint = `/api/admin/users/${encodeURIComponent(userId)}/unban`;
    successMsg = `${name} was unbanned.`;
  } else {
    return;
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Action failed.", true);
      return;
    }
    toast(successMsg);
    await fetchAdminStats();
    renderAdminUI();
  } catch (_) {
    toast("Unable to reach server.", true);
  }
}

async function fetchAdminStatus() {
  if (!navigator.onLine) return;
  try {
    const res = await fetch("/api/admin/status");
    if (!res.ok) return;
    const data = await res.json();
    adminConfigured = Boolean(data.configured);
    isAdmin = Boolean(data.is_admin);
    if (isAdmin) {
      await fetchAdminStats();
      fetchPresence();
    } else {
      onlineUsers = [];
    }
    renderAll();
  } catch (_) {}
}

async function fetchAdminStats() {
  try {
    const res = await fetch("/api/admin/stats");
    if (res.ok) adminStats = await res.json();
  } catch (_) {}
}

async function handleAdminLogin(event) {
  event.preventDefault();
  if (!navigator.onLine) {
    toast("You must be online to unlock admin mode.", true);
    return;
  }
  const input = document.getElementById("admin-password-input");
  const password = (input.value || "").trim();
  if (!password) {
    toast("Enter the admin password.", true);
    return;
  }
  try {
    const res = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Admin login failed.", true);
      return;
    }
    input.value = "";
    isAdmin = true;
    adminConfigured = true;
    await fetchAdminStats();
    fetchPresence();
    renderAll();
    toast("Admin mode unlocked.");
  } catch (_) {
    toast("Unable to reach server.", true);
  }
}

async function handleAdminLogout() {
  try {
    await fetch("/api/admin/logout", { method: "POST" });
  } catch (_) {}
  isAdmin = false;
  adminStats = null;
  onlineUsers = [];
  renderOnlineNow();
  renderAll();
  toast("Admin mode locked.");
}

async function handleAdminDelete(kind, id, extra = {}) {
  if (!isAdmin || !id) return;
  let endpoint = "";
  let fetchOpts = { method: "DELETE" };
  let confirmMsg = `Delete this ${kind}? This cannot be undone.`;
  let successMsg = `${kind[0].toUpperCase()}${kind.slice(1)} deleted.`;

  if (kind === "quiz-folder") {
    confirmMsg = `Delete the entire "${id}" quiz folder and all its quizzes? This cannot be undone.`;
    endpoint = "/api/admin/quiz-folders";
    fetchOpts = {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ course_code: id }),
    };
    successMsg = `Folder "${id}" deleted.`;
  } else if (kind === "quiz-module") {
    const label = extra.label || extra.module || "module";
    confirmMsg = `Delete "${label}" inside "${id}" and all its quizzes? This cannot be undone.`;
    endpoint = "/api/admin/quiz-folders";
    fetchOpts = {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ course_code: id, module_prefix: extra.module }),
    };
    successMsg = `${label} deleted.`;
  } else {
    endpoint =
      kind === "task"
        ? `/api/admin/tasks/${encodeURIComponent(id)}`
        : kind === "module"
        ? `/api/admin/modules/${encodeURIComponent(id)}`
        : `/api/admin/quizzes/${encodeURIComponent(id)}`;
  }

  if (!confirm(confirmMsg)) return;
  try {
    const res = await fetch(endpoint, fetchOpts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Delete failed.", true);
      return;
    }
    if (kind === "quiz-folder" && quizFolderCourse === id) {
      quizFolderCourse = null;
      quizFolderModule = null;
    } else if (kind === "quiz-module" && quizFolderModule === extra.module) {
      quizFolderModule = null;
    }
    toast(successMsg);
    await fetchAdminStats();
    await syncNow(false);
  } catch (_) {
    toast("Delete failed. Check your connection.", true);
  }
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

  if (compact.length < 2) {
    toast("Enter at least 2 answer options.", true);
    return;
  }
  if (correctIndex === -1) {
    toast("The selected correct option is blank.", true);
    return;
  }

  draftQuestions.push({ prompt, options: compact, correct_index: correctIndex, explanation });
  ["q-prompt", "q-opt-0", "q-opt-1", "q-opt-2", "q-opt-3", "q-explanation"].forEach(
    (id) => (document.getElementById(id).value = "")
  );
  const firstRadio = document.querySelector('input[name="q-correct"][value="0"]');
  if (firstRadio) firstRadio.checked = true;
  renderQuizzes();
  toast("Question added to draft.");
}

function saveQuizBuilder() {
  const title = document.getElementById("quiz-title").value.trim();
  const course = document.getElementById("quiz-course").value.trim() || "SD-2B";
  if (!title) {
    toast("Enter a quiz title.", true);
    return;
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
  draftQuestions = [];
  document.getElementById("quiz-title").value = "";
  quizFolderCourse = course;
  quizFolderModule = null;
  saveLocal();
  renderQuizzes();
  updateStatus();
  showTab("quizzes");
  toast("Quiz saved to " + course + "!");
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
  activeQuiz = (cache.quizzes || []).find((q) => q.id === quizId);
  if (!activeQuiz || !(activeQuiz.questions || []).length) return;
  soloState = {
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
  const letters = ["A", "B", "C", "D", "E", "F"];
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
        <span class="opt-text">${escapeHtml(opt)}</span>
      </button>`;
    })
    .join("");

  runner.innerHTML = `<div class="card-surface runner-card arcade-runner">
    <div class="card-top">
      <div class="card-actions-inline">
        <span class="game-tag">STAGE ${soloState.index + 1}/${total}</span>
        ${soloState.streak >= 2 ? `<span class="streak-pill">🔥 ${soloState.streak} STREAK</span>` : ""}
      </div>
      <button type="button" id="cancel-quiz-btn" class="secondary">Exit</button>
    </div>
    <div class="meta" style="margin-bottom:6px;">${escapeHtml(activeQuiz.title)} · <strong>${soloState.xpEarned} XP</strong></div>
    <div class="battery-bar" style="margin-bottom:14px;">
      <div class="battery-fill" style="width:${pct}%"></div>
    </div>
    <h3 class="arcade-prompt">${escapeHtml(q.prompt)}</h3>
    <div class="arcade-opts-grid">${optsHtml}</div>
    ${
      soloState.answered
        ? `<div class="feedback-banner ${soloState.lastCorrect ? "fb-correct" : "fb-wrong"}">
            ${
              soloState.lastCorrect
                ? `🎉 Nailed it! +${100 + Math.min(60, (soloState.streak - 1) * 15)} XP`
                : `✕ Oops! Correct: ${escapeHtml(q.options[q.correct_index])}`
            }
          </div>
          ${q.explanation ? `<div class="exp-box">${escapeHtml(q.explanation)}</div>` : ""}
          <button type="button" id="solo-next-btn" class="game-btn game-btn-peach full-btn" style="margin-top:12px;">
            ${soloState.index + 1 >= total ? "🏆 Finish Stage" : "Next Question →"}
          </button>`
        : ""
    }
  </div>`;
}

async function answerSoloChoice(choiceIdx) {
  if (!activeQuiz || !soloState || soloState.answered || soloState.checking) return;
  const q = activeQuiz.questions[soloState.index];
  if (!navigator.onLine) {
    toast("Connect to the internet to check answers.", true);
    return;
  }
  soloState.checking = true;
  let isCorrect = false;
  try {
    const res = await fetch(`/api/quizzes/${encodeURIComponent(activeQuiz.id)}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question_id: q.id, choice_index: choiceIdx }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Unable to verify answer.", true);
      soloState.checking = false;
      return;
    }
    isCorrect = Boolean(data.is_correct);
    q.correct_index = data.correct_index;
    q.explanation = data.explanation || "";
  } catch (_) {
    toast("Unable to reach server.", true);
    soloState.checking = false;
    return;
  }
  soloState.checking = false;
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

function finishSoloQuiz() {
  const score = soloState.score;
  const total = activeQuiz.questions.length;
  const bestStreak = soloState.bestStreak;
  const review = soloState.review;
  const pct = total ? Math.round((score / total) * 100) : 0;
  const tier = pct >= 80 ? "score-high" : pct >= 50 ? "score-mid" : "score-low";
  const rankLabel = pct === 100 ? "PERFECT RUN! 🏆" : pct >= 80 ? "GREAT JOB! 🔥" : pct >= 50 ? "NICE TRY! ⚡" : "LEVEL UP NEXT RUN! 💪";
  const xpBonus = score * 100 + 20;

  const attempt = {
    client_attempt_id: makeId(),
    quiz_id: activeQuiz.id,
    quiz_title: activeQuiz.title,
    member_name: localStorage.getItem(NAME_KEY) || "Anonymous",
    score,
    total,
    submitted_at: new Date().toISOString(),
  };
  cache.attempts = [attempt, ...(cache.attempts || [])];
  outbox.attempts = [...(outbox.attempts || []), attempt];
  saveLocal();

  const missedQuestions = review.filter((r) => !r.isCorrect).map((r) => r.q);
  saveMissedQuestions(activeQuiz.id, missedQuestions);
  const retryQuizId = activeQuiz.id;

  const runner = document.getElementById("quiz-runner");
  runner.innerHTML = `<div class="card-surface runner-card arcade-runner">
    <div class="card-top">
      <span class="game-tag game-tag-peach">${rankLabel}</span>
      <button type="button" id="cancel-quiz-btn" class="secondary">Done</button>
    </div>
    <div class="score-summary">
      <span class="score-big"><span id="score-num">0</span>/${total}</span>
      <span class="xp-gain-pill">+${xpBonus} XP</span>
      ${bestStreak >= 2 ? `<span class="streak-pill">🔥 Best ${bestStreak}</span>` : ""}
    </div>
    <div class="meta" style="margin-bottom:8px;">${pct}% accuracy · ${navigator.onLine ? "Saved & syncing" : "Saved offline"}</div>
    <div class="battery-bar" style="margin-bottom:14px;">
      <div id="score-bar-fill" class="battery-fill ${tier}" style="width:0%"></div>
    </div>
    ${
      missedQuestions.length
        ? `<button type="button" id="retry-missed-summary-btn" class="game-btn game-btn-maroon full-btn" style="margin-bottom:12px;" data-retry-quiz-id="${escapeHtml(retryQuizId)}">
             ↻ Retry ${missedQuestions.length} Wrong Answer${missedQuestions.length === 1 ? "" : "s"} Only
           </button>`
        : ""
    }
    ${review
      .map(({ q, chosenIdx, isCorrect }, i) => {
        const chosenText = chosenIdx === null ? "No answer" : q.options[chosenIdx];
        const correctText = q.options[q.correct_index];
        return `<div class="review-item ${isCorrect ? "correct" : "wrong"}" style="--i:${i}">
          <div><strong>${i + 1}. ${escapeHtml(q.prompt)}</strong></div>
          <div class="meta" style="margin:4px 0 0;">Your answer: ${escapeHtml(chosenText)}</div>
          ${isCorrect ? "" : `<div class="meta" style="margin:2px 0 0;">Correct answer: ${escapeHtml(correctText)}</div>`}
          ${q.explanation ? `<div class="meta" style="margin:2px 0 0;">${escapeHtml(q.explanation)}</div>` : ""}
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
  soloState = null;
  renderQuizzes();
  fetchLeaderboard();
  updateStatus();
  runner.scrollIntoView({ behavior: "smooth", block: "start" });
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

  const total = questions.length;
  const pct = total ? Math.round((score / total) * 100) : 0;
  const tier = pct >= 80 ? "score-high" : pct >= 50 ? "score-mid" : "score-low";
  const attempt = {
    client_attempt_id: makeId(),
    quiz_id: activeQuiz.id,
    quiz_title: activeQuiz.title,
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
        const chosenText = chosenIdx === null ? "No answer" : q.options[chosenIdx];
        const correctText = q.options[q.correct_index];
        return `<div class="review-item ${isCorrect ? "correct" : "wrong"}" style="--i:${i}">
          <div><strong>${i + 1}. ${escapeHtml(q.prompt)}</strong></div>
          <div class="meta" style="margin:4px 0 0;">Your answer: ${escapeHtml(chosenText)}</div>
          ${isCorrect ? "" : `<div class="meta" style="margin:2px 0 0;">Correct answer: ${escapeHtml(correctText)}</div>`}
          ${q.explanation ? `<div class="meta" style="margin:2px 0 0;">${escapeHtml(q.explanation)}</div>` : ""}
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
  runner.scrollIntoView({ behavior: "smooth", block: "start" });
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
    toast("Please enter your real name (at least 2 characters).", true);
    return;
  }
  await persistMemberName(name);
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
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  localStorage.setItem(NAME_KEY, user.display_name);
  localStorage.setItem(MEMBER_ID_KEY, user.id);
}

function setAuthMode(mode) {
  const isRegister = mode === "register";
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
  loginForm.classList.toggle("hidden", isRegister);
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

function hideAuthGate(welcomeMsg = "") {
  const gate = document.getElementById("name-gate");
  if (!gate) return;
  gate.classList.add("leaving");
  setTimeout(() => {
    gate.classList.add("hidden");
    gate.classList.remove("leaving");
    setAppLocked(false);
    if (welcomeMsg) toast(welcomeMsg);
  }, 190);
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
    const res = await fetch("/api/auth/me");
    if (!res.ok) return;
    const data = await res.json();
    if (data.authenticated && data.user) {
      setCachedUser(data.user);
      const gate = document.getElementById("name-gate");
      if (gate) gate.classList.add("hidden");
      setAppLocked(false);
      renderAll();
    } else if (!cachedUser) {
      showAuthGate("login");
    } else {
      // Session expired on server; clear cached user so user can sign back in
      setCachedUser(null);
      localStorage.removeItem(NAME_KEY);
      localStorage.removeItem(MEMBER_ID_KEY);
      renderAll();
      showAuthGate("login");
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
    setCachedUser(data.user);
    renderAll();
    hideAuthGate(`Welcome back, ${data.user.display_name}!`);
    sendPresenceHeartbeat();
    fetchUserMessages();
    syncPushSubscriptionIfGranted();
    fetchLeaderboard(leaderboardQuizFilter);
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
    errorEl.textContent = "Please enter your real name (at least 2 characters).";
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
      body: JSON.stringify({ display_name, username, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.user) {
      errorEl.textContent = data.error || "Registration failed.";
      errorEl.classList.remove("hidden");
      return;
    }
    passInput.value = "";
    confirmInput.value = "";
    setCachedUser(data.user);
    renderAll();
    hideAuthGate(`Welcome, ${data.user.display_name}!`);
    sendPresenceHeartbeat();
    fetchUserMessages();
    syncPushSubscriptionIfGranted();
    fetchLeaderboard(leaderboardQuizFilter);
  } catch (_) {
    errorEl.textContent = "Unable to reach server.";
    errorEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.textContent = "Create Account";
  }
}

async function handleAuthLogout() {
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch (_) {}
  setCachedUser(null);
  localStorage.removeItem(NAME_KEY);
  localStorage.removeItem(MEMBER_ID_KEY);
  renderAll();
  showAuthGate("login");
  toast("Logged out.");
}

function applyTheme(theme) {
  const isDark = theme === "dark";
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  localStorage.setItem(THEME_KEY, isDark ? "dark" : "light");
  const icon = document.getElementById("theme-icon");
  if (icon) icon.textContent = isDark ? "☀️" : "🌙";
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

function bindEvents() {
  document.querySelectorAll("[data-auth-mode]").forEach((btn) => {
    btn.addEventListener("click", () => setAuthMode(btn.dataset.authMode));
  });
  document.getElementById("auth-login-form").addEventListener("submit", handleAuthLogin);
  document.getElementById("auth-register-form").addEventListener("submit", handleAuthRegister);
  document.getElementById("logout-btn").addEventListener("click", handleAuthLogout);
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => showTab(btn.dataset.tab));
  });

  document.querySelectorAll(".chip[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentFilter = btn.dataset.filter;
      document.querySelectorAll(".chip[data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
      renderTasks();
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
    const cb = e.target.closest(".task-done-checkbox[data-toggle-done]");
    if (cb) toggleTaskDone(cb.dataset.toggleDone);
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
  document.getElementById("admin-login-form").addEventListener("submit", handleAdminLogin);
  document.getElementById("admin-logout-btn").addEventListener("click", handleAdminLogout);
  document.getElementById("admin-message-form").addEventListener("submit", handleAdminSendMessage);
  const testPushBtn = document.getElementById("admin-test-push-btn");
  if (testPushBtn) testPushBtn.addEventListener("click", handleAdminTestPush);

  const dropzone = document.getElementById("admin-json-dropzone");
  const jsonFileInput = document.getElementById("admin-json-file");
  if (dropzone && jsonFileInput) {
    dropzone.addEventListener("click", () => jsonFileInput.click());
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        jsonFileInput.click();
      }
    });
    jsonFileInput.addEventListener("change", () => {
      if (jsonFileInput.files && jsonFileInput.files[0]) {
        importQuizJsonFile(jsonFileInput.files[0]);
        jsonFileInput.value = "";
      }
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("is-dragover");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("is-dragover"));
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("is-dragover");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) importQuizJsonFile(file);
    });
  }

  document.addEventListener("click", (e) => {
    if (e.target.closest("#banner-sync-now-btn")) syncNow(true);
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
    const delBtn = e.target.closest(".admin-delete-btn");
    if (delBtn && delBtn.dataset.adminDelete) {
      e.stopPropagation();
      handleAdminDelete(delBtn.dataset.adminDelete, delBtn.dataset.id, {
        module: delBtn.dataset.module,
        label: delBtn.dataset.label,
      });
      return;
    }

    const userActionBtn = e.target.closest("[data-user-action]");
    if (userActionBtn) {
      e.stopPropagation();
      handleAdminUserAction(
        userActionBtn.dataset.userAction,
        userActionBtn.dataset.userId,
        userActionBtn.dataset.userName
      );
      return;
    }

    const delMsgBtn = e.target.closest("[data-delete-msg-id]");
    if (delMsgBtn) {
      e.stopPropagation();
      handleAdminDeleteMessage(delMsgBtn.dataset.deleteMsgId);
      return;
    }

    const dismissMsgBtn = e.target.closest("[data-dismiss-msg]");
    if (dismissMsgBtn) {
      dismissAdminMessage(dismissMsgBtn.dataset.dismissMsg);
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
      return;
    }

    const subjTabBtn = e.target.closest("[data-subj-tab]");
    if (subjTabBtn) {
      subjectSubTab = subjTabBtn.dataset.subjTab;
      renderSubjects();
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
    const courseBtn = e.target.closest("[data-open-quiz-course]");
    if (courseBtn) {
      quizFolderCourse = courseBtn.dataset.openQuizCourse;
      quizFolderModule = null;
      renderQuizzes();
      return;
    }
    const modBtn = e.target.closest("[data-open-quiz-module]");
    if (modBtn) {
      quizFolderModule = modBtn.dataset.openQuizModule;
      renderQuizzes();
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
    const courseBtn = e.target.closest("[data-open-quiz-course]");
    if (courseBtn) {
      e.preventDefault();
      quizFolderCourse = courseBtn.dataset.openQuizCourse;
      quizFolderModule = null;
      renderQuizzes();
      return;
    }
    const modBtn = e.target.closest("[data-open-quiz-module]");
    if (modBtn) {
      e.preventDefault();
      quizFolderModule = modBtn.dataset.openQuizModule;
      renderQuizzes();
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

  window.addEventListener("online", () => syncNow(false));
  window.addEventListener("offline", updateStatus);
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    updateInstallUI();
  });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    updateInstallUI();
    toast("2Byte Hub installed!");
  });
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((err) => console.warn("SW register failed:", err));
}

initTheme();
bindEvents();
checkNameGate();
refreshCachedModuleSet().then(() => {
  renderAll();
  fetchAdminStatus();
  fetchUserMessages();
  fetchCompletedTasks();
  syncPushSubscriptionIfGranted();
  setInterval(renderNextClassBanner, 60000);
  sendPresenceHeartbeat();
  startPresenceLoop();
  fetchLanInfo();
  fetchLeaderboard();
  syncNow(false);
});
