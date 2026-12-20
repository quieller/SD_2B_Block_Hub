const STATE_KEY = "sd2b_data_v2";
const OUTBOX_KEY = "sd2b_outbox_v2";
const NAME_KEY = "sd2b_name";
const MEMBER_ID_KEY = "sd2b_member_id";
const MODULE_CACHE = "sd2b-modules-v1";

const TAB_TITLES = {
  home: "Updates",
  subjects: "Subjects",
  schedule: "Schedule",
  modules: "Modules",
  quizzes: "Quizzes",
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
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(public_key),
    });
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscription: sub, member_name: localStorage.getItem(NAME_KEY) || "" }),
    });
    if (!res.ok) throw new Error("Failed to save subscription.");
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
  ["home", "subjects", "schedule", "modules", "quizzes", "profile"].forEach((t) => {
    const panel = document.getElementById(`tab-${t}`);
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

  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tab);
  });

  const titleEl = document.getElementById("page-title");
  if (titleEl) {
    titleEl.textContent =
      tab === "subjects" && selectedSubjectCode ? selectedSubjectCode : TAB_TITLES[tab] || "SD - 2B";
  }

  if (tab === "profile") updatePushStatus();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function getSubjectCode(raw) {
  const s = String(raw || "").trim();
  if (!s) return "General";
  // Extract code like "IT 2206", "PE 4", "GEM" from "#673 - IT 2206 (Database Management System)"
  const stripped = s.replace(/^#\d+\s*-\s*/i, "");
  const m = stripped.match(/^([A-Za-z]{2,}\s*\d+[A-Za-z0-9]*)/);
  if (m) return m[1].replace(/\s+/g, " ").toUpperCase();
  const mWord = stripped.match(/^([A-Za-z]{2,})\b/);
  if (mWord && mWord[1].toUpperCase() === "GEM") return "GEM";
  return stripped.replace(/\s*\(.+\)\s*$/, "").trim() || "General";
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
  const code = getSubjectCode(t.course_code);
  const metaBits = compactSubject ? [] : [code];
  if (t.due_at) metaBits.push(`Due ${t.due_at}`);
  else if (t.posted_at) metaBits.push(t.posted_at);

  const href = safeHref(t.source_url);
  const cleaned = cleanTaskBody(t.body);
  const isLong = cleaned.length > 155 || cleaned.split("\n").length > 3;

  return `<article class="card card-animate task-card" style="--i:${idx}">
    <div class="card-top">
      <div class="card-actions-inline">
        <span class="pill ${isAnn ? "pill-ann" : "pill-task"}">${isAnn ? "Announcement" : "Task"}</span>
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
  const tasks = (cache.tasks || []).filter((t) => {
    if (currentFilter === "all") return true;
    const kind = String(t.kind || "task").toLowerCase();
    return currentFilter === "announcement" ? kind === "announcement" : kind !== "announcement";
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
    const code = getSubjectCode(rawCode);
    if (!map.has(code)) {
      map.set(code, { code, name: "", professor: "", tasks: [], quizzes: [], modules: [], schedule: [] });
    }
    const entry = map.get(code);
    const derivedName = rawName || getSubjectName(rawCode);
    if (!entry.name && derivedName) entry.name = derivedName;
    if (!entry.professor && prof) entry.professor = prof;
    return entry;
  };

  (cache.schedule || []).forEach((s) => ensure(s.course_code, s.course_name, s.professor_name).schedule.push(s));
  (cache.tasks || []).forEach((t) => ensure(t.course_code, "", "").tasks.push(t));
  (cache.quizzes || []).forEach((q) => ensure(q.course_code, "", "").quizzes.push(q));
  (cache.modules || []).forEach((m) => ensure(m.course_code, "", "").modules.push(m));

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
  const list = cache.schedule || [];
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
  const modules = cache.modules || [];
  const countEl = document.getElementById("modules-count");
  if (countEl) countEl.textContent = `${modules.length} file${modules.length === 1 ? "" : "s"}`;

  const el = document.getElementById("modules-list");
  if (!modules.length) {
    el.innerHTML = `<div class="empty-state">No modules uploaded yet.</div>`;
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

function renderQuizzes() {
  const quizzes = cache.quizzes || [];
  const qCountEl = document.getElementById("quizzes-count");
  if (qCountEl) qCountEl.textContent = `${quizzes.length} quiz${quizzes.length === 1 ? "" : "zes"}`;

  const listEl = document.getElementById("quizzes-list");
  listEl.innerHTML = quizzes.length
    ? quizzes
        .map((q, idx) => {
          const count = (q.questions || []).length;
          const author = q.source === "bot" ? "Block Bot" : q.created_by || "Classmate";
          return `<article class="card card-animate" style="--i:${idx}">
            <div class="card-top">
              <span class="pill ${q.source === "bot" ? "pill-ann" : "pill-task"}">${escapeHtml(author)}</span>
              <div class="card-actions-inline">
                <span class="meta count-label">${count} Q${count === 1 ? "" : "s"}</span>
                ${isAdmin ? `<button type="button" class="admin-delete-btn" data-admin-delete="quiz" data-id="${escapeHtml(q.id)}">Delete</button>` : ""}
              </div>
            </div>
            <h3>${escapeHtml(q.title)}</h3>
            <div class="meta">${escapeHtml(q.course_code || "SD-2B")}</div>
            <button type="button" class="start-quiz-btn" data-quiz-id="${escapeHtml(q.id)}">Start Quiz</button>
          </article>`;
        })
        .join("")
    : `<div class="empty-state">No quizzes available yet.</div>`;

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
          return `<div class="score-row">
            <div>
              <strong>${escapeHtml(a.member_name)}</strong>
              <div class="meta" style="margin:0;">${escapeHtml(qTitle)}${when ? ` · ${escapeHtml(when)}` : ""}</div>
            </div>
            <span class="score-pill">${escapeHtml(a.score)}/${escapeHtml(a.total)}</span>
          </div>`;
        })
        .join("")
    : `<div class="meta" style="margin:0;">No attempts recorded yet.</div>`;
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
  document.getElementById("member-name-input").value = name;
  document.getElementById("greeting").textContent = name
    ? `Signed in as ${name}.`
    : "Enter your name so classmates recognize your quiz scores.";
  updatePushStatus();
  updateInstallUI();
  renderAdminUI();
  updateStatus();
}

function renderAdminUI() {
  const badge = document.getElementById("admin-badge");
  const textEl = document.getElementById("admin-status-text");
  const form = document.getElementById("admin-login-form");
  const panel = document.getElementById("admin-panel");
  const statsGrid = document.getElementById("admin-stats-grid");
  if (!badge || !form || !panel) return;

  badge.textContent = isAdmin ? "Active" : "Locked";
  badge.className = `pill ${isAdmin ? "pill-ann" : "pill-task"}`;
  form.classList.toggle("hidden", isAdmin);
  panel.classList.toggle("hidden", !isAdmin);

  if (isAdmin) {
    textEl.textContent = "Admin mode is unlocked. Delete buttons are enabled across Updates, Modules, and Quizzes.";
    const counts = (adminStats && adminStats.counts) || {};
    const items = [
      ["Members", counts.members ?? "—"],
      ["Push Devices", counts.push_subscriptions ?? "—"],
      ["Updates", counts.tasks ?? "—"],
      ["Quizzes", counts.quizzes ?? "—"],
    ];
    statsGrid.innerHTML = items
      .map(
        ([label, val]) => `<div class="admin-stat"><div class="admin-stat-val">${escapeHtml(val)}</div><div class="admin-stat-label">${escapeHtml(label)}</div></div>`
      )
      .join("");
  } else {
    textEl.textContent = adminConfigured
      ? "Enter the admin password to manage updates, modules, quizzes, and stats."
      : "Set ADMIN_PASSWORD in .env or Railway Variables to enable admin login.";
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
    if (isAdmin) await fetchAdminStats();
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
  renderAll();
  toast("Admin mode locked.");
}

async function handleAdminDelete(kind, id) {
  if (!isAdmin || !id) return;
  if (!confirm(`Delete this ${kind}? This cannot be undone.`)) return;
  const endpoint =
    kind === "task"
      ? `/api/admin/tasks/${encodeURIComponent(id)}`
      : kind === "module"
      ? `/api/admin/modules/${encodeURIComponent(id)}`
      : `/api/admin/quizzes/${encodeURIComponent(id)}`;
  try {
    const res = await fetch(endpoint, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      toast(data.error || "Delete failed.", true);
      return;
    }
    toast(`${kind[0].toUpperCase()}${kind.slice(1)} deleted.`);
    await fetchAdminStats();
    await syncNow(false);
  } catch (_) {
    toast("Delete failed. Check your connection.", true);
  }
}

async function uploadModule() {
  const fileInput = document.getElementById("module-file");
  const titleInput = document.getElementById("module-title");
  const courseInput = document.getElementById("module-course");
  const btn = document.getElementById("upload-btn");

  if (!navigator.onLine) {
    toast("You must be online to upload a module.", true);
    return;
  }
  if (!fileInput.files.length) {
    toast("Select a file to upload.", true);
    return;
  }

  const fd = new FormData();
  fd.append("file", fileInput.files[0]);
  fd.append("title", titleInput.value.trim() || fileInput.files[0].name);
  fd.append("course_code", courseInput.value.trim() || "SD-2B");

  btn.disabled = true;
  btn.textContent = "Uploading...";
  try {
    const res = await fetch("/api/modules/upload", { method: "POST", body: fd });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      toast(data.error || "Upload failed.", true);
      return;
    }
    fileInput.value = "";
    titleInput.value = "";
    toast("Module uploaded successfully.");
    await syncNow();
  } catch (err) {
    console.warn("Upload failed:", err);
    toast("Upload failed. Check your connection.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Upload Module";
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
  saveLocal();
  renderQuizzes();
  updateStatus();
  toast("Quiz saved. Syncing...");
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
  if (!activeQuiz) return;
  const total = (activeQuiz.questions || []).length;
  const runner = document.getElementById("quiz-runner");
  runner.classList.remove("hidden");
  runner.innerHTML = `<div class="card-surface runner-card">
    <div class="card-top">
      <h2 style="margin:0;font-size:18px;">${escapeHtml(activeQuiz.title)}</h2>
      <button type="button" id="cancel-quiz-btn" class="secondary">Close</button>
    </div>
    <div class="meta">${escapeHtml(activeQuiz.course_code || "SD-2B")} · ${total} question${total === 1 ? "" : "s"}</div>
    <div class="quiz-progress-wrap">
      <div class="quiz-progress-meta">
        <span id="quiz-progress-text">0 of ${total} answered</span>
      </div>
      <div class="progress-track"><div id="quiz-progress-fill" class="progress-fill"></div></div>
    </div>
    ${(activeQuiz.questions || [])
      .map(
        (q, i) => `<div class="quiz-q">
          <div><strong>${i + 1}. ${escapeHtml(q.prompt)}</strong></div>
          ${(q.options || [])
            .map(
              (opt, oi) =>
                `<label class="quiz-opt"><input type="radio" name="q${i}" value="${oi}"> <span>${escapeHtml(opt)}</span></label>`
            )
            .join("")}
        </div>`
      )
      .join("")}
    <button type="button" id="submit-quiz-btn" class="full-btn">Submit Quiz</button>
  </div>`;
  runner.scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeQuizRunner() {
  activeQuiz = null;
  const runner = document.getElementById("quiz-runner");
  runner.classList.add("hidden");
  runner.innerHTML = "";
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

function checkNameGate() {
  const existing = (localStorage.getItem(NAME_KEY) || "").trim();
  const gate = document.getElementById("name-gate");
  if (!gate) return;
  if (existing.length < 2) {
    gate.classList.remove("hidden", "leaving");
    setAppLocked(true);
    const input = document.getElementById("name-gate-input");
    if (input) setTimeout(() => input.focus(), 80);
  } else {
    gate.classList.add("hidden");
    setAppLocked(false);
  }
}

async function submitNameGate(event) {
  event.preventDefault();
  const input = document.getElementById("name-gate-input");
  const errorEl = document.getElementById("name-gate-error");
  const gate = document.getElementById("name-gate");
  const name = (input.value || "").trim().replace(/\s+/g, " ");

  if (name.length < 2) {
    errorEl.textContent = "Please enter your real name (at least 2 characters).";
    errorEl.classList.remove("hidden");
    input.focus();
    return;
  }

  errorEl.classList.add("hidden");
  localStorage.setItem(NAME_KEY, name);
  renderAll();
  gate.classList.add("leaving");
  setTimeout(() => {
    gate.classList.add("hidden");
    gate.classList.remove("leaving");
    setAppLocked(false);
    toast(`Welcome, ${name}.`);
  }, 190);
  persistMemberName(name);
}

function bindEvents() {
  document.getElementById("name-gate-form").addEventListener("submit", submitNameGate);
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

  document.getElementById("sync-btn").addEventListener("click", () => syncNow(true));
  document.getElementById("header-sync-btn").addEventListener("click", () => syncNow(true));
  document.getElementById("upload-btn").addEventListener("click", uploadModule);
  document.getElementById("add-question-btn").addEventListener("click", addDraftQuestion);
  document.getElementById("save-quiz-btn").addEventListener("click", saveQuizBuilder);
  document.getElementById("save-name-btn").addEventListener("click", saveName);
  document.getElementById("enable-push-btn").addEventListener("click", enablePush);
  document.getElementById("install-app-btn").addEventListener("click", triggerInstall);
  document.getElementById("profile-install-btn").addEventListener("click", triggerInstall);
  document.getElementById("admin-login-form").addEventListener("submit", handleAdminLogin);
  document.getElementById("admin-logout-btn").addEventListener("click", handleAdminLogout);

  document.addEventListener("click", (e) => {
    const delBtn = e.target.closest(".admin-delete-btn");
    if (delBtn) {
      handleAdminDelete(delBtn.dataset.adminDelete, delBtn.dataset.id);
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

  document.getElementById("quizzes-list").addEventListener("click", (e) => {
    const btn = e.target.closest(".start-quiz-btn");
    if (btn) startQuiz(btn.dataset.quizId);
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
    if (e.target.closest("#cancel-quiz-btn")) closeQuizRunner();
    if (e.target.closest("#submit-quiz-btn")) submitQuiz();
  });
  runner.addEventListener("change", (e) => {
    if (e.target.matches('input[type="radio"]')) {
      const name = e.target.name;
      runner.querySelectorAll(`input[name="${name}"]`).forEach((input) => {
        const label = input.closest(".quiz-opt");
        if (label) label.classList.toggle("selected", input.checked);
      });
      updateQuizProgress();
    }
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

bindEvents();
checkNameGate();
refreshCachedModuleSet().then(() => {
  renderAll();
  fetchAdminStatus();
  syncNow(false);
});
