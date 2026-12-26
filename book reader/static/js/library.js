(() => {
  "use strict";

  const initialEl = document.getElementById("initialLibraryData");
  const initialData = initialEl ? JSON.parse(initialEl.textContent) : { documents: [], continue_reading: null };

  const state = {
    documents: Array.isArray(initialData.documents) ? initialData.documents : [],
    continueReading: initialData.continue_reading || null,
    category: "all",
    query: "",
    sort: "recent",
    openPopoverId: null,
    staged: null, // { file, title, pageCount, thumbBlob, thumbUrl }
    dragDepth: 0,
  };

  // DOM references
  const dropOverlay = document.getElementById("dropOverlay");
  const addPdfBtn = document.getElementById("addPdfBtn");
  const emptyUploadBtn = document.getElementById("emptyUploadBtn");
  const fileInput = document.getElementById("pdfFileInput");

  const uploadStaging = document.getElementById("uploadStaging");
  const uploadForm = document.getElementById("uploadForm");
  const uploadTitleInput = document.getElementById("uploadTitle");
  const stagingPreviewImg = document.getElementById("stagingPreviewImg");
  const stagingCoverPlaceholder = document.getElementById("stagingCoverPlaceholder");
  const stagingFileInfo = document.getElementById("stagingFileInfo");
  const stagingStatus = document.getElementById("stagingStatus");
  const cancelUploadBtn = document.getElementById("cancelUploadBtn");
  const confirmUploadBtn = document.getElementById("confirmUploadBtn");

  const libraryNotice = document.getElementById("libraryNotice");
  const continueStrip = document.getElementById("continueStrip");
  const shelfControls = document.getElementById("shelfControls");
  const categoryTabs = document.getElementById("categoryTabs");
  const tabIndicator = document.getElementById("tabIndicator");
  const searchInput = document.getElementById("searchInput");
  const sortSelect = document.getElementById("sortSelect");

  const emptyState = document.getElementById("emptyState");
  const noMatches = document.getElementById("noMatches");
  const shelfGrid = document.getElementById("shelfGrid");

  let noticeTimer = null;

  function showNotice(msg, isError = false) {
    libraryNotice.textContent = msg;
    libraryNotice.style.borderLeftColor = isError ? "#9A4329" : "#6D685E";
    libraryNotice.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      libraryNotice.hidden = true;
    }, 4500);
  }

  function formatSize(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatRelTime(iso) {
    if (!iso) return "";
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return "";
    const diffSec = Math.floor((Date.now() - dt.getTime()) / 1000);
    if (diffSec < 45) return "just now";
    if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    const days = Math.floor(diffSec / 86400);
    if (days < 14) return `${days}d ago`;
    return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function tidyTitleFromFilename(name) {
    return (name || "Untitled PDF")
      .replace(/\.pdf$/i, "")
      .replace(/[_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200) || "Untitled PDF";
  }

  // Sliding tab underline
  function updateTabIndicator() {
    if (!categoryTabs || !tabIndicator) return;
    const active = categoryTabs.querySelector(".tab-btn.is-active");
    if (!active) return;
    tabIndicator.style.width = `${active.offsetWidth}px`;
    tabIndicator.style.transform = `translateX(${active.offsetLeft}px)`;
  }

  function getFilteredSortedDocs() {
    let list = state.documents.slice();
    if (state.category === "book" || state.category === "module") {
      list = list.filter((d) => d.category === state.category);
    }
    const q = state.query.trim().toLowerCase();
    if (q) {
      list = list.filter((d) => (d.title || "").toLowerCase().includes(q));
    }

    list.sort((a, b) => {
      if (state.sort === "title") {
        return (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" });
      }
      if (state.sort === "added") {
        return String(b.added_at || "").localeCompare(String(a.added_at || ""));
      }
      if (state.sort === "progress") {
        const pa = a.last_opened_at ? (Number(a.progress_pct) || 0) : -1;
        const pb = b.last_opened_at ? (Number(b.progress_pct) || 0) : -1;
        if (pb !== pa) return pb - pa;
        return String(b.last_opened_at || b.added_at || "").localeCompare(
          String(a.last_opened_at || a.added_at || "")
        );
      }
      // recent
      const aOpen = a.last_opened_at ? 0 : 1;
      const bOpen = b.last_opened_at ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      if (a.last_opened_at && b.last_opened_at) {
        return String(b.last_opened_at).localeCompare(String(a.last_opened_at));
      }
      return String(b.added_at || "").localeCompare(String(a.added_at || ""));
    });

    return list;
  }

  function renderContinueReading() {
    const doc = state.continueReading;
    if (!doc) {
      continueStrip.hidden = true;
      continueStrip.innerHTML = "";
      return;
    }
    const typeLabel = doc.category === "module" ? "Module" : "Book";
    const rel = doc.last_opened_at ? formatRelTime(doc.last_opened_at) : "";
    const pageText = doc.page_count
      ? `p. ${doc.current_page} / ${doc.page_count}`
      : `p. ${doc.current_page}`;
    const coverHtml = doc.thumbnail_url
      ? `<img src="${escapeHtml(doc.thumbnail_url)}" alt="" class="book-cover continue-cover">`
      : `<div class="cover-fallback continue-cover"><span>PDF</span></div>`;

    continueStrip.innerHTML = `
      <a href="/read/${doc.id}" class="continue-link">
        <div class="continue-cover-slot">${coverHtml}</div>
        <div class="continue-body">
          <div class="continue-eyebrow">
            <span>Continue reading</span>
            <span class="dot-sep" aria-hidden="true">&middot;</span>
            <span class="type-label">${typeLabel}</span>
            ${rel ? `<span class="dot-sep" aria-hidden="true">&middot;</span><span class="tabular">${escapeHtml(rel)}</span>` : ""}
          </div>
          <h2 class="continue-title">${escapeHtml(doc.title)}</h2>
          <div class="continue-progress-row">
            <div class="progress-track">
              <div class="progress-fill" style="width: ${Number(doc.progress_pct) || 0}%"></div>
            </div>
            <span class="progress-text tabular">${escapeHtml(pageText)}</span>
          </div>
        </div>
        <span class="continue-cta">
          <span>Resume</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M5 12h14M13 6l6 6-6 6"></path>
          </svg>
        </span>
      </a>
    `;
    continueStrip.hidden = false;
  }

  function buildMetaLine(doc) {
    const typeLabel = doc.category === "module" ? "Module" : "Book";
    let status = "Unread";
    if (doc.last_opened_at) {
      if (doc.progress_pct >= 99.5 && doc.page_count > 0) {
        status = "Finished";
      } else if (doc.page_count > 0) {
        status = `p. ${doc.current_page} / ${doc.page_count}`;
      } else {
        status = `p. ${doc.current_page}`;
      }
    } else if (doc.page_count > 0) {
      status = `${doc.page_count} p.`;
    }
    return `<span class="type-label">${typeLabel}</span><span class="dot-sep" aria-hidden="true">&middot;</span><span class="tabular">${escapeHtml(status)}</span>`;
  }

  function renderShelf() {
    const hasAny = state.documents.length > 0;
    shelfControls.hidden = !hasAny;
    emptyState.hidden = hasAny;

    if (!hasAny) {
      shelfGrid.hidden = true;
      noMatches.hidden = true;
      shelfGrid.innerHTML = "";
      return;
    }

    const filtered = getFilteredSortedDocs();
    if (filtered.length === 0) {
      shelfGrid.hidden = true;
      noMatches.hidden = false;
      shelfGrid.innerHTML = "";
      return;
    }

    noMatches.hidden = true;
    shelfGrid.hidden = false;

    const fragment = document.createDocumentFragment();
    filtered.forEach((doc, idx) => {
      const card = document.createElement("article");
      card.className = "shelf-item";
      card.style.setProperty("--i", String(Math.min(idx, 12)));
      card.dataset.docId = String(doc.id);

      const coverInner = doc.thumbnail_url
        ? `<img src="${escapeHtml(doc.thumbnail_url)}" alt="" class="book-cover" loading="lazy">`
        : `<div class="cover-fallback"><span>PDF</span></div>`;

      const pct = doc.last_opened_at ? Math.max(0, Math.min(100, Number(doc.progress_pct) || 0)) : 0;

      card.innerHTML = `
        <a href="/read/${doc.id}" class="cover-link" aria-label="Open ${escapeHtml(doc.title)}">
          <div class="cover-frame">${coverInner}</div>
        </a>
        <div class="item-footer">
          <div class="item-title-row">
            <a href="/read/${doc.id}" class="item-title">${escapeHtml(doc.title)}</a>
            <button type="button" class="item-menu-btn" aria-label="More actions for ${escapeHtml(doc.title)}" aria-haspopup="menu" aria-expanded="false" data-menu-btn="${doc.id}">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <circle cx="5" cy="12" r="1.6"></circle>
                <circle cx="12" cy="12" r="1.6"></circle>
                <circle cx="19" cy="12" r="1.6"></circle>
              </svg>
            </button>
          </div>
          <div class="item-meta">${buildMetaLine(doc)}</div>
          <div class="progress-track thin">
            <div class="progress-fill" style="width: ${pct}%"></div>
          </div>
        </div>
      `;
      fragment.appendChild(card);
    });

    shelfGrid.innerHTML = "";
    shelfGrid.appendChild(fragment);
    updateTabIndicator();
  }

  function closeOpenPopover() {
    const existing = document.querySelector(".item-popover");
    if (existing) existing.remove();
    if (state.openPopoverId !== null) {
      const btn = document.querySelector(`[data-menu-btn="${state.openPopoverId}"]`);
      if (btn) btn.setAttribute("aria-expanded", "false");
      state.openPopoverId = null;
    }
  }

  function openItemPopover(docId, cardEl, triggerBtn) {
    const wasSame = state.openPopoverId === docId;
    closeOpenPopover();
    if (wasSame) return;

    const doc = state.documents.find((d) => d.id === docId);
    if (!doc) return;

    state.openPopoverId = docId;
    triggerBtn.setAttribute("aria-expanded", "true");

    const pop = document.createElement("div");
    pop.className = "item-popover";
    pop.setAttribute("role", "menu");

    const renderDefaultMenu = () => {
      const switchLabel = doc.category === "book" ? "Switch to Module" : "Switch to Book";
      pop.innerHTML = `
        <button type="button" class="popover-action" data-act="rename" role="menuitem">Rename</button>
        <button type="button" class="popover-action" data-act="switch" role="menuitem">${switchLabel}</button>
        <button type="button" class="popover-action" data-act="reset" role="menuitem">Reset progress</button>
        <div class="popover-sep" role="separator"></div>
        <button type="button" class="popover-action is-danger" data-act="delete" role="menuitem">Delete</button>
      `;

      pop.querySelector('[data-act="rename"]').addEventListener("click", () => {
        pop.innerHTML = `
          <form class="popover-inline-form" data-rename-form>
            <label class="popover-inline-label">Rename title</label>
            <input type="text" class="popover-inline-input" value="${escapeHtml(doc.title)}" maxlength="200" required>
            <div class="popover-inline-actions">
              <button type="button" class="btn-text-xs" data-cancel>Cancel</button>
              <button type="submit" class="btn-accent-xs">Save</button>
            </div>
          </form>
        `;
        const input = pop.querySelector("input");
        input.focus();
        input.select();
        pop.querySelector("[data-cancel]").addEventListener("click", renderDefaultMenu);
        pop.querySelector("[data-rename-form]").addEventListener("submit", async (e) => {
          e.preventDefault();
          const newTitle = input.value.trim();
          if (!newTitle) return;
          await patchDocument(doc.id, { title: newTitle });
          closeOpenPopover();
        });
      });

      pop.querySelector('[data-act="switch"]').addEventListener("click", async () => {
        const nextCat = doc.category === "book" ? "module" : "book";
        await patchDocument(doc.id, { category: nextCat });
        closeOpenPopover();
      });

      pop.querySelector('[data-act="reset"]').addEventListener("click", () => {
        pop.innerHTML = `
          <div class="popover-inline-form">
            <p class="popover-inline-label">Reset reading position back to page 1?</p>
            <div class="popover-inline-actions">
              <button type="button" class="btn-text-xs" data-cancel>Cancel</button>
              <button type="button" class="btn-accent-xs" data-confirm-reset>Reset</button>
            </div>
          </div>
        `;
        pop.querySelector("[data-cancel]").addEventListener("click", renderDefaultMenu);
        pop.querySelector("[data-confirm-reset]").addEventListener("click", async () => {
          await resetDocument(doc.id);
          closeOpenPopover();
        });
      });

      pop.querySelector('[data-act="delete"]').addEventListener("click", () => {
        pop.innerHTML = `
          <div class="popover-inline-form">
            <p class="popover-inline-label">Delete this PDF and its bookmarks permanently?</p>
            <div class="popover-inline-actions">
              <button type="button" class="btn-text-xs" data-cancel>Cancel</button>
              <button type="button" class="btn-accent-xs" data-confirm-delete>Delete</button>
            </div>
          </div>
        `;
        pop.querySelector("[data-cancel]").addEventListener("click", renderDefaultMenu);
        pop.querySelector("[data-confirm-delete]").addEventListener("click", async () => {
          await deleteDocument(doc.id);
          closeOpenPopover();
        });
      });
    };

    renderDefaultMenu();
    cardEl.appendChild(pop);
  }

  async function patchDocument(docId, body) {
    try {
      const res = await fetch(`/api/documents/${docId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not update item.");
      const idx = state.documents.findIndex((d) => d.id === docId);
      if (idx !== -1) state.documents[idx] = data.document;
      state.continueReading = data.continue_reading || null;
      renderContinueReading();
      renderShelf();
    } catch (err) {
      showNotice(err.message || "Update failed.", true);
    }
  }

  async function resetDocument(docId) {
    try {
      const res = await fetch(`/api/documents/${docId}/reset`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not reset progress.");
      const idx = state.documents.findIndex((d) => d.id === docId);
      if (idx !== -1) state.documents[idx] = data.document;
      state.continueReading = data.continue_reading || null;
      renderContinueReading();
      renderShelf();
    } catch (err) {
      showNotice(err.message || "Reset failed.", true);
    }
  }

  async function deleteDocument(docId) {
    try {
      const res = await fetch(`/api/documents/${docId}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not delete PDF.");
      state.documents = state.documents.filter((d) => d.id !== docId);
      state.continueReading = data.continue_reading || null;
      renderContinueReading();
      renderShelf();
    } catch (err) {
      showNotice(err.message || "Delete failed.", true);
    }
  }

  // Client-side PDF inspection & Page 1 cover thumbnail generation via PDF.js
  async function verifyPdfMagicBytes(file) {
    const slice = await file.slice(0, 5).arrayBuffer();
    const header = new TextDecoder("ascii").decode(slice);
    return header === "%PDF-";
  }

  async function renderFirstPageThumbnail(file) {
    if (!window.pdfjsLib) {
      return { pageCount: 0, thumbBlob: null };
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const loadingTask = window.pdfjsLib.getDocument({ data: bytes });
    const pdf = await loadingTask.promise;
    const pageCount = pdf.numPages || 0;
    let thumbBlob = null;

    try {
      const page = await pdf.getPage(1);
      const baseVp = page.getViewport({ scale: 1.0 });
      const targetWidth = 420;
      const scale = Math.min(2.2, targetWidth / Math.max(1, baseVp.width));
      const vp = page.getViewport({ scale });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport: vp }).promise;

      thumbBlob = await new Promise((resolve) => {
        canvas.toBlob((blob) => {
          if (blob && blob.size > 0) {
            resolve(blob);
          } else {
            canvas.toBlob((pngBlob) => resolve(pngBlob), "image/png");
          }
        }, "image/webp", 0.86);
      });

      canvas.width = 0;
      canvas.height = 0;
    } finally {
      try {
        await pdf.destroy();
      } catch (_err) {
        // ignore cleanup error
      }
    }
    return { pageCount, thumbBlob };
  }

  function clearStagedUpload() {
    if (state.staged && state.staged.thumbUrl) {
      URL.revokeObjectURL(state.staged.thumbUrl);
    }
    state.staged = null;
    uploadStaging.hidden = true;
    stagingPreviewImg.hidden = true;
    stagingPreviewImg.removeAttribute("src");
    stagingCoverPlaceholder.hidden = false;
    stagingCoverPlaceholder.innerHTML = "<span>Rendering cover…</span>";
    stagingStatus.hidden = true;
    stagingStatus.textContent = "";
    stagingFileInfo.textContent = "";
    confirmUploadBtn.disabled = false;
    confirmUploadBtn.textContent = "Add to shelf";
    fileInput.value = "";
  }

  async function stagePdfFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      showNotice("Only .pdf files can be added to the shelf.", true);
      return;
    }

    const validHeader = await verifyPdfMagicBytes(file);
    if (!validHeader) {
      showNotice("That file does not appear to be a valid PDF.", true);
      return;
    }

    clearStagedUpload();
    const suggestedTitle = tidyTitleFromFilename(file.name);
    state.staged = {
      file,
      title: suggestedTitle,
      pageCount: 0,
      thumbBlob: null,
      thumbUrl: null,
    };

    uploadTitleInput.value = suggestedTitle;
    const bookRadio = uploadForm.querySelector('input[name="category"][value="book"]');
    if (bookRadio) bookRadio.checked = true;
    stagingFileInfo.textContent = formatSize(file.size);
    uploadStaging.hidden = false;
    uploadTitleInput.focus();
    uploadTitleInput.select();

    // Render cover asynchronously while letting the user edit title/type immediately
    try {
      const result = await renderFirstPageThumbnail(file);
      // Bail if user cancelled or picked another file while rendering
      if (!state.staged || state.staged.file !== file) return;

      state.staged.pageCount = result.pageCount;
      state.staged.thumbBlob = result.thumbBlob;

      const metaParts = [];
      if (result.pageCount > 0) metaParts.push(`${result.pageCount} pages`);
      metaParts.push(formatSize(file.size));
      stagingFileInfo.textContent = metaParts.join(" · ");

      if (result.thumbBlob) {
        const url = URL.createObjectURL(result.thumbBlob);
        state.staged.thumbUrl = url;
        stagingPreviewImg.src = url;
        stagingPreviewImg.hidden = false;
        stagingCoverPlaceholder.hidden = true;
      } else {
        stagingCoverPlaceholder.innerHTML = "<span>PDF</span>";
      }
    } catch (_err) {
      if (!state.staged || state.staged.file !== file) return;
      stagingCoverPlaceholder.innerHTML = "<span>Cover unavailable</span>";
      stagingStatus.textContent = "Cover preview could not be rendered locally; you can still add this PDF.";
      stagingStatus.hidden = false;
    }
  }

  // Event bindings
  addPdfBtn.addEventListener("click", () => fileInput.click());
  emptyUploadBtn.addEventListener("click", () => fileInput.click());

  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) stagePdfFile(file);
  });

  cancelUploadBtn.addEventListener("click", clearStagedUpload);

  uploadForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.staged) return;
    const title = uploadTitleInput.value.trim();
    if (!title) {
      uploadTitleInput.focus();
      return;
    }

    const catEl = uploadForm.querySelector('input[name="category"]:checked');
    const category = catEl ? catEl.value : "book";

    const formData = new FormData();
    formData.append("file", state.staged.file, state.staged.file.name);
    formData.append("title", title);
    formData.append("category", category);
    formData.append("page_count", String(state.staged.pageCount || 0));
    if (state.staged.thumbBlob) {
      const ext = state.staged.thumbBlob.type === "image/webp" ? "webp" : "png";
      formData.append("thumbnail", state.staged.thumbBlob, `cover.${ext}`);
    }

    confirmUploadBtn.disabled = true;
    confirmUploadBtn.textContent = "Saving…";
    stagingStatus.hidden = true;

    try {
      const res = await fetch("/api/documents", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed.");

      state.documents.unshift(data.document);
      clearStagedUpload();
      renderShelf();
    } catch (err) {
      stagingStatus.textContent = err.message || "Could not save PDF.";
      stagingStatus.hidden = false;
      confirmUploadBtn.disabled = false;
      confirmUploadBtn.textContent = "Add to shelf";
    }
  });

  // Window-wide drag and drop
  const isFileDrag = (e) =>
    e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");

  window.addEventListener("dragenter", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    state.dragDepth += 1;
    dropOverlay.classList.add("is-active");
    dropOverlay.setAttribute("aria-hidden", "false");
  });

  window.addEventListener("dragover", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });

  window.addEventListener("dragleave", (e) => {
    if (!isFileDrag(e)) return;
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) {
      dropOverlay.classList.remove("is-active");
      dropOverlay.setAttribute("aria-hidden", "true");
    }
  });

  window.addEventListener("drop", (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    state.dragDepth = 0;
    dropOverlay.classList.remove("is-active");
    dropOverlay.setAttribute("aria-hidden", "true");
    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      stagePdfFile(files[0]);
    }
  });

  // Tabs, search, sort
  if (categoryTabs) {
    categoryTabs.addEventListener("click", (e) => {
      const btn = e.target.closest(".tab-btn");
      if (!btn) return;
      state.category = btn.dataset.category || "all";
      categoryTabs.querySelectorAll(".tab-btn").forEach((el) => {
        const active = el === btn;
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-selected", active ? "true" : "false");
      });
      closeOpenPopover();
      renderShelf();
    });
  }

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      state.query = searchInput.value;
      closeOpenPopover();
      renderShelf();
    });
  }

  if (sortSelect) {
    sortSelect.addEventListener("change", () => {
      state.sort = sortSelect.value;
      closeOpenPopover();
      renderShelf();
    });
  }

  // Delegated click for overflow buttons
  shelfGrid.addEventListener("click", (e) => {
    const menuBtn = e.target.closest("[data-menu-btn]");
    if (!menuBtn) return;
    e.preventDefault();
    e.stopPropagation();
    const docId = Number(menuBtn.dataset.menuBtn);
    const card = menuBtn.closest(".shelf-item");
    if (card) openItemPopover(docId, card, menuBtn);
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".item-popover") && !e.target.closest("[data-menu-btn]")) {
      closeOpenPopover();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeOpenPopover();
      if (!uploadStaging.hidden) clearStagedUpload();
    }
  });

  window.addEventListener("resize", () => {
    updateTabIndicator();
  });

  // Initial render
  renderContinueReading();
  renderShelf();
  requestAnimationFrame(updateTabIndicator);
})();
