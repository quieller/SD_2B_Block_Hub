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
                ${u.role === "student" ? `<button type="button" class="secondary admin-mini-btn" data-user-action="reset" data-user-id="${escapeHtml(u.id)}" data-user-name="@${escapeHtml(u.username)}">Reset Password</button>` : ""}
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
        sentList.innerHTML = `<div class="meta" style="margin:0;">Send a message above to start your history of class and private updates.</div>`;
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

function bindManagement() {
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
