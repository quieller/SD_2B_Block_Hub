// Photos are decoded in memory. Only the editable notes and draft questions are saved.
const lectureBuilder = (() => {
  const el = id => document.getElementById(id);
  const notes = el("lecture-text");
  const status = el("scanner-status");
  const message = el("scan-message");
  const assetRoot = "/static/ocr/";
  const assets = ["tesseract.min.js", "worker.min.js", "tesseract-core-lstm.wasm.js", "eng.traineddata.gz"];
  let preparing = null;
  let scan = null;
  let lines = [];

  // Cache the whole pack atomically, without making the smaller app shell depend on it.
  async function preparePack() {
    if (!("serviceWorker" in navigator) || !("caches" in window)) {
      status.textContent = "Offline scanning needs HTTPS and browser storage";
      return;
    }
    const cache = await caches.open("sd2b-ocr-v1");
    const paths = assets.map(name => assetRoot + name);
    const saved = await cache.keys();
    if (!paths.every(path => saved.some(request => new URL(request.url).pathname === path))) {
      if (!navigator.onLine) {
        status.textContent = "Connect once to save the scanner";
        return;
      }
      status.textContent = "Saving offline scanner · 7 MB";
      await cache.addAll(paths);
    }
    if (!navigator.serviceWorker.controller) {
      status.textContent = "Scanner saved · reopen the app to use offline";
      return;
    }
    status.textContent = "Ready offline · English";
  }

  function prepare() {
    if (!preparing) {
      preparing = preparePack().catch(() => {
        status.textContent = "Scanner not saved · check connection and storage";
      }).finally(() => { preparing = null; });
    }
    return preparing;
  }

  async function loadEngine() {
    if (window.Tesseract) return;
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = assetRoot + "tesseract.min.js";
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }

  async function photoCanvas(file) {
    const image = new Image();
    const url = URL.createObjectURL(file);
    try {
      image.src = url;
      await image.decode();
      // Bound the pixel count before copying the frame to the OCR worker.
      const ratio = Math.min(1, 2200 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function endScan(info) {
    if (!scan) return;
    clearTimeout(scan.timer);
    scan.worker?.terminate();
    scan = null;
    message.textContent = info;
    el("cancel-scan").classList.add("hidden");
    for (const id of ["take-photo", "choose-photo", "use-text", "save-quiz-btn"]) el(id).disabled = false;
  }

  async function recognize(file) {
    if (!file || scan) return;
    closePhoto();
    const job = {};
    scan = job;
    message.textContent = "Reading photo on this device…";
    el("cancel-scan").classList.remove("hidden");
    for (const id of ["take-photo", "choose-photo", "use-text", "save-quiz-btn"]) el(id).disabled = true;
    job.timer = setTimeout(() => endScan("Scan timed out. Try cropping the photo to a smaller section."), 90000);
    let canvas;
    try {
      canvas = await photoCanvas(file);
      if (scan !== job) return;
      if (preparing) await preparing;
      await loadEngine();
      if (scan !== job) return;
      const worker = await window.Tesseract.createWorker("eng", 1, {
        workerPath: assetRoot + "worker.min.js",
        workerBlobURL: false,
        corePath: assetRoot + "tesseract-core-lstm.wasm.js",
        langPath: assetRoot.slice(0, -1),
        cacheMethod: "none",
        logger(event) {
          if (scan === job && event.status === "recognizing text") {
            message.textContent = "Reading text · " + Math.round(event.progress * 100) + "%";
          }
        },
        errorHandler() {
          if (scan === job) endScan("Could not read the photo. Check the scanner is ready and try again.");
        },
      });
      if (scan !== job) return worker.terminate();
      job.worker = worker;
      const { data } = await worker.recognize(canvas, {}, { text: true, tsv: true });
      if (scan !== job) return;
      const text = data.text.trim().replace(/(\p{L})-\n(?=\p{Ll})/gu, "$1")
        .replace(/([^\n.!?:;])\n(?=\p{Ll})/gu, "$1 ");
      if (!text) return endScan("No text found. Try a closer photo in good light or type your notes.");
      showSelection(canvas, data.tsv || "", text);
      canvas = null; // The preview now owns the image.
    } catch (_) {
      if (scan === job) endScan(!canvas ? "Choose a photo your browser can open, such as JPEG or PNG."
        : "Scan unavailable. Reconnect to prepare the scanner or paste text below.");
    } finally {
      if (canvas) canvas.width = canvas.height = 0;
    }
  }

  const photo = el("scan-image");
  const result = el("scan-result");
  function showScanStep(step, focus = true) {
    const titles = { source: "Add source text", select: "Select text", edit: "Review text", blanks: "Choose missing words" };
    el("scan-step").textContent = titles[step];
    el("scan-source").hidden = step !== "source";
    el("scan-selection").classList.toggle("hidden", step !== "select");
    el("scan-editor").hidden = step !== "edit";
    el("blank-review").classList.toggle("hidden", step !== "blanks");
    el("use-text").textContent = notes.value ? "Return to text" : "Paste text";
    if (focus && !el("lecture-builder").hidden) el("scan-step").focus();
  }

  function closePhoto() {
    photo.replaceChildren();
    photo.classList.remove("zoom");
    photo.onpointerdown = photo.onpointermove = photo.onclick = null;
    el("scan-all").onclick = el("scan-none").onclick = null;
    result.value = "";
    el("scan-prompt").value = "";
    el("scan-question").open = false;
    message.textContent = "";
  }

  function showSelection(canvas, tsv, text) {
    closePhoto();
    photo.append(canvas);
    const words = [];
    // Tesseract level 5 rows contain word rectangles in the original canvas coordinates.
    for (const row of tsv.split(/\r?\n/)) {
      const fields = row.split("\t");
      if (fields[0] !== "5" || !fields[11]?.trim()) continue;
      const [x, y, w, h] = fields.slice(6, 10).map(Number);
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.index = words.length;
      button.setAttribute("aria-label", fields[11]);
      button.style.left = x / canvas.width * 100 + "%";
      button.style.top = Math.max(0, y - h * 0.12) / canvas.height * 100 + "%";
      button.style.width = w / canvas.width * 100 + "%";
      button.style.height = h * 1.24 / canvas.height * 100 + "%";
      photo.append(button);
      words.push({ button, line: fields.slice(1, 5).join("-"), text: fields[11], selected: false });
    }
    function refresh() {
      let value = "", previous;
      for (const word of words) {
        word.button.setAttribute("aria-pressed", String(word.selected));
        if (!word.selected) continue;
        if (value) value += previous === word.line ? " " : "\n";
        value += word.text;
        previous = word.line;
      }
      result.value = value;
    }
    function selectAll(selected) {
      words.forEach(word => { word.selected = selected; });
      refresh();
      if (selected) result.value = text;
    }
    el("scan-all").onclick = () => selectAll(true);
    el("scan-none").onclick = () => selectAll(false);
    let drag;
    photo.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0 || !event.target.matches("button")) return;
      const start = Number(event.target.dataset.index);
      photo.setPointerCapture(event.pointerId);
      drag = { start, end: start, before: words.map(w => w.selected) };
      words[start].selected = !words[start].selected;
      refresh();
    };
    photo.onpointermove = event => {
      if (!drag || !photo.hasPointerCapture(event.pointerId)) return;
      const target = document.elementFromPoint(event.clientX, event.clientY);
      if (!target || !photo.contains(target) || !target.matches("button")) return;
      const end = Number(target.dataset.index);
      if (end === drag.end) return;
      drag.end = end;
      const { start, before } = drag;
      words.forEach((word, i) => {
        word.selected = i >= Math.min(start, end) && i <= Math.max(start, end)
          ? !before[start] : before[i];
      });
      refresh();
    };
    photo.onclick = event => {
      if (event.detail || !event.target.matches("button")) return;
      const word = words[Number(event.target.dataset.index)];
      word.selected = !word.selected;
      refresh();
    };
    el("scan-zoom").textContent = "Zoom in";
    showScanStep("select");
    selectAll(!words.length);
    endScan(words.length ? "Tap words or drag across a passage. Tap again to deselect. Scroll from the margins."
      : "Word positions unavailable. Edit the recognized text below.");
    el("scan-view").scrollTo(0, 0);
  }

  function resetReview() {
    lines = [];
    el("blank-lines").replaceChildren();
    el("blank-review").classList.add("hidden");
  }

  function updateNotes(value) {
    notes.value = value;
    resetReview();
    saveDraft();
  }

  function splitSentences() {
    if (!notes.value.trim()) return notes.focus();
    const segmenter = typeof Intl.Segmenter === "function" && new Intl.Segmenter("en", { granularity: "sentence" });
    const sentences = notes.value.split(/\n/).flatMap(line => segmenter
      ? Array.from(segmenter.segment(line), item => item.segment)
      : line.split(/(?<=[.!?])\s+/));
    updateNotes(sentences.map(s => s.trim()).filter(Boolean).join("\n"));
    message.textContent = "Check the line breaks. Each line can become one question.";
  }

  // Prefer short subjects in definitions ("A primary key identifies ...").
  // Otherwise favor acronyms and longer content words.
  function suggest(words) {
    const first = /^(a|an|the)$/i.test(words[0][0]) ? 1 : 0;
    const verb = words.findIndex(([word]) =>
      /^(is|are|means|refers|describes|defines|identifies|stores|contains|consists|represents|controls|converts|provides)$/i.test(word));
    if (verb > first && verb - first <= 3) return [first, verb - 1];
    const common = /^(the|a|an|of|for|and|or|in|to|is|are|that|this|these|those|can|has|have|with|from|into|which|where|when|using|used|their|they|through|because|between|called|refers|known|means|defined|allows|there)$/i;
    let best = -1;
    let score = 0;
    words.forEach(([word], i) => {
      if (common.test(word)) return;
      const rank = Math.min(word.length, 14) + (/^[A-Z]{2,}$/.test(word) ? 8 : 0);
      if (rank > score) { best = i; score = rank; }
    });
    return [best, best];
  }

  function updateLine(line) {
    const { words, start, end, text, element } = line;
    element.querySelectorAll("button").forEach((btn, i) => {
      btn.setAttribute("aria-pressed", String(i >= start && i <= end));
    });
    const preview = element.querySelector("p");
    line.question = null;
    if (start >= 0) {
      const left = words[start].index;
      const right = words[end].index + words[end][0].length;
      const answer = text.slice(left, right);
      if (answer.length > 500 || (start === 0 && end === words.length - 1)) {
        preview.textContent = "Shorten the answer to leave a clue.";
        return;
      }
      const prompt = text.slice(0, left) + "_____" + text.slice(right);
      line.question = { prompt, answer, kind: "identification", options: [] };
      preview.textContent = prompt;
    } else {
      preview.textContent = "Skipped";
    }
  }

  function refreshCount() {
    const count = lines.filter(line => line.question).length;
    el("add-blanks").disabled = !count;
    el("add-blanks").textContent = "Add " + count + (count === 1 ? " question" : " questions") + " to draft";
  }

  function chooseBlanks() {
    if (!notes.value.trim()) return notes.focus();
    if (lines.length) return showScanStep("blanks");
    const texts = notes.value.split("\n").map(s => s.trim()).filter(Boolean);
    const rows = texts.map(text => ({ text, words: Array.from(text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’.-][\p{L}\p{N}]+)*(?:\+\+|#)?/gu)) }))
      .filter(row => row.words.length >= 2);
    if (!rows.length) {
      message.textContent = "Write at least two words on one line so the blank has a clue.";
      return;
    }
    if (rows.reduce((sum, row) => sum + row.words.length, 0) > 2000) {
      message.textContent = "Choose up to 2,000 words at a time to keep the editor responsive.";
      return;
    }
    message.textContent = texts.length === rows.length ? "" : "Lines with fewer than two words were skipped.";
    lines = rows;
    for (const line of lines) {
      const { words, text } = line;
      const element = document.createElement("div");
      element.className = "blank-line";
      line.element = element;
      [line.start, line.end] = suggest(words);
      let pos = 0;
      words.forEach((word, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = word[0];
        button.addEventListener("click", () => {
          if (index >= line.start && index <= line.end) {
            line.start = line.end = -1;
          } else if (el("phrase-mode").checked && line.start >= 0) {
            line.start = Math.min(line.start, index);
            line.end = Math.max(line.end, index);
          } else {
            line.start = line.end = index;
          }
          updateLine(line);
          refreshCount();
        });
        element.append(text.slice(pos, word.index), button);
        pos = word.index + word[0].length;
      });
      const preview = document.createElement("p");
      preview.className = "meta";
      element.append(text.slice(pos), preview);
      el("blank-lines").append(element);
      updateLine(line);
    }
    refreshCount();
    showScanStep("blanks");
  }

  function addScannedQuestion() {
    const field = el("scan-prompt");
    const prompt = field.value.trim();
    const answer = result.value.trim().replace(/\s+/g, " ");
    if (!answer || answer.length > 500) {
      result.focus();
      return toast("Select an answer of 1 to 500 characters.", true);
    }
    if (!prompt) {
      field.focus();
      return toast("Write a question for the selected answer.", true);
    }
    if (draftQuestions.some(q => q.prompt === prompt && q.answer === answer)) {
      return toast("This question is already in your draft.");
    }
    draftQuestions.push({ kind: "identification", prompt, answer, options: [] });
    if (!saveDraft()) {
      draftQuestions.pop();
      return;
    }
    renderQuizzes();
    field.value = "";
    el("scan-none").click();
    message.textContent = "Question added. Select another answer on this photo.";
    el("scan-view").scrollIntoView({ block: "center" });
    toast("Question added to draft.");
  }

  function addQuestions() {
    const seen = new Set(draftQuestions.map(q => JSON.stringify([q.prompt, q.answer])));
    let added = 0;
    for (const { question } of lines) {
      if (!question) continue;
      const key = JSON.stringify([question.prompt, question.answer]);
      if (seen.has(key)) continue;
      seen.add(key);
      draftQuestions.push(question);
      added++;
    }
    if (!added) return toast("These questions are already in the draft.");
    renderQuizzes();
    if (saveDraft()) toast(added + (added === 1 ? " question added." : " questions added."));
    showScanStep("edit", false);
    el("practice-draft").focus();
  }

  async function shareNote() {
    const text = notes.value.trim();
    const title = el("note-title").value.trim() || "Lecture notes";
    const course = el("note-course").value;
    const term = el("note-term").value;
    if (!text) return toast("Scan or enter lecture text first.", true);
    if (text.length > 50000 || text.includes("\0")) return toast("Use up to 50,000 characters of plain text.", true);
    if (!course || !buildSubjectsData().some(s => s.code === course)) {
      el("note-course").focus();
      return toast("Choose a subject before sharing.", true);
    }
    if (scan) return toast("Wait for the scan to finish.", true);
    if (outbox.notes.length >= 20) return toast("Sync your queued notes first.", true);
    if (outbox.notes.some(n => n.title === title && n.course === course && n.text === text && n.term === term)) {
      return toast("Already queued in Notes.");
    }
    if (!confirm("Share “" + title + "” and all the lecture text with your block on the next sync?")) return;
    const id = makeId();
    outbox.notes.push({ id, title, course, term, text });
    if (!saveLocal()) {
      outbox.notes.pop();
      return;
    }
    renderModules();
    updateStatus();
    el("send-lecture").disabled = true;
    try {
      await syncNow();
      toast(outbox.notes.some(n => n.id === id) ? "Queued in Notes for the next sync." : "Shared in Notes.");
    } finally {
      el("send-lecture").disabled = false;
    }
  }

  function init() {
    showScanStep(notes.value ? "edit" : "source", false);
    el("scan-close").onclick = () => {
      closePhoto();
      showScanStep(notes.value ? "edit" : "source");
    };
    el("more-source").onclick = () => {
      message.textContent = "";
      showScanStep("source");
    };
    el("edit-source").onclick = el("use-text").onclick = () => {
      showScanStep("edit", false);
      notes.focus();
    };
    el("scan-add-question").onclick = addScannedQuestion;
    el("scan-zoom").onclick = event => {
      event.currentTarget.textContent = photo.classList.toggle("zoom") ? "Fit photo" : "Zoom in";
    };
    el("scan-copy").onclick = async () => {
      if (!result.value.trim()) return toast("Select text first.");
      try {
        await navigator.clipboard.writeText(result.value);
        toast("Selected text copied.");
      } catch (_) {
        result.focus();
        result.select();
        toast("Use your device’s Copy command.");
      }
    };
    el("scan-add").onclick = () => {
      if (!result.value.trim()) return toast("Select text first.");
      updateNotes([notes.value.trimEnd(), result.value.trim()].filter(Boolean).join("\n"));
      closePhoto();
      showScanStep("edit");
      notes.scrollTop = notes.scrollHeight;
      message.textContent = "Selected text added to your notes.";
    };
    el("share-lecture").ontoggle = event => {
      if (!event.target.open) return;
      el("note-title").value ||= el("quiz-title").value;
      const course = el("quiz-course").value.trim();
      const picker = el("note-course");
      if (!picker.value && course) {
        picker.value = Array.from(picker.options).find(o => o.value === getSubjectCode(course))?.value || "";
      }
    };
    el("send-lecture").onclick = shareNote;
    if (ownerId) {
      prepare();
      window.addEventListener("online", prepare);
      navigator.serviceWorker?.addEventListener("controllerchange", prepare);
    }
    el("open-lecture-btn").onclick = () => {
      showTab("quiz-create");
      selectQuestionMethod("lecture-builder");
      document.querySelector(".method-switch").scrollIntoView({ block: "start" });
    };
    el("take-photo").onclick = () => el("lecture-camera").click();
    el("choose-photo").onclick = () => el("lecture-photo").click();
    for (const id of ["lecture-camera", "lecture-photo"]) {
      el(id).onchange = event => {
        const file = event.target.files[0];
        event.target.value = "";
        recognize(file);
      };
    }
    el("cancel-scan").onclick = () => endScan("Scan canceled.");
    notes.addEventListener("input", resetReview);
    el("split-notes").onclick = splitSentences;
    el("choose-blanks").onclick = chooseBlanks;
    el("add-blanks").onclick = addQuestions;
  }

  function clear() {
    closePhoto();
    el("share-lecture").open = false;
    for (const id of ["note-title", "note-course", "note-term"]) el(id).value = "";
    resetReview();
    notes.value = "";
    showScanStep("source", false);
    message.textContent = "";
    selectQuestionMethod("write-question");
    el("phrase-mode").checked = false;
  }

  return { init, clear, prepare };
})();
