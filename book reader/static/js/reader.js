(() => {
  "use strict";

  const initialEl = document.getElementById("initialReaderData");
  if (!initialEl) return;
  const initialData = JSON.parse(initialEl.textContent);
  const doc = initialData.doc;

  const readerRoot = document.getElementById("readerRoot");
  const scroller = document.getElementById("readerScroller");
  const pagesStage = document.getElementById("pagesStage");
  const readerLoading = document.getElementById("readerLoading");
  const readerError = document.getElementById("readerError");

  // Topbar controls
  const backToShelfLink = document.getElementById("backToShelfLink");
  const toggleLeftDrawerBtn = document.getElementById("toggleLeftDrawerBtn");
  const toggleSwitcherBtn = document.getElementById("toggleSwitcherBtn");
  const zoomOutBtn = document.getElementById("zoomOutBtn");
  const zoomInBtn = document.getElementById("zoomInBtn");
  const zoomResetBtn = document.getElementById("zoomResetBtn");
  const toggleFitBtn = document.getElementById("toggleFitBtn");
  const toggleViewModeBtn = document.getElementById("toggleViewModeBtn");
  const viewModeIcon = document.getElementById("viewModeIcon");
  const toggleSearchBtn = document.getElementById("toggleSearchBtn");
  const toggleInvertBtn = document.getElementById("toggleInvertBtn");
  const themeButtons = document.querySelectorAll("[data-set-theme]");

  // Bookmark ribbon & popover
  const bookmarkRibbonBtn = document.getElementById("bookmarkRibbonBtn");
  const bookmarkPopover = document.getElementById("bookmarkPopover");
  const bookmarkNoteInput = document.getElementById("bookmarkNoteInput");
  const saveBookmarkNoteBtn = document.getElementById("saveBookmarkNoteBtn");
  const removeBookmarkPopoverBtn = document.getElementById("removeBookmarkPopoverBtn");

  // Find bar
  const findBar = document.getElementById("findBar");
  const findInput = document.getElementById("findInput");
  const findCount = document.getElementById("findCount");
  const findPrevBtn = document.getElementById("findPrevBtn");
  const findNextBtn = document.getElementById("findNextBtn");
  const findCloseBtn = document.getElementById("findCloseBtn");

  // Bottom bar
  const prevPageBtn = document.getElementById("prevPageBtn");
  const nextPageBtn = document.getElementById("nextPageBtn");
  const pageJumpInput = document.getElementById("pageJumpInput");
  const pageTotalLabel = document.getElementById("pageTotalLabel");
  const readerStatusMsg = document.getElementById("readerStatusMsg");
  const readerPercent = document.getElementById("readerPercent");
  const readerProgressFill = document.getElementById("readerProgressFill");

  // Drawers
  const drawerBackdrop = document.getElementById("drawerBackdrop");
  const leftDrawer = document.getElementById("leftDrawer");
  const switcherDrawer = document.getElementById("switcherDrawer");
  const drawerTabs = document.querySelectorAll(".drawer-tab");
  const paneContents = document.getElementById("paneContents");
  const paneBookmarks = document.getElementById("paneBookmarks");
  const paneThumbnails = document.getElementById("paneThumbnails");
  const outlineList = document.getElementById("outlineList");
  const outlineEmpty = document.getElementById("outlineEmpty");
  const drawerAddBookmarkBtn = document.getElementById("drawerAddBookmarkBtn");
  const drawerAddBookmarkLabel = document.getElementById("drawerAddBookmarkLabel");
  const bookmarksList = document.getElementById("bookmarksList");
  const bookmarksEmpty = document.getElementById("bookmarksEmpty");
  const thumbsList = document.getElementById("thumbsList");

  const BOOK_COLUMN_MAX_PX = 820;
  const SCROLL_ANCHOR_PX = 76; // slight top offset past the chrome bar
  const DEBOUNCE_SAVE_MS = 300;
  const CHROME_IDLE_MS = 3400;
  const KEEP_RENDER_WINDOW = 3;

  const state = {
    pdfDoc: null,
    pageCount: Number(doc.page_count) || 0,
    currentPage: Math.max(1, Number(doc.current_page) || 1),
    scrollRatio: Math.max(0, Math.min(1, Number(doc.scroll_ratio) || 0)),
    zoom: Number(doc.zoom) || 1.0,
    fitMode: doc.fit_mode || (doc.category === "module" ? "width" : "auto"),
    viewMode: doc.view_mode || "continuous",
    theme: doc.theme || (doc.category === "module" ? "white" : "paper"),
    nightInvert: Boolean(doc.night_invert),
    bookmarks: Array.isArray(initialData.bookmarks) ? initialData.bookmarks : [],
    defaultUnscaled: { width: 612, height: 792 },
    pageSizes: new Map(), // pageNum -> { width, height } unscaled
    slotEls: new Map(), // pageNum -> HTMLElement
    renderTasks: new Map(), // pageNum -> { renderTask, textTask }
    renderedPages: new Set(),
    visiblePages: new Set(),
    intersectionObserver: null,
    thumbObserver: null,
    thumbsBuilt: false,
    outlineLoaded: false,
    isRestoring: true,
    saveTimer: null,
    lastSavedSignature: "",
    chromeHidden: false,
    chromeTimer: null,
    activeDrawer: null, // 'left' | 'switcher' | null
    activeLeftTab: "contents",
    pointerDownPos: null,
    textCache: new Map(), // pageNum -> string (lowercased)
    searchQuery: "",
    searchMatches: [], // [{ pageNum, count }]
    searchCursor: -1,
    searchToken: 0,
    resizeTimer: null,
    currentScale: 1.0,
  };

  // =========================================================================
  // Helpers
  // =========================================================================

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setStatus(msg, ttl = 2200) {
    readerStatusMsg.textContent = msg;
    if (ttl > 0) {
      setTimeout(() => {
        if (readerStatusMsg.textContent === msg) readerStatusMsg.textContent = "";
      }, ttl);
    }
  }

  function getProgressPayload() {
    return {
      page_count: state.pageCount,
      current_page: state.currentPage,
      scroll_ratio: Number(state.scrollRatio.toFixed(5)),
      zoom: Number(state.zoom.toFixed(3)),
      fit_mode: state.fitMode,
      view_mode: state.viewMode,
      theme: state.theme,
      night_invert: state.nightInvert,
    };
  }

  function scheduleSave() {
    if (state.isRestoring) return;
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      saveProgressAsync();
    }, DEBOUNCE_SAVE_MS);
  }

  async function saveProgressAsync() {
    if (state.isRestoring) return;
    const payload = getProgressPayload();
    const sig = JSON.stringify(payload);
    if (sig === state.lastSavedSignature) return;
    state.lastSavedSignature = sig;
    try {
      await fetch(`/api/documents/${doc.id}/progress`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: sig,
        keepalive: true,
      });
    } catch (_err) {
      // Allow retry on next scroll/page event
      state.lastSavedSignature = "";
    }
  }

  function flushProgressBeacon() {
    if (state.isRestoring) return;
    clearTimeout(state.saveTimer);
    const payload = getProgressPayload();
    const json = JSON.stringify(payload);
    if (navigator.sendBeacon) {
      const blob = new Blob([json], { type: "application/json" });
      navigator.sendBeacon(`/api/documents/${doc.id}/progress`, blob);
      state.lastSavedSignature = json;
    } else {
      fetch(`/api/documents/${doc.id}/progress`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: json,
        keepalive: true,
      }).catch(() => {});
    }
  }

  // =========================================================================
  // Theme, Fit, View Mode & Chrome UI
  // =========================================================================

  function applyThemeAndAttrs() {
    readerRoot.dataset.theme = state.theme;
    readerRoot.dataset.nightInvert = state.nightInvert ? "true" : "false";
    readerRoot.dataset.viewMode = state.viewMode;
    readerRoot.dataset.fitMode = state.fitMode;
    toggleInvertBtn.classList.toggle("is-active", state.nightInvert);

    if (state.viewMode === "single") {
      viewModeIcon.innerHTML = `<rect x="5" y="4" width="14" height="16" rx="1"></rect>`;
      toggleViewModeBtn.title = "Switch to Continuous Scroll";
    } else {
      viewModeIcon.innerHTML = `<rect x="6" y="3" width="12" height="8" rx="1"></rect><rect x="6" y="13" width="12" height="8" rx="1"></rect>`;
      toggleViewModeBtn.title = "Switch to Single Page";
    }

    toggleFitBtn.title =
      state.fitMode === "width"
        ? "Switch to centered reading column"
        : "Switch to fit width";
    toggleFitBtn.classList.toggle("is-active", state.fitMode === "width");
  }

  function updateProgressUI() {
    if (document.activeElement !== pageJumpInput) {
      pageJumpInput.value = String(state.currentPage);
    }
    pageTotalLabel.textContent = state.pageCount ? `/ ${state.pageCount}` : "/ —";
    prevPageBtn.disabled = state.currentPage <= 1;
    nextPageBtn.disabled = state.pageCount > 0 && state.currentPage >= state.pageCount;

    let pct = 0;
    if (state.pageCount > 0) {
      pct = ((state.currentPage - 1 + clamp(state.scrollRatio, 0, 1)) / state.pageCount) * 100;
      if (state.currentPage === state.pageCount && state.scrollRatio >= 0.85) pct = 100;
    }
    pct = clamp(pct, 0, 100);
    readerProgressFill.style.width = `${pct.toFixed(1)}%`;
    readerPercent.textContent = `${Math.round(pct)}%`;
    zoomResetBtn.textContent = `${Math.round(state.currentScale * 100)}%`;

    updateBookmarkUI();
    highlightCurrentThumbnail();
  }

  function showChrome() {
    state.chromeHidden = false;
    readerRoot.classList.remove("chrome-hidden");
    resetChromeIdleTimer();
  }

  function hideChrome() {
    if (
      state.activeDrawer ||
      !findBar.hidden ||
      !bookmarkPopover.hidden ||
      document.activeElement === pageJumpInput
    ) {
      return;
    }
    state.chromeHidden = true;
    readerRoot.classList.add("chrome-hidden");
    clearTimeout(state.chromeTimer);
  }

  function toggleChrome() {
    if (state.chromeHidden) showChrome();
    else hideChrome();
  }

  function resetChromeIdleTimer() {
    clearTimeout(state.chromeTimer);
    if (
      state.activeDrawer ||
      !findBar.hidden ||
      !bookmarkPopover.hidden ||
      document.activeElement === pageJumpInput
    ) {
      return;
    }
    state.chromeTimer = setTimeout(() => {
      hideChrome();
    }, CHROME_IDLE_MS);
  }

  // =========================================================================
  // Scale & Layout Math
  // =========================================================================

  function computeScaleForPage(unscaled) {
    const scrollerStyle = window.getComputedStyle(scroller);
    const padX =
      (parseFloat(scrollerStyle.paddingLeft) || 20) +
      (parseFloat(scrollerStyle.paddingRight) || 20);
    const padY =
      (parseFloat(scrollerStyle.paddingTop) || 64) +
      (parseFloat(scrollerStyle.paddingBottom) || 64);

    const availW = Math.max(240, scroller.clientWidth - padX - 8);
    const availH = Math.max(240, scroller.clientHeight - padY - 8);

    if (state.viewMode === "single" && state.fitMode === "page") {
      return clamp(Math.min(availW / unscaled.width, availH / unscaled.height), 0.35, 3.5);
    }
    if (state.fitMode === "width") {
      return clamp(availW / unscaled.width, 0.35, 3.5);
    }
    if (state.fitMode === "custom") {
      return clamp(state.zoom, 0.35, 3.5);
    }
    // 'auto' — Book comfortable centered reading column; Module uses wider fit
    const targetW =
      doc.category === "book" ? Math.min(availW, BOOK_COLUMN_MAX_PX) : availW;
    return clamp(targetW / unscaled.width, 0.35, 3.5);
  }

  function getPageUnscaledSize(pageNum) {
    return state.pageSizes.get(pageNum) || state.defaultUnscaled;
  }

  function applySlotSize(pageNum) {
    const slot = state.slotEls.get(pageNum);
    if (!slot) return { width: 0, height: 0, scale: 1 };
    const unscaled = getPageUnscaledSize(pageNum);
    const scale = computeScaleForPage(unscaled);
    const width = Math.round(unscaled.width * scale);
    const height = Math.round(unscaled.height * scale);
    slot.style.width = `${width}px`;
    slot.style.height = `${height}px`;
    slot.style.setProperty("--scale-factor", String(scale));
    return { width, height, scale };
  }

  function refreshAllSlotSizes({ preserveAnchor = true } = {}) {
    const anchorPage = state.currentPage;
    const anchorRatio = state.scrollRatio;

    state.currentScale = computeScaleForPage(getPageUnscaledSize(anchorPage));
    for (let p = 1; p <= state.pageCount; p += 1) {
      applySlotSize(p);
    }

    if (state.viewMode === "continuous" && preserveAnchor) {
      scrollToPageRatio(anchorPage, anchorRatio);
    }
    updateProgressUI();
  }

  // =========================================================================
  // Scroll Ratio Measurement & Restoration
  // =========================================================================

  function scrollToPageRatio(pageNum, ratio = 0) {
    const target = clamp(pageNum, 1, Math.max(1, state.pageCount));
    const slot = state.slotEls.get(target);
    if (!slot) return;
    if (state.viewMode === "single") {
      scroller.scrollTop = 0;
      return;
    }
    const clampedRatio = clamp(ratio, 0, 1);
    const offsetWithin = clampedRatio * slot.offsetHeight;
    // Place the exact fractional line just below the top bar anchor
    const targetScrollTop = slot.offsetTop + offsetWithin - (target === 1 && clampedRatio === 0 ? slot.offsetTop : SCROLL_ANCHOR_PX);
    scroller.scrollTop = Math.max(0, targetScrollTop);
  }

  function measureCurrentPosition() {
    if (state.viewMode === "single" || state.pageCount === 0) {
      state.scrollRatio = 0;
      return;
    }
    const anchorY = scroller.scrollTop + SCROLL_ANCHOR_PX;

    let chosenPage = state.currentPage;
    let bestDist = Infinity;

    for (let p = 1; p <= state.pageCount; p += 1) {
      const slot = state.slotEls.get(p);
      if (!slot) continue;
      const top = slot.offsetTop;
      const bottom = top + slot.offsetHeight;
      if (anchorY >= top && anchorY <= bottom) {
        chosenPage = p;
        bestDist = 0;
        break;
      }
      const dist = anchorY < top ? top - anchorY : anchorY - bottom;
      if (dist < bestDist) {
        bestDist = dist;
        chosenPage = p;
      }
    }

    const activeSlot = state.slotEls.get(chosenPage);
    if (activeSlot && activeSlot.offsetHeight > 0) {
      const ratio = (anchorY - activeSlot.offsetTop) / activeSlot.offsetHeight;
      state.currentPage = chosenPage;
      state.scrollRatio = clamp(ratio, 0, 1);
    }
  }

  // =========================================================================
  // Lazy Page Rendering & Offscreen Canvas Cleanup
  // =========================================================================

  function unmountPage(pageNum) {
    const running = state.renderTasks.get(pageNum);
    if (running) {
      try { running.renderTask?.cancel(); } catch (_err) {}
      try { running.textTask?.cancel(); } catch (_err) {}
      state.renderTasks.delete(pageNum);
    }

    const slot = state.slotEls.get(pageNum);
    if (!slot) return;
    const canvas = slot.querySelector("canvas");
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    }
    const textLayer = slot.querySelector(".textLayer");
    if (textLayer) textLayer.remove();
    slot.classList.remove("is-rendered");
    state.renderedPages.delete(pageNum);
  }

  function pruneOffscreenPages() {
    if (state.viewMode === "single") {
      for (const p of Array.from(state.renderedPages)) {
        if (p !== state.currentPage) unmountPage(p);
      }
      return;
    }

    for (const p of Array.from(state.renderedPages)) {
      if (state.visiblePages.has(p)) continue;
      if (Math.abs(p - state.currentPage) <= KEEP_RENDER_WINDOW) continue;
      unmountPage(p);
    }
  }

  async function renderPage(pageNum, { force = false } = {}) {
    if (!state.pdfDoc || pageNum < 1 || pageNum > state.pageCount) return;
    const slot = state.slotEls.get(pageNum);
    if (!slot) return;
    if (state.renderedPages.has(pageNum) && !force) return;

    // Cancel any stale task for this page
    const prev = state.renderTasks.get(pageNum);
    if (prev) {
      try { prev.renderTask?.cancel(); } catch (_err) {}
      try { prev.textTask?.cancel(); } catch (_err) {}
      state.renderTasks.delete(pageNum);
    }

    let page;
    try {
      page = await state.pdfDoc.getPage(pageNum);
    } catch (_err) {
      return;
    }

    // Update true unscaled page dimensions & compensate scrollTop if a page above shifted height
    const baseVp = page.getViewport({ scale: 1.0 });
    const oldSize = state.pageSizes.get(pageNum) || state.defaultUnscaled;
    const sizeChanged =
      Math.abs(baseVp.width - oldSize.width) > 0.5 ||
      Math.abs(baseVp.height - oldSize.height) > 0.5;

    if (sizeChanged) {
      const oldHeight = slot.offsetHeight;
      const oldTop = slot.offsetTop;
      state.pageSizes.set(pageNum, { width: baseVp.width, height: baseVp.height });
      const { height: newHeight } = applySlotSize(pageNum);
      if (
        state.viewMode === "continuous" &&
        !state.isRestoring &&
        oldTop + oldHeight < scroller.scrollTop + SCROLL_ANCHOR_PX
      ) {
        scroller.scrollTop += newHeight - oldHeight;
      }
    }

    const scale = computeScaleForPage({ width: baseVp.width, height: baseVp.height });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssVp = page.getViewport({ scale });
    const renderVp = page.getViewport({ scale: scale * dpr });

    slot.style.width = `${Math.round(cssVp.width)}px`;
    slot.style.height = `${Math.round(cssVp.height)}px`;
    slot.style.setProperty("--scale-factor", String(cssVp.scale));

    // Reuse or create canvas
    let canvas = slot.querySelector(".pdf-canvas");
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.className = "pdf-canvas";
      slot.appendChild(canvas);
    }
    canvas.width = Math.max(1, Math.round(renderVp.width));
    canvas.height = Math.max(1, Math.round(renderVp.height));

    const ctx = canvas.getContext("2d", { alpha: false });
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderTask = page.render({
      canvasContext: ctx,
      viewport: renderVp,
    });

    const taskHolder = { renderTask, textTask: null };
    state.renderTasks.set(pageNum, taskHolder);

    try {
      await renderTask.promise;
    } catch (err) {
      if (err && err.name === "RenderingCancelledException") return;
      return;
    }

    slot.classList.add("is-rendered");
    state.renderedPages.add(pageNum);

    // Build selectable text layer
    let textLayerDiv = slot.querySelector(".textLayer");
    if (textLayerDiv) textLayerDiv.remove();
    textLayerDiv = document.createElement("div");
    textLayerDiv.className = "textLayer";
    textLayerDiv.style.setProperty("--scale-factor", String(cssVp.scale));
    slot.appendChild(textLayerDiv);

    try {
      const textContent = await page.getTextContent();
      // Cache normalized text for fast repeat search
      if (!state.textCache.has(pageNum)) {
        state.textCache.set(
          pageNum,
          textContent.items.map((it) => it.str || "").join(" ").toLowerCase()
        );
      }
      const textTask = window.pdfjsLib.renderTextLayer({
        textContentSource: textContent,
        container: textLayerDiv,
        viewport: cssVp,
        textDivs: [],
      });
      taskHolder.textTask = textTask;
      await textTask.promise;
      if (state.searchQuery) {
        applySearchHighlightsToSlot(pageNum, slot);
      }
    } catch (_err) {
      // ignore cancelled text layers
    } finally {
      if (state.renderTasks.get(pageNum) === taskHolder) {
        state.renderTasks.delete(pageNum);
      }
    }
  }

  function rerenderVisiblePages() {
    if (state.viewMode === "single") {
      renderPage(state.currentPage, { force: true });
      return;
    }
    const pages = new Set(state.visiblePages);
    pages.add(state.currentPage);
    if (state.currentPage > 1) pages.add(state.currentPage - 1);
    if (state.currentPage < state.pageCount) pages.add(state.currentPage + 1);
    pages.forEach((p) => renderPage(p, { force: true }));
  }

  function buildStageSlots() {
    if (state.intersectionObserver) {
      state.intersectionObserver.disconnect();
      state.intersectionObserver = null;
    }
    pagesStage.innerHTML = "";
    state.slotEls.clear();
    state.renderedPages.clear();
    state.visiblePages.clear();

    const frag = document.createDocumentFragment();
    for (let p = 1; p <= state.pageCount; p += 1) {
      const slot = document.createElement("div");
      slot.className = "page-slot";
      slot.dataset.pageNumber = String(p);
      const label = document.createElement("div");
      label.className = "page-placeholder-label tabular";
      label.textContent = String(p);
      slot.appendChild(label);

      if (state.viewMode === "single" && p !== state.currentPage) {
        slot.hidden = true;
      }

      state.slotEls.set(p, slot);
      applySlotSize(p);
      frag.appendChild(slot);
    }
    pagesStage.appendChild(frag);
    state.currentScale = computeScaleForPage(getPageUnscaledSize(state.currentPage));

    if (state.viewMode === "continuous") {
      state.intersectionObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            const p = Number(entry.target.dataset.pageNumber);
            if (entry.isIntersecting) {
              state.visiblePages.add(p);
              renderPage(p);
            } else {
              state.visiblePages.delete(p);
            }
          });
          pruneOffscreenPages();
        },
        {
          root: scroller,
          rootMargin: "700px 0px",
          threshold: 0,
        }
      );
      state.slotEls.forEach((slot) => state.intersectionObserver.observe(slot));
    }
  }

  function goToPage(pageNum, { ratio = 0, instant = false } = {}) {
    const target = clamp(Math.round(pageNum), 1, Math.max(1, state.pageCount));
    if (state.viewMode === "single") {
      const prevSlot = state.slotEls.get(state.currentPage);
      if (prevSlot) prevSlot.hidden = true;
      state.currentPage = target;
      state.scrollRatio = 0;
      const nextSlot = state.slotEls.get(target);
      if (nextSlot) nextSlot.hidden = false;
      scroller.scrollTop = 0;
      renderPage(target);
      pruneOffscreenPages();
    } else {
      state.currentPage = target;
      state.scrollRatio = clamp(ratio, 0, 1);
      const prevBehavior = scroller.style.scrollBehavior;
      if (instant) scroller.style.scrollBehavior = "auto";
      scrollToPageRatio(target, state.scrollRatio);
      if (instant) scroller.style.scrollBehavior = prevBehavior;
      renderPage(target);
      if (target > 1) renderPage(target - 1);
      if (target < state.pageCount) renderPage(target + 1);
    }
    updateProgressUI();
    scheduleSave();
  }

  function setViewMode(nextMode) {
    if (nextMode === state.viewMode) return;
    const savedPage = state.currentPage;
    const savedRatio = state.scrollRatio;
    state.viewMode = nextMode;
    applyThemeAndAttrs();
    buildStageSlots();
    if (state.viewMode === "continuous") {
      scrollToPageRatio(savedPage, savedRatio);
      renderPage(savedPage);
    } else {
      state.scrollRatio = 0;
      scroller.scrollTop = 0;
      renderPage(savedPage);
    }
    updateProgressUI();
    scheduleSave();
  }

  function setZoomCustom(nextScale) {
    const clamped = clamp(nextScale, 0.35, 3.5);
    state.fitMode = "custom";
    state.zoom = clamped;
    applyThemeAndAttrs();
    refreshAllSlotSizes({ preserveAnchor: true });
    rerenderVisiblePages();
    scheduleSave();
  }

  function toggleFitMode() {
    if (state.viewMode === "single" && state.fitMode === "width") {
      state.fitMode = "page";
    } else if (state.fitMode === "width") {
      state.fitMode = "auto";
    } else {
      state.fitMode = "width";
    }
    state.zoom = 1.0;
    applyThemeAndAttrs();
    refreshAllSlotSizes({ preserveAnchor: true });
    rerenderVisiblePages();
    scheduleSave();
  }

  // =========================================================================
  // Bookmarks
  // =========================================================================

  function findBookmarkForPage(pageNum) {
    return state.bookmarks.find((b) => Number(b.page_number) === Number(pageNum)) || null;
  }

  function updateBookmarkUI() {
    const active = findBookmarkForPage(state.currentPage);
    bookmarkRibbonBtn.classList.toggle("is-bookmarked", Boolean(active));
    bookmarkRibbonBtn.setAttribute("aria-pressed", active ? "true" : "false");
    drawerAddBookmarkLabel.textContent = active
      ? `Edit bookmark (p. ${state.currentPage})`
      : `Bookmark page ${state.currentPage}`;
  }

  function renderBookmarksList() {
    bookmarksList.innerHTML = "";
    if (state.bookmarks.length === 0) {
      bookmarksEmpty.hidden = false;
      return;
    }
    bookmarksEmpty.hidden = true;
    const sorted = state.bookmarks.slice().sort((a, b) => a.page_number - b.page_number);

    sorted.forEach((bm) => {
      const li = document.createElement("li");
      li.className = "bookmark-item";
      li.innerHTML = `
        <div class="bookmark-item-head">
          <button type="button" class="bookmark-jump-btn tabular" data-jump-page="${bm.page_number}">Page ${bm.page_number}</button>
          <button type="button" class="bookmark-del-btn" aria-label="Remove bookmark on page ${bm.page_number}" data-del-bm="${bm.id}">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"></path></svg>
          </button>
        </div>
        <input type="text" class="bookmark-note-inline" placeholder="Add a note…" value="${escapeHtml(bm.note || "")}" data-note-bm="${bm.id}" maxlength="240">
      `;
      bookmarksList.appendChild(li);
    });
  }

  async function toggleBookmarkCurrentPage({ openNote = true } = {}) {
    const existing = findBookmarkForPage(state.currentPage);
    if (existing) {
      if (openNote && bookmarkPopover.hidden) {
        bookmarkNoteInput.value = existing.note || "";
        bookmarkPopover.hidden = false;
        bookmarkNoteInput.focus();
        showChrome();
        return;
      }
      await deleteBookmarkById(existing.id);
      bookmarkPopover.hidden = true;
      return;
    }

    try {
      const res = await fetch(`/api/documents/${doc.id}/bookmarks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ page_number: state.currentPage, note: "" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not bookmark page.");
      state.bookmarks = data.bookmarks || [];
      updateBookmarkUI();
      renderBookmarksList();
      if (openNote) {
        bookmarkNoteInput.value = "";
        bookmarkPopover.hidden = false;
        bookmarkNoteInput.focus();
        showChrome();
      } else {
        setStatus(`Bookmarked p. ${state.currentPage}`);
      }
    } catch (err) {
      setStatus(err.message || "Bookmark failed.");
    }
  }

  async function savePopoverBookmarkNote() {
    const existing = findBookmarkForPage(state.currentPage);
    if (!existing) return;
    const note = bookmarkNoteInput.value.trim();
    try {
      const res = await fetch(`/api/documents/${doc.id}/bookmarks/${existing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      });
      const data = await res.json();
      if (res.ok && data.bookmark) {
        const idx = state.bookmarks.findIndex((b) => b.id === existing.id);
        if (idx !== -1) state.bookmarks[idx] = data.bookmark;
        renderBookmarksList();
      }
    } finally {
      bookmarkPopover.hidden = true;
      resetChromeIdleTimer();
    }
  }

  async function deleteBookmarkById(bmId) {
    try {
      const res = await fetch(`/api/documents/${doc.id}/bookmarks/${bmId}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (res.ok) {
        state.bookmarks = data.bookmarks || state.bookmarks.filter((b) => b.id !== bmId);
        updateBookmarkUI();
        renderBookmarksList();
      }
    } catch (_err) {
      setStatus("Could not remove bookmark.");
    }
  }

  // =========================================================================
  // Drawers: Contents (Outline), Bookmarks, Thumbnails, Quick Switcher
  // =========================================================================

  function openDrawer(which) {
    if (state.activeDrawer === which) {
      closeDrawers();
      return;
    }
    state.activeDrawer = which;
    showChrome();
    clearTimeout(state.chromeTimer);

    drawerBackdrop.hidden = false;
    requestAnimationFrame(() => drawerBackdrop.classList.add("is-open"));

    leftDrawer.classList.toggle("is-open", which === "left");
    leftDrawer.setAttribute("aria-hidden", which === "left" ? "false" : "true");
    toggleLeftDrawerBtn.setAttribute("aria-expanded", which === "left" ? "true" : "false");

    switcherDrawer.classList.toggle("is-open", which === "switcher");
    switcherDrawer.setAttribute("aria-hidden", which === "switcher" ? "false" : "true");
    toggleSwitcherBtn.setAttribute("aria-expanded", which === "switcher" ? "true" : "false");

    if (which === "left") {
      if (state.activeLeftTab === "contents" && !state.outlineLoaded) {
        loadOutline();
      } else if (state.activeLeftTab === "thumbnails" && !state.thumbsBuilt) {
        buildThumbnailsPane();
      }
    }
  }

  function closeDrawers() {
    state.activeDrawer = null;
    leftDrawer.classList.remove("is-open");
    leftDrawer.setAttribute("aria-hidden", "true");
    toggleLeftDrawerBtn.setAttribute("aria-expanded", "false");
    switcherDrawer.classList.remove("is-open");
    switcherDrawer.setAttribute("aria-hidden", "true");
    toggleSwitcherBtn.setAttribute("aria-expanded", "false");
    drawerBackdrop.classList.remove("is-open");
    setTimeout(() => {
      if (!state.activeDrawer) drawerBackdrop.hidden = true;
    }, 240);
    resetChromeIdleTimer();
  }

  function switchLeftTab(tabName) {
    state.activeLeftTab = tabName;
    drawerTabs.forEach((btn) => {
      const active = btn.dataset.drawerTab === tabName;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    paneContents.hidden = tabName !== "contents";
    paneBookmarks.hidden = tabName !== "bookmarks";
    paneThumbnails.hidden = tabName !== "thumbnails";

    if (tabName === "contents" && !state.outlineLoaded) loadOutline();
    if (tabName === "thumbnails" && !state.thumbsBuilt) buildThumbnailsPane();
    if (tabName === "thumbnails") highlightCurrentThumbnail();
  }

  async function resolveOutlineDest(dest) {
    if (!state.pdfDoc || !dest) return null;
    try {
      const resolved = typeof dest === "string" ? await state.pdfDoc.getDestination(dest) : dest;
      if (!Array.isArray(resolved) || !resolved[0]) return null;
      const idx = await state.pdfDoc.getPageIndex(resolved[0]);
      return idx + 1;
    } catch (_err) {
      return null;
    }
  }

  function buildOutlineNodes(items, container) {
    items.forEach((item) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "outline-btn";
      btn.textContent = item.title || "Untitled";
      btn.addEventListener("click", async () => {
        const pageNum = await resolveOutlineDest(item.dest);
        if (pageNum) {
          goToPage(pageNum, { ratio: 0, instant: true });
          if (window.innerWidth <= 900) closeDrawers();
        }
      });
      li.appendChild(btn);

      if (item.items && item.items.length > 0) {
        const sub = document.createElement("ul");
        sub.className = "outline-sublist";
        buildOutlineNodes(item.items, sub);
        li.appendChild(sub);
      }
      container.appendChild(li);
    });
  }

  async function loadOutline() {
    if (!state.pdfDoc || state.outlineLoaded) return;
    state.outlineLoaded = true;
    try {
      const outline = await state.pdfDoc.getOutline();
      if (!outline || outline.length === 0) {
        outlineEmpty.hidden = false;
        return;
      }
      outlineEmpty.hidden = true;
      outlineList.innerHTML = "";
      buildOutlineNodes(outline, outlineList);
    } catch (_err) {
      outlineEmpty.hidden = false;
    }
  }

  function highlightCurrentThumbnail() {
    if (!state.thumbsBuilt) return;
    thumbsList.querySelectorAll(".thumb-btn").forEach((btn) => {
      btn.classList.toggle("is-current", Number(btn.dataset.thumbPage) === state.currentPage);
    });
  }

  function buildThumbnailsPane() {
    if (!state.pdfDoc || state.thumbsBuilt) return;
    state.thumbsBuilt = true;
    thumbsList.innerHTML = "";

    const frag = document.createDocumentFragment();
    for (let p = 1; p <= state.pageCount; p += 1) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "thumb-btn";
      if (p === state.currentPage) btn.classList.add("is-current");
      btn.dataset.thumbPage = String(p);
      btn.innerHTML = `
        <div class="thumb-canvas-wrap"></div>
        <span class="thumb-page-num tabular">${p}</span>
      `;
      btn.addEventListener("click", () => {
        goToPage(p, { ratio: 0, instant: true });
        if (window.innerWidth <= 900) closeDrawers();
      });
      frag.appendChild(btn);
    }
    thumbsList.appendChild(frag);

    state.thumbObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach(async (entry) => {
          if (!entry.isIntersecting) return;
          const btn = entry.target;
          const pageNum = Number(btn.dataset.thumbPage);
          const wrap = btn.querySelector(".thumb-canvas-wrap");
          if (!wrap || wrap.dataset.loaded === "1") return;
          wrap.dataset.loaded = "1";
          state.thumbObserver.unobserve(btn);
          try {
            const page = await state.pdfDoc.getPage(pageNum);
            const baseVp = page.getViewport({ scale: 1.0 });
            const scale = 180 / Math.max(1, baseVp.width);
            const vp = page.getViewport({ scale });
            const canvas = document.createElement("canvas");
            canvas.width = Math.round(vp.width);
            canvas.height = Math.round(vp.height);
            const ctx = canvas.getContext("2d", { alpha: false });
            ctx.fillStyle = "#FFFFFF";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: ctx, viewport: vp }).promise;
            wrap.appendChild(canvas);
          } catch (_err) {
            wrap.dataset.loaded = "";
          }
        });
      },
      { root: paneThumbnails.parentElement, rootMargin: "200px 0px" }
    );

    thumbsList.querySelectorAll(".thumb-btn").forEach((btn) => {
      state.thumbObserver.observe(btn);
    });
  }

  // =========================================================================
  // In-Document Search
  // =========================================================================

  function clearSearchHighlights() {
    document.querySelectorAll(".page-slot.has-search-match").forEach((el) => {
      el.classList.remove("has-search-match");
    });
    document.querySelectorAll(".textLayer mark.find-hit").forEach((mark) => {
      const parent = mark.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
        parent.normalize();
      }
    });
  }

  function applySearchHighlightsToSlot(pageNum, slot) {
    const q = state.searchQuery.trim();
    if (!q) return;
    const isMatchPage = state.searchMatches.some((m) => m.pageNum === pageNum);
    slot.classList.toggle("has-search-match", isMatchPage);
    if (!isMatchPage) return;

    const textLayer = slot.querySelector(".textLayer");
    if (!textLayer) return;

    const lowerQ = q.toLowerCase();
    const currentMatch = state.searchMatches[state.searchCursor];
    const isActivePage = currentMatch && currentMatch.pageNum === pageNum;

    textLayer.querySelectorAll("span").forEach((span) => {
      const txt = span.textContent || "";
      const lowerTxt = txt.toLowerCase();
      if (!lowerTxt.includes(lowerQ)) return;
      const frag = document.createDocumentFragment();
      let cursor = 0;
      let idx = lowerTxt.indexOf(lowerQ, cursor);
      while (idx !== -1) {
        if (idx > cursor) frag.appendChild(document.createTextNode(txt.slice(cursor, idx)));
        const mark = document.createElement("mark");
        mark.className = isActivePage ? "find-hit is-current" : "find-hit";
        mark.textContent = txt.slice(idx, idx + q.length);
        frag.appendChild(mark);
        cursor = idx + q.length;
        idx = lowerTxt.indexOf(lowerQ, cursor);
      }
      if (cursor < txt.length) frag.appendChild(document.createTextNode(txt.slice(cursor)));
      span.textContent = "";
      span.appendChild(frag);
    });
  }

  function openFindBar() {
    findBar.hidden = false;
    showChrome();
    clearTimeout(state.chromeTimer);
    findInput.focus();
    findInput.select();
  }

  function closeFindBar() {
    findBar.hidden = true;
    state.searchToken += 1;
    state.searchQuery = "";
    state.searchMatches = [];
    state.searchCursor = -1;
    findCount.textContent = "";
    clearSearchHighlights();
    resetChromeIdleTimer();
  }

  async function runSearch(query) {
    const token = ++state.searchToken;
    const trimmed = query.trim().toLowerCase();
    state.searchQuery = query.trim();
    state.searchMatches = [];
    state.searchCursor = -1;
    clearSearchHighlights();

    if (!trimmed || !state.pdfDoc) {
      findCount.textContent = "";
      return;
    }

    findCount.textContent = "…";
    for (let p = 1; p <= state.pageCount; p += 1) {
      if (token !== state.searchToken) return;
      let text = state.textCache.get(p);
      if (text === undefined) {
        try {
          const page = await state.pdfDoc.getPage(p);
          const tc = await page.getTextContent();
          text = tc.items.map((it) => it.str || "").join(" ").toLowerCase();
          state.textCache.set(p, text);
        } catch (_err) {
          text = "";
        }
      }
      if (text.includes(trimmed)) {
        state.searchMatches.push({ pageNum: p });
        if (state.searchCursor === -1) {
          state.searchCursor = 0;
          goToPage(p, { ratio: 0, instant: true });
        }
        findCount.textContent = `${state.searchCursor + 1} / ${state.searchMatches.length}`;
        const slot = state.slotEls.get(p);
        if (slot && state.renderedPages.has(p)) {
          applySearchHighlightsToSlot(p, slot);
        }
      }
    }

    if (token !== state.searchToken) return;
    if (state.searchMatches.length === 0) {
      findCount.textContent = "0 / 0";
    } else {
      findCount.textContent = `${state.searchCursor + 1} / ${state.searchMatches.length}`;
    }
  }

  function stepSearch(dir) {
    if (state.searchMatches.length === 0) return;
    state.searchCursor =
      (state.searchCursor + dir + state.searchMatches.length) %
      state.searchMatches.length;
    const match = state.searchMatches[state.searchCursor];
    findCount.textContent = `${state.searchCursor + 1} / ${state.searchMatches.length}`;
    clearSearchHighlights();
    state.searchMatches.forEach((m) => {
      const s = state.slotEls.get(m.pageNum);
      if (s && state.renderedPages.has(m.pageNum)) applySearchHighlightsToSlot(m.pageNum, s);
    });
    goToPage(match.pageNum, { ratio: 0, instant: true });
  }

  // Generate missing thumbnail quietly if document didn't have one on upload
  async function ensureCoverThumbnailExists() {
    if (doc.thumbnail_url || !state.pdfDoc) return;
    try {
      const page = await state.pdfDoc.getPage(1);
      const baseVp = page.getViewport({ scale: 1.0 });
      const scale = Math.min(2.0, 420 / Math.max(1, baseVp.width));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext("2d", { alpha: false });
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      const blob = await new Promise((resolve) =>
        canvas.toBlob((b) => resolve(b), "image/webp", 0.85)
      );
      canvas.width = 0;
      canvas.height = 0;
      if (!blob) return;
      const fd = new FormData();
      fd.append("thumbnail", blob, "cover.webp");
      await fetch(`/api/documents/${doc.id}/thumbnail`, { method: "POST", body: fd });
    } catch (_err) {
      // non-critical background task
    }
  }

  // =========================================================================
  // Initialization
  // =========================================================================

  async function init() {
    applyThemeAndAttrs();
    renderBookmarksList();
    updateProgressUI();

    if (!window.pdfjsLib) {
      readerLoading.hidden = true;
      readerError.textContent = "PDF.js failed to load. Check your network connection.";
      readerError.hidden = false;
      return;
    }

    try {
      const loadingTask = window.pdfjsLib.getDocument({
        url: doc.file_url,
        rangeChunkSize: 65536,
        disableAutoFetch: true,
        disableStream: false,
      });

      const pdf = await loadingTask.promise;
      state.pdfDoc = pdf;
      state.pageCount = pdf.numPages;
      state.currentPage = clamp(state.currentPage, 1, state.pageCount);

      // Inspect Page 1 dimensions for immediate placeholder sizing across all pages
      const firstPage = await pdf.getPage(1);
      const vp1 = firstPage.getViewport({ scale: 1.0 });
      state.defaultUnscaled = { width: vp1.width, height: vp1.height };
      state.pageSizes.set(1, { width: vp1.width, height: vp1.height });

      // Also fetch the target resume page's true dimensions before placing scrollTop
      if (state.currentPage > 1) {
        const resumePage = await pdf.getPage(state.currentPage);
        const vpR = resumePage.getViewport({ scale: 1.0 });
        state.pageSizes.set(state.currentPage, { width: vpR.width, height: vpR.height });
      }

      readerLoading.hidden = true;
      buildStageSlots();

      // Exact resume restoration (suppress auto-save until settled)
      if (state.viewMode === "continuous") {
        scrollToPageRatio(state.currentPage, state.scrollRatio);
      } else {
        scroller.scrollTop = 0;
      }

      await renderPage(state.currentPage);
      if (state.viewMode === "continuous") {
        // Re-snap once the target page's layout is confirmed
        scrollToPageRatio(state.currentPage, state.scrollRatio);
        if (state.currentPage > 1) renderPage(state.currentPage - 1);
        if (state.currentPage < state.pageCount) renderPage(state.currentPage + 1);
      }

      updateProgressUI();

      // Update server if page_count was unknown (0) on upload
      state.isRestoring = false;
      if (Number(doc.page_count) !== state.pageCount) {
        scheduleSave();
      } else {
        state.lastSavedSignature = JSON.stringify(getProgressPayload());
      }

      resetChromeIdleTimer();
      ensureCoverThumbnailExists();
    } catch (_err) {
      readerLoading.hidden = true;
      readerError.textContent = "Unable to open this PDF. It may be corrupted or protected.";
      readerError.hidden = false;
      state.isRestoring = false;
    }
  }

  // =========================================================================
  // Event Bindings
  // =========================================================================

  let scrollRaf = null;
  scroller.addEventListener(
    "scroll",
    () => {
      if (state.isRestoring || state.viewMode === "single") return;
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        measureCurrentPosition();
        updateProgressUI();
        scheduleSave();
      });
    },
    { passive: true }
  );

  // Tap/click center of page toggles chrome cleanly (without interfering with text selection)
  scroller.addEventListener("pointerdown", (e) => {
    state.pointerDownPos = { x: e.clientX, y: e.clientY };
  });

  scroller.addEventListener("pointerup", (e) => {
    if (!state.pointerDownPos) return;
    const dx = Math.abs(e.clientX - state.pointerDownPos.x);
    const dy = Math.abs(e.clientY - state.pointerDownPos.y);
    state.pointerDownPos = null;
    if (dx > 6 || dy > 6) return;
    const sel = window.getSelection();
    if (sel && sel.toString().trim().length > 0) return;

    const w = window.innerWidth;
    if (e.clientX > w * 0.2 && e.clientX < w * 0.8) {
      toggleChrome();
    }
  });

  // Reveal chrome smoothly on edge hover or pointer movement
  let moveThrottle = 0;
  document.addEventListener("pointermove", (e) => {
    const now = Date.now();
    if (now - moveThrottle < 160) return;
    moveThrottle = now;
    if (e.pointerType === "touch") return;
    if (e.clientY < 68 || e.clientY > window.innerHeight - 62) {
      showChrome();
    } else if (!state.chromeHidden) {
      resetChromeIdleTimer();
    }
  });

  // Page & Zoom controls
  prevPageBtn.addEventListener("click", () => goToPage(state.currentPage - 1, { ratio: 0 }));
  nextPageBtn.addEventListener("click", () => goToPage(state.currentPage + 1, { ratio: 0 }));

  pageJumpInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      const val = parseInt(pageJumpInput.value, 10);
      if (!Number.isNaN(val)) goToPage(val, { ratio: 0, instant: true });
      pageJumpInput.blur();
    } else if (e.key === "Escape") {
      pageJumpInput.value = String(state.currentPage);
      pageJumpInput.blur();
    }
  });
  pageJumpInput.addEventListener("focus", () => {
    showChrome();
    pageJumpInput.select();
  });
  pageJumpInput.addEventListener("blur", () => {
    pageJumpInput.value = String(state.currentPage);
    resetChromeIdleTimer();
  });

  zoomOutBtn.addEventListener("click", () => setZoomCustom(state.currentScale - 0.15));
  zoomInBtn.addEventListener("click", () => setZoomCustom(state.currentScale + 0.15));
  zoomResetBtn.addEventListener("click", () => {
    state.fitMode = doc.category === "module" ? "width" : "auto";
    state.zoom = 1.0;
    applyThemeAndAttrs();
    refreshAllSlotSizes({ preserveAnchor: true });
    rerenderVisiblePages();
    scheduleSave();
  });

  toggleFitBtn.addEventListener("click", toggleFitMode);
  toggleViewModeBtn.addEventListener("click", () =>
    setViewMode(state.viewMode === "continuous" ? "single" : "continuous")
  );

  // Themes
  themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.setTheme;
      if (!next) return;
      state.theme = next;
      applyThemeAndAttrs();
      scheduleSave();
    });
  });

  toggleInvertBtn.addEventListener("click", () => {
    state.nightInvert = !state.nightInvert;
    applyThemeAndAttrs();
    scheduleSave();
  });

  // Bookmark ribbon & popover
  bookmarkRibbonBtn.addEventListener("click", () => toggleBookmarkCurrentPage({ openNote: true }));
  drawerAddBookmarkBtn.addEventListener("click", () => toggleBookmarkCurrentPage({ openNote: false }));

  saveBookmarkNoteBtn.addEventListener("click", savePopoverBookmarkNote);
  bookmarkNoteInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      savePopoverBookmarkNote();
    } else if (e.key === "Escape") {
      bookmarkPopover.hidden = true;
    }
  });
  removeBookmarkPopoverBtn.addEventListener("click", async () => {
    const existing = findBookmarkForPage(state.currentPage);
    if (existing) await deleteBookmarkById(existing.id);
    bookmarkPopover.hidden = true;
  });

  document.addEventListener("click", (e) => {
    if (
      !bookmarkPopover.hidden &&
      !e.target.closest("#bookmarkPopover") &&
      !e.target.closest("#bookmarkRibbonBtn")
    ) {
      bookmarkPopover.hidden = true;
    }
  });

  bookmarksList.addEventListener("click", (e) => {
    const jump = e.target.closest("[data-jump-page]");
    if (jump) {
      goToPage(Number(jump.dataset.jumpPage), { ratio: 0, instant: true });
      if (window.innerWidth <= 900) closeDrawers();
      return;
    }
    const del = e.target.closest("[data-del-bm]");
    if (del) {
      deleteBookmarkById(Number(del.dataset.delBm));
    }
  });

  bookmarksList.addEventListener(
    "blur",
    async (e) => {
      const input = e.target.closest("[data-note-bm]");
      if (!input) return;
      const bmId = Number(input.dataset.noteBm);
      const bm = state.bookmarks.find((b) => b.id === bmId);
      if (!bm || (bm.note || "") === input.value.trim()) return;
      const note = input.value.trim();
      const res = await fetch(`/api/documents/${doc.id}/bookmarks/${bmId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      });
      if (res.ok) {
        const data = await res.json();
        bm.note = data.bookmark.note;
      }
    },
    true
  );

  // Drawers
  toggleLeftDrawerBtn.addEventListener("click", () => openDrawer("left"));
  toggleSwitcherBtn.addEventListener("click", () => openDrawer("switcher"));
  drawerBackdrop.addEventListener("click", closeDrawers);
  document.querySelectorAll("[data-close-drawer]").forEach((btn) => {
    btn.addEventListener("click", closeDrawers);
  });
  drawerTabs.forEach((tab) => {
    tab.addEventListener("click", () => switchLeftTab(tab.dataset.drawerTab));
  });

  // Search bar
  let findDebounce = null;
  toggleSearchBtn.addEventListener("click", () => {
    if (findBar.hidden) openFindBar();
    else closeFindBar();
  });
  findCloseBtn.addEventListener("click", closeFindBar);
  findInput.addEventListener("input", () => {
    clearTimeout(findDebounce);
    findDebounce = setTimeout(() => runSearch(findInput.value), 180);
  });
  findInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      stepSearch(e.shiftKey ? -1 : 1);
    } else if (e.key === "Escape") {
      closeFindBar();
    }
  });
  findPrevBtn.addEventListener("click", () => stepSearch(-1));
  findNextBtn.addEventListener("click", () => stepSearch(1));

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const tag = (e.target.tagName || "").toLowerCase();
    const isTyping = tag === "input" || tag === "textarea" || e.target.isContentEditable;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      openFindBar();
      return;
    }

    if (e.key === "Escape") {
      if (!bookmarkPopover.hidden) {
        bookmarkPopover.hidden = true;
      } else if (!findBar.hidden) {
        closeFindBar();
      } else if (state.activeDrawer) {
        closeDrawers();
      } else if (state.chromeHidden) {
        showChrome();
      }
      return;
    }

    if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === "/") {
      e.preventDefault();
      openFindBar();
    } else if (e.key === "f" || e.key === "F") {
      e.preventDefault();
      toggleChrome();
    } else if (e.key === "b" || e.key === "B") {
      e.preventDefault();
      toggleBookmarkCurrentPage({ openNote: false });
    } else if (e.key === "ArrowLeft" && state.viewMode === "single") {
      e.preventDefault();
      goToPage(state.currentPage - 1, { ratio: 0 });
    } else if (e.key === "ArrowRight" && state.viewMode === "single") {
      e.preventDefault();
      goToPage(state.currentPage + 1, { ratio: 0 });
    } else if (e.key === "j" || e.key === "J") {
      e.preventDefault();
      if (state.viewMode === "single") {
        goToPage(state.currentPage + 1, { ratio: 0 });
      } else {
        scroller.scrollBy({ top: Math.round(scroller.clientHeight * 0.25), behavior: "smooth" });
      }
    } else if (e.key === "k" || e.key === "K") {
      e.preventDefault();
      if (state.viewMode === "single") {
        goToPage(state.currentPage - 1, { ratio: 0 });
      } else {
        scroller.scrollBy({ top: -Math.round(scroller.clientHeight * 0.25), behavior: "smooth" });
      }
    }
  });

  // Resize preserves exact page-relative scroll anchor
  window.addEventListener("resize", () => {
    clearTimeout(state.resizeTimer);
    state.resizeTimer = setTimeout(() => {
      if (!state.pdfDoc || state.isRestoring) return;
      refreshAllSlotSizes({ preserveAnchor: true });
      rerenderVisiblePages();
    }, 160);
  });

  // Flush synchronously before leaving via links, switching apps, or closing tab
  if (backToShelfLink) {
    backToShelfLink.addEventListener("click", () => flushProgressBeacon());
  }
  document.querySelectorAll("[data-switch-link]").forEach((link) => {
    link.addEventListener("click", () => flushProgressBeacon());
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushProgressBeacon();
  });
  window.addEventListener("pagehide", () => flushProgressBeacon());

  init();
})();
