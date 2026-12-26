// Use the same account, version and offline preferences as the download button.
const notesReader = (() => {
  const $ = id => document.getElementById(id);
  const terms = ["Prelim", "Midterm", "Finals", ""];
  const kind = m => m.pending || m.note_author ? "Note" : (m.file_name?.split(".").pop() || "File").toUpperCase();
  const fileType = m => ["JPEG","JPG","PNG","GIF","WEBP","AVIF"].includes(kind(m)) ? "Image" : kind(m);
  const course = m => getSubjectCode(m.course_code || m.course);
  const title = m => uiText(m.title) || m.file_name || "Untitled note";
  const icon = path => '<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="'+path+'"/></svg>';
  const download = icon("M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4");
  const ready = icon("M4 12l5 5L20 6");
  const bookmark = icon("M6 3h12v18l-6-4-6 4Z");
  const page = icon("M5 3h10l4 4v14H5ZM14 3v5h5M9 12h6M9 16h5");

  function row(m, full) {
    const href = !m.pending && library.path(m);
    const saved = cachedModuleUrls.has(href);
    const format = fileType(m);
    const label = escapeHtml(title(m));
    const details = [!full && course(m), m.term, m.note_author && "@"+m.note_author, format,
      m.size_bytes && formatBytes(m.size_bytes)].filter(Boolean).join(" · ");
    const actions = !href ? "" : `
      <div class="note-actions">
        ${full ? `<button type="button" class="secondary" aria-pressed="${saved}" data-cache-file="${escapeHtml(href)}"
          aria-label="${saved ? "Remove offline copy of" : "Save offline"} ${label}"
          title="${saved ? "Remove offline copy" : "Save offline"}">
          ${saved ? ready : bookmark}<span>${saved ? "Saved" : "Save offline"}</span>
        </button>` : ""}
        <a href="${moduleLink(href)}" data-module="${moduleLink(href)}" aria-label="Download ${label}" title="Download" download>${download}</a>
      </div>`;
    const admin = full && isAdmin && href ? `<div class="note-admin">
      <select aria-label="Term for ${label}" data-term="${escapeHtml(m.id)}">
        ${terms.map(t=>`<option value="${t}" ${t===(m.term||"")?"selected":""}>${t||"Unassigned"}</option>`).join("")}
      </select>
      <button type="button" class="admin-delete-btn" data-admin-delete="module" data-id="${escapeHtml(m.id)}">Delete</button>
    </div>` : "";
    return `<article class="note-row">
      <button type="button" class="read-note" data-read-note="${escapeHtml(m.id)}" aria-haspopup="dialog">
        <span class="note-icon" data-format="${escapeHtml(format)}">${page}</span>
        <span><b>${label}</b><small>${escapeHtml(details)}${m.pending ? " · <strong>Queued for sharing</strong>" : ""}${saved ? ` · <strong class="${full?"offline-mobile":""}">Offline ready</strong>` : ""}</small></span>
      </button>${actions}${admin}
    </article>`;
  }
  function rows(items,full=true) {
    return '<div class="note-group">'+items.map(m=>row(m,full)).join("")+'</div>';
  }
  // The server may acknowledge a shared note before the refreshed library arrives.
  // Keep the preview tied to the visible row for that brief interval.
  const pendingRows = new WeakMap();
  function render() {
    const pending = outbox.notes.map(n=>({...n,course_code:n.course,pending:true}));
    const files = [...pending,...cache.modules].filter(m=>!isHiddenCourse(m.course_code));
    const picker = $("module-course"), selected=picker.value;
    const subjects = [...new Set(files.map(course))].sort();
    picker.replaceChildren(new Option("All subjects",""),...subjects.map(c=>new Option(c,c)));
    if (subjects.includes(selected)) picker.value=selected;
    const term = $("module-term").value;
    const query = $("note-search").value.trim().toLowerCase();
    const names = new Map(buildSubjectsData().map(s=>[s.code,s.name]));
    const matches = files.filter(m=>(!picker.value || picker.value===course(m)) &&
      (!term || (m.term||"Unassigned")===term) &&
      [title(m),m.file_name,m.note_author,course(m),names.get(course(m)),m.term].join(" ").toLowerCase().includes(query));
    $("clear-note-filters").hidden=!(query || term || picker.value);
    $("modules-count").textContent=matches.length+(matches.length===1?" note":" notes");
    $("modules-list").innerHTML=subjects.map(c=>{
      const group=matches.filter(m=>course(m)===c);
      if (!group.length) return "";
      group.sort((a,b)=>terms.indexOf(a.term||"")-terms.indexOf(b.term||"") ||
        title(a).localeCompare(title(b),undefined,{numeric:true,sensitivity:"base"}));
      return `<section class="module-group"><h3>${escapeHtml(c)}${names.get(c) ? " · "+escapeHtml(names.get(c)) : ""}</h3>${rows(group)}</section>`;
    }).join("") || '<div class="empty-state">'+(files.length?"No notes match your filters.":"No notes shared yet.")+'</div>';
    if (pending.length) {
      const byId = new Map(pending.map(m=>[String(m.id),m]));
      for (const button of $("modules-list").querySelectorAll("[data-read-note]")) {
        const note = byId.get(button.dataset.readNote);
        if (note) pendingRows.set(button, note);
      }
    }
  }

  // Read just the document or slide paragraphs. Never insert uploaded markup into the page.
  async function officeText(data) {
    const {unzipSync} = await import("/static/fflate.mjs");
    let remaining = 12 * 1024 * 1024;
    const files = unzipSync(data,{filter(entry) {
      if (!/^(word\/document|ppt\/slides\/slide\d+)\.xml$/.test(entry.name)) return false;
      remaining-=entry.originalSize;
      if (remaining<0) throw Error("File too large");
      return true;
    }});
    const keys=Object.keys(files).sort((a,b)=>a.localeCompare(b,"en",{numeric:true}));
    const result=keys.map((key,i)=>{
      const text=new TextDecoder().decode(files[key]);
      if (/<!DOCTYPE/i.test(text)) throw Error("Unsupported markup");
      const xml=new DOMParser().parseFromString(text,"application/xml");
      const lines=Array.from(xml.getElementsByTagNameNS("*","p"),p=>
        Array.from(p.getElementsByTagNameNS("*","t"),t=>t.textContent).join("")).filter(Boolean);
      if (!lines.length) return "";
      return (key.startsWith("ppt/")?"Slide "+(i+1)+"\n":"")+lines.join("\n");
    }).filter(Boolean).join("\n\n");
    if (!result.trim()) throw Error("No readable text");
    return result;
  }

  let revision=0, resource, pdf, pdfPage=1, rendering;
  let zoom=100;
  function setZoom(value) {
    const content=$("note-content");
    const top=content.scrollTop / Math.max(1,content.scrollHeight);
    zoom=Math.min(300,Math.max(75,value));
    content.style.setProperty("--zoom",zoom+"%");
    $("zoom-reset").textContent=zoom+"%";
    $("zoom-reset").setAttribute("aria-label",zoom+"% · Reset zoom");
    $("note-zoom-out").disabled=zoom===75;
    $("note-zoom").disabled=zoom===300;
    content.scrollTop=top*content.scrollHeight;
    if (zoom<=100) content.scrollLeft=0;
  }
  // Only remember the most recently opened note, and only for this account and revision.
  let reading=null;
  function remember() {
    if (!reading || !ownerId) return;
    try { localStorage.setItem(accountKey("last-note"),JSON.stringify(reading)); } catch {}
  }
  function resume(m) {
    const last=readJson(accountKey("last-note"),null);
    const version=JSON.stringify([m.version,m.updated_at]);
    const same=last?.id===m.id && last.version===version;
    reading={id:m.id,version,page:same ? Number(last.page)||1 : 1,scroll:same ? Number(last.scroll)||0 : 0};
    pdfPage=reading.page;
    remember();
  }
  function release() {
    reading=null;
    revision++;
    if (resource) URL.revokeObjectURL(resource);
    rendering?.cancel();
    pdf?.destroy().catch(()=>{});
    resource=pdf=rendering=null;
    pdfPage=1;
  }
  function showPaging(count=0) {
    $("note-position").textContent=count ? pdfPage+" / "+count : "";
    $("note-previous").hidden=$("note-next").hidden=count<2;
    $("note-previous").disabled=pdfPage<=1;
    $("note-next").disabled=pdfPage>=count;
  }
  async function displayPage(delta=0) {
    const current=++revision;
    rendering?.cancel();
    const content=$("note-content");
    try {
      const doc=await pdf.promise;
      if(current!==revision) return;
      pdfPage=Math.max(1,Math.min(doc.numPages,pdfPage+delta));
      showPaging(doc.numPages);
      const p=await doc.getPage(pdfPage);
      if(current!==revision) return;
      const base=p.getViewport({scale:1});
      const viewport=p.getViewport({scale:Math.min(1800/base.width,Math.sqrt(4000000/(base.width*base.height)))});
      const canvas=document.createElement("canvas");
      canvas.width=viewport.width;
      canvas.height=viewport.height;
      canvas.setAttribute("aria-label","Page "+pdfPage);
      rendering=p.render({canvas,canvasContext:canvas.getContext("2d"),viewport});
      await rendering.promise;
      if(current!==revision) return;
      $("zoom-tools").hidden=false;
      content.replaceChildren(canvas);
      content.scrollTop=0;
      content.scrollLeft=0;
      if (reading) { reading.page=pdfPage; remember(); }
      p.cleanup();
    } catch {
      if(current===revision) content.textContent="This page couldn’t be displayed. Download the PDF to open it on your device.";
    }
  }
  async function open(m) {
    if (!m) return;
    release();
    const current=revision;
    const dialog=$("note-reader"), content=$("note-content"), link=$("note-download");
    $("share-note").onclick=()=>window.nearby.shareNote(m);
    const format=fileType(m);
    const url=m.pending || m.nearby ? "" : library.path(m);
    $("note-heading").textContent=title(m);
    $("note-info").textContent=[course(m),m.term,format,m.note_author && "@"+m.note_author].filter(Boolean).join(" · ");
    link.hidden=!url;
    link.href=url || "#";
    if (url) link.dataset.module=url;
    else delete link.dataset.module;
    showPaging();
    $("zoom-tools").hidden=true;
    setZoom(100);
    content.textContent="Opening notes…";
    dialog.showModal();
    content.scrollTop=0;
    if (m.pending) { $("zoom-tools").hidden=false; content.textContent=m.text; return; }
    if (!["Note","TXT","MD","CSV","JSON","JAVA","PY","JS","CSS","HTML","SQL","Image","PDF","DOCX","PPTX"].includes(format)) {
      content.textContent="Download this file to open it on your device.";
      return;
    }
    try {
      const response=m.nearby ? new Response(m.data) : await library.read(url);
      if (current!==revision) return;
      if (!m.nearby) resume(m);
      if (format==="Image") {
        const blob=await response.blob();
        if (current!==revision) return;
        const img=new Image();
        img.alt=title(m);
        resource=URL.createObjectURL(blob);
        img.onload=()=>{ if (current===revision) $("zoom-tools").hidden=false; };
        img.onerror=()=>{ if (current===revision) content.textContent="Image unavailable. Try downloading this file."; };
        img.src=resource;
        content.replaceChildren(img);
      } else if (format==="PDF") {
        const [lib,bytes]=await Promise.all([import("/static/pdf.min.mjs"),response.arrayBuffer()]);
        if (current!==revision) return;
        lib.GlobalWorkerOptions.workerSrc="/static/pdf.worker.min.mjs";
        pdf=lib.getDocument({data:new Uint8Array(bytes),useWasm:false,isEvalSupported:false});
        await displayPage();
      } else {
        const text=["DOCX","PPTX"].includes(format)
          ? await officeText(new Uint8Array(await response.arrayBuffer())) : await response.text();
        if (current===revision) {
          $("zoom-tools").hidden=false;
          content.textContent=text || "This note is empty.";
          content.scrollTop=reading?.scroll||0;
        }
      }
    } catch {
      if (current===revision) content.textContent=navigator.onLine || cachedModuleUrls.has(url)
        ? "Preview unavailable. Download the file to open it on your device."
        : "This note isn’t saved on this device. Reconnect to read it.";
    }
  }
  function init() {
    $("note-search").oninput=renderModules;
    $("clear-note-filters").onclick=()=>{
      $("module-course").value=$("module-term").value=$("note-search").value="";
      renderModules();
      $("note-search").focus();
    };
    document.addEventListener("click",e=>{
      const row=e.target.closest("[data-read-note]");
      if (row) {
        const id=row.dataset.readNote;
        open(pendingRows.get(row) || cache.modules.find(m=>String(m.id)===id));
      }
      const save=e.target.closest("[data-cache-file]");
      if (save) library.toggle(save.dataset.cacheFile);
    });
    $("note-zoom").onclick=()=>setZoom(zoom+25);
    $("note-zoom-out").onclick=()=>setZoom(zoom-25);
    $("zoom-reset").onclick=()=>setZoom(100);
    $("note-previous").onclick=()=>displayPage(-1);
    $("note-next").onclick=()=>displayPage(1);
    const dialog=$("note-reader");
    $("note-content").addEventListener("scroll",()=>{
      if (reading && dialog.open && !pdf) reading.scroll=$("note-content").scrollTop;
    },{passive:true});
    window.addEventListener("pagehide",remember);
    $("note-close").onclick=()=>dialog.close();
    dialog.onclick=e=>{if(e.target===dialog) dialog.close();};
    dialog.onclose=()=>{
      if (dialog.open) return;
      remember();
      release();
      studio.refreshShortcut();
      $("note-content").replaceChildren();
      $("share-note").onclick=null;
      delete $("note-download").dataset.module;
    };
  }
  return {init,render,rows,open};
})();
