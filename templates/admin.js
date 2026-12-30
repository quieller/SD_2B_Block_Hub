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

function renderAdminUI() {
  const statsGrid = document.getElementById("admin-stats-grid");
  const targetSelect = document.getElementById("admin-msg-target");
  const membersList = document.getElementById("admin-members-list");
  const membersCount = document.getElementById("admin-members-count");
  const sentList = document.getElementById("admin-sent-messages");
  if (!statsGrid) return;
  if (isAdmin) {
    const counts = (adminStats && adminStats.counts) || {};
    const users = (adminStats && adminStats.users) || [];
    const members = (adminStats && adminStats.members) || [];
    const messages = (adminStats && adminStats.messages) || [];

    const items = [
      ["Online now", counts.online ?? 0],
      ["Accounts", users.length || counts.members || 0],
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
        `<option value="">All members (broadcast)</option>` +
        users
          .map(
            (u) =>
              `<option value="${escapeHtml(u.id)}">${escapeHtml(u.display_name)} (@${escapeHtml(u.username)})${u.is_banned ? " [Banned]" : ""}</option>`
          )
          .join("");
      if (prev && users.some((u) => u.id === prev)) targetSelect.value = prev;
    }

    const recipient = document.getElementById("test-recipient");
    if (recipient) {
      const selected = recipient.value;
      recipient.length = 1;
      for (const u of users.filter(u=>!u.is_banned)) {
        recipient.add(new Option(`${u.display_name} (@${u.username})`, u.id));
      }
      if (selected) recipient.value = selected;
      if (recipient.selectedIndex < 0) {
        recipient.selectedIndex = 0;
        recipient.dispatchEvent(new Event("change"));
      }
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
        membersList.innerHTML = `<div class="no-margin meta">No members yet.</div>`;
      } else {
        const usersHtml = users
          .map((u) => {
            const banned = Boolean(u.is_banned);
            const isOnline = Boolean(u.is_online) && !banned;
            const joined = formatShortTime(u.created_at);
            const adminRole = u.role==="super_admin" ? "Super admin" : u.role==="block_admin" ? "Block admin" : "";
            const affiliation = [adminRole,u.block_name].filter(Boolean).join(" · ");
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
                ${affiliation ? '<div class="caption-gap meta">'+escapeHtml(affiliation)+'</div>' : ""}
                <div class="caption-gap meta">@${escapeHtml(u.username)}${isOnline && u.activity ? ` · <strong>${escapeHtml(u.activity)}</strong>` : ""}${!isOnline && joined ? ` · Joined ${escapeHtml(joined)}` : ""}${banned && u.ban_reason ? ` · ${escapeHtml(u.ban_reason)}` : ""}</div>
              </div>
              <div class="admin-member-actions">
                <button type="button" class="secondary admin-mini-btn" data-user-action="msg" data-user-id="${escapeHtml(u.id)}" data-user-name="${escapeHtml(u.display_name)}">Message</button>
                ${u.role !== "super_admin" ? `<button type="button" class="secondary admin-mini-btn" data-user-action="reset" data-user-id="${escapeHtml(u.id)}" data-user-name="@${escapeHtml(u.username)}">Reset password</button>` : ""}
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
                <div class="caption-gap meta">Legacy name entry</div>
              </div>
            </div>`
          )
          .join("");
        membersList.innerHTML = usersHtml + legacyHtml;
      }
    }

    if (sentList) {
      if (!messages.length) {
        sentList.innerHTML = `<div class="no-margin meta">Send a message above to start your history of class and private updates.</div>`;
      } else {
        const userMap = new Map(users.map((u) => [u.id, u]));
        sentList.innerHTML = messages
          .map((m) => {
            const target = m.target_user_id ? userMap.get(m.target_user_id) : null;
            const targetLabel = m.target_user_id
              ? target
                ? `To: ${target.display_name}`
                : "To: Member"
              : m.block_id ? "Block announcement" : "Broadcast (All)";
            const when = formatShortTime(m.created_at);
            return `<div class="admin-sent-row">
              <div class="admin-sent-info">
                <div class="admin-member-top">
                  <strong>${escapeHtml(m.title)}</strong>
                  <span class="pill ${m.target_user_id ? "pill-task" : "pill-ann"}">${escapeHtml(targetLabel)}</span>
                </div>
                <div class="caption-gap meta">${escapeHtml(m.body)}</div>
                ${when ? `<div class="time-caption meta">${escapeHtml(when)}</div>` : ""}
              </div>
              <button type="button" class="admin-delete-btn admin-mini-btn" data-delete-msg-id="${escapeHtml(m.id)}">Delete</button>
            </div>`;
          })
          .join("");
      }
    }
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
  const title = (titleEl.value || "").trim() || "Message from an admin";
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
    const android = data.android?.devices ?
      `Android push accepted for ${data.android.accepted}/${data.android.devices} devices.` :
      "No Android push devices registered. Background checks may be delayed.";
    toast(`${label}. Browser push ${pushed}/${total}. ${android}`, Boolean(errs.length || data.android?.accepted < data.android?.devices));
    await fetchAdminStats();
    await fetchUserMessages();
    renderAdminUI();
  } catch (_) {
    toast("Unable to reach server.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Send message";
  }
}

function bindReminderTest() {
  const panel = document.getElementById("test-reminder");
  let lessons = [];
  const select = panel.querySelector("#test-lesson");
  const phase = panel.querySelector("#test-phase");
  const send = panel.querySelector("#admin-test-push-btn");
  const status = panel.querySelector("#test-status");
  const recipient = panel.querySelector("#test-recipient");
  recipient.onchange = () => {
    send.textContent = recipient.value ? "Send to account" : "Send to this device";
    status.textContent = "";
  };
  const chosen = () => lessons[select.value];
  function describe() {
    const lesson = chosen();
    if (!lesson) return;
    const online = lesson.room === "OL";
    const linked = cache.class_reminders?.links?.[lesson.course_code];
    phase.options[0].disabled = !online;
    if (!online) phase.value = "early";
    panel.querySelector("#test-link-info").textContent = !online ? "In-person class" :
      linked ? "Opens the saved Google Meet link." : "No Meet link saved for this subject.";
    status.textContent = "";
  }
  select.onchange = describe;
  panel.ontoggle = () => { if (panel.open) describe(); };
  panel.querySelector("#preview-class").onclick = () => {
    const lesson = chosen();
    const start = _parseTimeToMinutes(lesson.start_time);
    showClassAlert({...lesson, course_name:cache.class_reminders.courses[lesson.course_code],
      startMins:start, endMins:_parseTimeToMinutes(lesson.end_time)}, start-(phase.value==="early"?15:0), true);
  };
  send.onclick = async () => {
    const lesson = chosen();
    const timing = phase.value;
    const target = recipient.value;
    const name = recipient.selectedOptions[0].text;
    if (target && !confirm(`Send a test reminder for ${lesson.course_code} to all subscribed devices of ${name}?`)) return;
    send.disabled = recipient.disabled = true;
    status.textContent = "Sending test…";
    try {
      const dataTarget = {target_user_id:target};
      if (!target && window.androidTools) {
        if (!window.androidTools.reminders) {
          status.textContent = "Enable class reminders in Profile first.";
          return;
        }
        delete dataTarget.target_user_id;
        dataTarget.android_device = true;
      } else if (!target) {
        const reg = await navigator.serviceWorker?.getRegistration();
        const sub = await reg?.pushManager?.getSubscription();
        if (!sub || window.Notification?.permission !== "granted") {
          status.textContent = "Open Profile and select Enable notifications first.";
          return;
        }
        delete dataTarget.target_user_id;
        dataTarget.endpoint = sub.endpoint;
      }
      const response = await fetch("/api/admin/push/test", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...dataTarget, lesson_id:lesson.id,course:lesson.course_code, day:lesson.day_of_week, phase:timing})
      });
      const data = await response.json();
      if (response.ok && data.reminder && window.androidTools) {
        window.androidTools.notifyTest(data.reminder);
        status.textContent = "Test requested on this Android device.";
        return;
      }
      if (response.ok && data.android_queued) {
        const browser = data.browser_error ? "Some browser alerts failed." : "Browser alerts sent to "+data.sent+" of "+data.total+" devices.";
        status.textContent = "Android test queued for "+name+". Background delivery can take time. Open the app to check now. Tests expire in one hour. "+browser;
        return;
      }
      status.textContent = response.ok ? (target ? `Test sent to ${data.sent} of ${data.total} devices for ${name}.` : "Test sent to this device only. Check your notifications.") :
        data.error || "Could not send the test.";
    } catch (_) {
      status.textContent = "Could not send the test. Check your connection and try again.";
    } finally {
      send.disabled = recipient.disabled = false;
    }
  };
  return settings => {
    const previous=chosen()?.id;
    lessons=settings.lessons || [];
    panel.hidden=!lessons.length;
    select.replaceChildren(...lessons.map((lesson,i)=>new Option(
      [lesson.course_code,lesson.day_of_week,lesson.start_time,lesson.room==="OL"?"Online":lesson.room].filter(Boolean).join(" · "),i)));
    if (!lessons.length) return;
    const index=lessons.findIndex(s=>s.id===previous);
    if (panel.open && index>=0) select.selectedIndex=index;
    else {
      const index = lessons.findIndex(s=>s.room==="OL" && settings.links[s.course_code]);
      select.selectedIndex = Math.max(index,0);
    }
    describe();
  };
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
  if (action === "reset") {
    if (!confirm("Generate a new reset code for " + name + "? Previous codes will expire.")) return;
    try {
      const res = await fetch("/api/admin/users/" + encodeURIComponent(userId) + "/reset", { method: "POST" });
      const data = await res.json();
      if (!res.ok) return toast(data.error, true);
      if (isAdmin) prompt("Share privately with " + name + " after verifying their identity. Valid for 15 minutes.", data.code);
    } catch (_) { toast("Unable to issue a reset code.", true); }
    return;
  }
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

async function fetchAdminStats() {
  try {
    const res = await fetch("/api/admin/stats");
    if (res.ok) adminStats = await res.json();
  } catch (_) {}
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
      kind === "module"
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

document.addEventListener("change", async e => {
  if (!isAdmin || !e.target.matches("[data-term]")) return;
  try {
    const res = await fetch("/api/admin/modules/" + encodeURIComponent(e.target.dataset.term) + "/term", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({term: e.target.value}),
    });
    if (!res.ok) throw new Error();
    await syncNow();
  } catch (_) {
    renderModules();
    toast("Connect to update the term.", true);
  }
});

function bindReminderSettings() {
  const panel = document.getElementById("reminder-settings");
  const refreshTest = bindReminderTest();
  const state = panel.querySelector("#reminder-state");
  const date = panel.querySelector("#resume-date");
  const pause = panel.querySelector("#pause-classes");
  const form = panel.querySelector("#meet-form");
  const save = form.querySelector("button");
  date.min = campus.token(campus.key()+1);
  let paused = false;
  async function update(change) {
    pause.disabled = save.disabled = true;
    try {
      const previousBlock=cache.ilearn_block?.id;
      const response = change ? await fetch("/api/admin/class-reminders", {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(change)
      }) : await fetch("/api/class-reminders");
      const settings = await response.json();
      if (!response.ok) throw new Error(settings.error || "Could not load class settings.");
      if (!panel.isConnected || previousBlock!==cache.ilearn_block?.id || ownerId!==getCachedUser()?.id) return;
      cache.class_reminders = settings;
      refreshTest(settings);
      saveLocal();
      renderNextClassBanner();
      paused = settings.paused;
      state.textContent = paused ? (settings.resume_on ? "Paused until " + settings.resume_on + " · PHT" : "Paused until you resume") : "On · 15 minutes before class and when online classes start";
      pause.textContent = paused ? "Resume now" : "Pause class alerts";
      date.parentElement.hidden = paused;
      panel.querySelector(".reminder-controls + p").hidden = paused;
      date.value = "";
      if (!change || change.links) {
        panel.querySelector("#meet-fields").innerHTML = Object.entries(settings.courses).map(([code,name])=>{
          const auto = settings.detected[code];
          const source = settings.overrides[code] ? "Admin link" : auto ? "From iLearnU" : "Needs a link";
          return `<label><b>${escapeHtml(code)}</b> · ${escapeHtml(name)}
            <span class="meta">${source}</span>
            <input type="url" name="${escapeHtml(code)}" aria-label="${escapeHtml(code)} Google Meet link"
              placeholder="${escapeHtml(auto || "https://meet.google.com/…")}" value="${escapeHtml(settings.overrides[code] || "")}"></label>`;
        }).join("");
      }
      if (change) toast(change.links ? "Meet links saved." : paused ? "Class alerts paused for everyone." : "Class alerts resumed.");
    } catch (err) {
      if (!change) state.textContent="Reconnect and reload to manage class alerts.";
      toast(err.message || "Unable to save class settings.",true);
    } finally {
      pause.disabled = false;
      save.disabled = !form.querySelector("input");
      form.closest("details").hidden=save.disabled;
    }
  }
  panel.addEventListener("refresh-classes",()=>update());
  pause.onclick=()=>update({paused:!paused,resume_on:date.value});
  form.onsubmit=event=>{
    event.preventDefault();
    update({block_id:cache.ilearn_block?.id,links:Object.fromEntries(new FormData(form))});
  };
  update();
}

function bindBlocks() {
  const panel=document.getElementById("blocks-admin");
  const el=id=>panel.querySelector("#"+id);
  const feedback=el("block-feedback"), list=el("block-list"), setup=el("block-setup");
  const instructions=el("block-instructions");
  const escape=escapeHtml;
  let busy=false, openSubjects=false;
  function clearSetup() {
    instructions.value="";
    setup.hidden=true;
    delete setup.dataset.block;
  }
  function render(blocks) {
    const opened=new Set(Array.from(list.querySelectorAll("details[open]"),d=>d.id));
    const action=(value,label,warning=false)=>`<button type="button" class="secondary${warning?" warning":""}" data-block-do="${value}">${label}</button>`;
    function member(m,paused) {
      const label=({super_admin:"Super admin",block_admin:"Block admin",student:"Student"})[m.role];
      const allow=isAdmin || (!paused && m.role==="student");
      return `<div class="block-actions block-member" data-user="${escape(m.id)}">
        <span>${escape(m.name)} (@${escape(m.username)})<small class="meta">${label}</small></span>
        ${isAdmin && m.role!=="super_admin" ? (m.role==="block_admin" ?
          action("demote","Revoke admin",true):action("promote","Make block admin")):""}
        ${allow && m.role!=="super_admin" ? action("remove","Remove",true):""}</div>`;
    }
    function subjectEditor(block) {
      const id=escape(block.id);
      const subjects=block.subjects || [];
      const options=subjects.map(s=>`<option value="${escape(s.code)}">${escape(s.code)}</option>`).join("");
      const editable=!block.paused || isAdmin;
      const rows=subjects.map(s=>`<div class="subject-entry" data-code="${escape(s.code)}" data-name="${escape(s.name)}">
          <b>${escape(s.code)}</b> ${escape(s.name)}
          <small class="meta">${s.imported?(s.manual?"Manual + iLearnU":"iLearnU"):"Manual"}</small>
          ${editable?`<div class="block-actions">${action("edit_subject",s.manual?"Edit":"Add details")}
            ${s.manual && s.imported?action("remove_subject","Use imported title"):""}
            ${isAdmin?action("archive_subject","Remove subject",true):
              s.manual && !s.imported?action("remove_subject","Remove",true):""}</div>`:""}
        </div>`).join("");
      const removed=isAdmin ? block.removed_subjects || [] : [];
      const removedList=removed.length ? `<details id="removed-${id}">
        <summary>Removed subjects (${removed.length})</summary>
        <p class="meta">These stay hidden when iLearnU syncs. Restore a subject to show it again.</p>
        ${removed.map(s=>`<div class="subject-entry" data-code="${escape(s.code)}">
          <b>${escape(s.code)}</b> ${escape(s.name)}
          ${action("restore_subject","Restore")}
        </div>`).join("")}
      </details>` : "";
      const slots=block.schedule.map(slot=>`<div class="subject-entry" data-slot="${slot.id}">
          <b>${escape(slot.course_code)}</b> · ${escape(slot.day_of_week)}<br>
          ${escape(slot.start_time)} – ${escape(slot.end_time)}
          <small class="meta">${escape([slot.room==="OL"?"Online":slot.room,slot.professor_name].filter(Boolean).join(" · "))}</small>
          ${editable?action("remove_class","Remove time",true):""}
        </div>`).join("");
      return `<details class="subject-editor" id="subjects-${id}">
        <summary>Subjects (${subjects.length})</summary>
        ${editable?`<form class="subject-form" data-action="save_subject">
          <label>Subject code<input name="code" placeholder="e.g. BIO 101" maxlength="40" required></label>
          <label>Subject name (optional)<input name="name" placeholder="e.g. Biology" maxlength="120"></label>
          <button type="submit">Add subject</button>
          <button type="reset" class="secondary" hidden>Cancel edit</button>
          <p class="meta" role="status"></p>
        </form>`:""}
        ${rows || '<p class="meta">No subjects yet.</p>'}
        ${removedList}
      </details>
      ${subjects.length?`<details id="classes-${id}">
        <summary>Class times (${block.schedule.length})</summary>
        ${editable?`<form class="subject-form" data-action="add_class">
          <label>Subject<select name="code">${options}</select></label>
          <label>Day<select name="day">${["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"].map(day=>
            `<option value="${day.slice(0,3).toUpperCase()}">${day}</option>`).join("")}</select></label>
          <label>Starts (PHT)<input name="start" type="time" required></label>
          <label>Ends (PHT)<input name="end" type="time" required></label>
          <label>Room (optional)<input name="room" placeholder="e.g. 205 or Online" maxlength="80"></label>
          <label>Teacher (optional)<input name="professor" maxlength="80"></label>
          <button type="submit">Add class time</button><p class="meta" role="status"></p>
        </form>`:""}
        ${slots}
      </details>`:""}`;
    }
    const drafts=new Map(Array.from(list.querySelectorAll(".block-notice textarea"),
      t=>[t.closest("[data-block-id]").dataset.blockId,t.value]));
    list.innerHTML=blocks.map(b=>{
      const id=escape(b.id), code=escape(b.code.slice(0,5)+"-"+b.code.slice(5));
      const original=b.id==="sd2b-original";
      const state=b.paused ? "Paused" : original ? "SD-2B uploader" : b.awaiting_operator ? "Paired · Waiting for admin activation" : b.paired ? "Paired" : b.waiting_until ? "Awaiting setup" : b.updated_at ? "Disconnected" : "Manual setup";
      const checked=b.last_check ? "Last check "+new Date(b.last_check).toLocaleString() : original ? "Syncs when a post changes" : b.paired ? "Waiting for first sync" : "iLearnU optional";
      return `<article class="block-controls" data-block-id="${id}">
        <h4>${escape(b.name)}</h4>
        <p class="meta">${state} · ${b.count} ${b.count===1?"post":"posts"}<br>${escape(checked)}</p>
        <div class="block-actions"><div><small>Block invite for classmates</small><strong class="join-code">${code}</strong></div>
          ${action("copy","Copy code")}</div>
        ${subjectEditor(b)}
        <details id="members-${id}"><summary>Members (${b.members.length})</summary>
          ${b.members.map(m=>member(m,b.paused)).join("") || '<p class="meta">No one has joined yet.</p>'}
        </details>
        ${!b.paused ? `<details id="notice-${id}"><summary>Send a block announcement</summary>
          <form class="block-notice">
            <label>Message for ${escape(b.name)}<textarea maxlength="1000" rows="3" required></textarea></label>
            <button type="submit">Send to this block</button>
            <p class="meta" role="status"></p>
          </form>
        </details>` : ""}
        ${isAdmin || !b.paused ? `<details id="manage-${id}"><summary>Manage block</summary>
          <div class="block-actions">
            ${isAdmin?action(b.paused?"resume":"pause",b.paused?"Resume feed":"Pause feed"):""}
            ${action("rotate","Change join code")}
            ${!original && !b.paused?action("rekey",b.paired?"Replace scraper":"New setup code"):""}
            ${!original && (b.paired||b.waiting_until)?action("disconnect","Disconnect scraper"):""}
            ${isAdmin && !original?action("delete","Delete block",true):""}
          </div>
        </details>` : ""}
      </article>`;
    }).join("") || '<p class="meta">Create a block to get its join code and add subjects.</p>';
    for (const t of list.querySelectorAll(".block-notice textarea"))
      t.value=drafts.get(t.closest("[data-block-id]").dataset.blockId)||"";
    for (const details of list.querySelectorAll("details")) details.open=opened.has(details.id);
    if (openSubjects) {
      openSubjects=false;
      const editor=el("subjects-"+cache.ilearn_block?.id);
      if (editor) {
        editor.open=true;
        editor.scrollIntoView({block:"center"});
        editor.querySelector("input")?.focus({preventScroll:true});
      }
    }
    if (!blocks.some(b=>b.id===setup.dataset.block && b.waiting_until)) clearSetup();
  }
  function lockSubjectChanges(locked) {
    for (const button of list.querySelectorAll('[data-block-do="archive_subject"],[data-block-do="restore_subject"]'))
      button.disabled=locked;
  }
  async function update(action, extra={},form=null) {
    if (busy || !canManage() || getCachedUser()?.id!==ownerId) return;
    busy=true;
    lockSubjectChanges(true);
    if (el("block-create")) el("block-create").querySelector("button").disabled=true;
    const status=form?.querySelector('[role="status"]') || feedback;
    status.textContent="Loading…";
    try {
      const {res,data}=await fetchJson("/api/admin/ilearn/blocks",action ? {
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({action,owner_id:ownerId,...extra})
      } : {});
      if (!panel.isConnected || !canManage() || getCachedUser()?.id!==ownerId) return;
      if (res.status===403) checkNameGate();
      if (!res.ok || !Array.isArray(data?.blocks)) {
        status.textContent=data?.error || "Unable to load blocks.";
        return;
      }
      render(data.blocks);
      lockSubjectChanges(true);
      if (action==="archive_subject" || action==="restore_subject") {
        const removed=action==="archive_subject";
        toast(extra.code+(removed?" removed.":" restored."));
        const details=el((removed?"removed-":"subjects-")+data.block_id);
        if (details) {
          details.open=true;
          const target=Array.from(details.querySelectorAll(".subject-entry")).find(r=>r.dataset.code===extra.code);
          // Keep the whole row clear of the fixed mobile navigation.
          if (target) {
            target.tabIndex=-1;
            target.focus({preventScroll:true});
            target.scrollIntoView({block:"center",behavior:"instant"});
          }
        }
      }
      if (action==="create") {
        el("block-create").reset();
        if (!data.setup) {
          const editor=el("subjects-"+data.block_id);
          editor.open=true;
          editor.scrollIntoView({block:"nearest"});
        }
      }
      if (data.setup) {
        const name=data.blocks.find(b=>b.id===data.block_id).name;
        const code=data.setup.match(/.{4}/g).join("-");
        el("block-setup-title").textContent=name+" · Private setup";
        instructions.value=[
          "2BYTE · "+name+" · Keep this private",
          "1. On Windows with Python 3.11+, download "+location.origin+"/downloads/2BYTE-scraper.zip",
          "2. Extract the ZIP and open Start.cmd.",
          "3. Enter "+code+" to pair this PC.",
          ...(isAdmin ? ["4. Use the private operator code shown on the PC in 2BYTE registration or Profile → My block within 24 hours to become block admin."] : []),
          "Sign in to iLearnU on this PC and choose the classes to share. Give classmates only the 10-character block invite."
        ].join("\n");
        setup.dataset.block=data.block_id;
        setup.hidden=false;
        setup.scrollIntoView({block:"nearest"});
      }
      feedback.textContent=action==="remove"?"Member removed and join code changed.":action?"Saved.":"";
      if (action && isAdmin) fetchAdminStats().then(renderAdminUI);
      if (action && data.block_id===cache.ilearn_block?.id) {
        await syncNow();
        document.getElementById("reminder-settings")?.dispatchEvent(new Event("refresh-classes"));
      }
      if (form) toast(action==="save_subject"?"Subject saved.":"Class time saved.");
    } catch {
      status.textContent="Could not confirm the result. Refresh before trying again.";
    } finally {
      busy=false;
      lockSubjectChanges(false);
      if (el("block-create")) el("block-create").querySelector("button").disabled=false;
    }
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied.");
    } catch {
      if (!setup.hidden && text===instructions.value) instructions.select();
      toast("Select the text and copy it manually.",true);
    }
  }
  const prompts={
    pause:"Hide updates and stop imports and new joins until you resume?",
    remove:"Remove this member and change the join code? Removing an admin also disconnects the scraper.",
    promote:"Grant access to manage this block’s scraper, roster, join code and announcements?",
    demote:"Revoke block admin access and disconnect the scraper? Issue a new setup code to reconnect.",
    rotate:"Change the join code? Current members will keep access.",
    rekey:"Disconnect the old scraper and issue a new one-time setup code?",
    disconnect:"Revoke this scraper and any unused setup code? Existing posts will stay visible.",
    delete:"Delete the block and its feed for everyone? This cannot be undone."
  };
  if (el("block-create")) el("block-create").onsubmit=e=>{
    e.preventDefault();
    update("create",{name:el("block-name").value.trim(),setup_scraper:el("block-scraper").checked});
  };
  el("copy-setup").onclick=()=>copy(instructions.value);
  el("dismiss-setup").onclick=clearSetup;
  el("blocks-refresh").onclick=()=>update();
  list.onsubmit=async e=>{
    e.preventDefault();
    const form=e.target, row=form.closest("[data-block-id]");
    if (form.dataset.action) {
      const data=Object.fromEntries(new FormData(form));
      return update(form.dataset.action,{block_id:row.dataset.blockId,...data,edit:form.dataset.edit==="true"},form);
    }
    const text=form.querySelector("textarea"), status=form.querySelector("p"), button=form.querySelector("button");
    const body=text.value.trim();
    if (busy || !body || !confirm("Send this announcement to "+row.querySelector("h4").textContent+" only?")) return;
    busy=true;
    button.disabled=true;
    status.textContent="Sending…";
    try {
      const {res,data}=await fetchJson("/api/admin/ilearn/message",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({block_id:row.dataset.blockId,owner_id:ownerId,body})
      });
      if (!res.ok) { status.textContent=data?.error || "Could not send."; return; }
      if (text.value.trim()===body) form.reset();
      status.textContent="Sent to this block’s inbox.";
      fetchUserMessages();
    } catch {
      status.textContent="Could not confirm delivery. Check before sending again.";
    } finally { busy=false; button.disabled=false; }
  };
  list.onreset=e=>{
    const form=e.target;
    if (!form.dataset.edit) return;
    form.elements.code.readOnly=false;
    form.querySelector('[type="submit"]').textContent="Add subject";
    form.querySelector('[type="reset"]').hidden=true;
    delete form.dataset.edit;
  };
  list.onclick=e=>{
    const button=e.target.closest("[data-block-do]");
    if (!button || busy) return;
    const row=button.closest("[data-block-id]");
    const action=button.dataset.blockDo;
    const entry=button.closest(".subject-entry");
    if (action==="edit_subject") {
      const form=row.querySelector(".subject-editor form");
      form.elements.code.value=entry.dataset.code;
      form.elements.code.readOnly=true;
      form.elements.name.value=entry.dataset.name;
      form.dataset.edit="true";
      form.querySelector('[type="submit"]').textContent="Save changes";
      form.querySelector('[type="reset"]').hidden=false;
      form.elements.name.focus();
      return;
    }
    if (action==="archive_subject" || action==="restore_subject") {
      const code=entry.dataset.code;
      if (!isAdmin) return;
      if (action==="archive_subject" && !confirm("Remove "+code+" from "+row.querySelector("h4").textContent+
        "? Class times, updates, notes and quizzes will be hidden for everyone in this block. You can restore them in Removed subjects.")) return;
      return update(action,{block_id:row.dataset.blockId,code});
    }
    if (action==="remove_subject") {
      if (confirm("Remove the manual entry for "+entry.dataset.code+" from "+row.querySelector("h4").textContent+
        "? Imported subjects stay visible. Otherwise its class times are removed and study materials are hidden."))
        update(action,{block_id:row.dataset.blockId,code:entry.dataset.code});
      return;
    }
    if (action==="remove_class") {
      if (confirm("Remove this class time from "+row.querySelector("h4").textContent+"?"))
        update(action,{block_id:row.dataset.blockId,id:Number(entry.dataset.slot)});
      return;
    }
    if (action==="copy") return copy(row.querySelector(".join-code").textContent);
    const member=button.closest("[data-user]")?.querySelector("span")?.firstChild.textContent;
    const label=[row.querySelector("h4").textContent,member].filter(Boolean).join(" · ");
    if (prompts[action] && !confirm(label+"\n"+prompts[action])) return;
    update(action,{block_id:row.dataset.blockId,user_id:button.closest("[data-user]")?.dataset.user});
  };
  panel.addEventListener("edit-subjects",()=>{openSubjects=true;update();});
  panel.addEventListener("refresh-blocks",()=>update());
  window.addEventListener("pagehide",clearSetup,{once:true});
  update();
}

function bindManagement() {
  bindBlocks();
  if (!isAdmin) return;
  bindReminderSettings();
  document.getElementById("admin-message-form").addEventListener("submit", handleAdminSendMessage);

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
}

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

});
