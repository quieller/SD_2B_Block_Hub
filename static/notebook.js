const notebook = (() => {
  const $=id=>document.getElementById(id);
  let attachments=[], entries=[], database, original=null, draft=null;
  const canUse=()=>ownerId && getCachedUser()?.id===ownerId;
  function transact(action) {
    return new Promise((resolve,reject)=>{
      if(!canUse() || !database) return reject(Error("Storage unavailable"));
      const tx=database.transaction("notes","readwrite");
      const request=action(tx.objectStore("notes"));
      tx.oncomplete=()=>resolve(request?.result);
      tx.onabort=()=>reject(tx.error);
    });
  }
  function items() {
    return canUse()?[...entries,...attachments].sort((a,b)=>b.updated-a.updated):[];
  }
  function setFiles(files) {
    attachments=files;
    renderModules();
  }
  // Use the transfer fingerprint as a stable ID. A repeated scan never replaces an edit.
  async function acceptText(label,text) {
    const id="qr-"+label.id;
    const note={id,personal:true,owner:ownerId,title:label.title,text,term:"",
      course_code:label.course==="General"?"":getSubjectCode(label.course),updated:label.at};
    await transact(store=>{
      const found=store.get([ownerId,id]);
      found.onsuccess=()=>{ if(!found.result) store.put(note,[ownerId,id]); };
    });
    const saved=await transact(store=>store.get([ownerId,id]));
    if(!saved) throw Error("Missing saved note");
    entries=[saved,...entries.filter(n=>n.id!==id)];
    return saved;
  }
  let resolveReady;
  const ready=new Promise(resolve=>{resolveReady=resolve;});
  function init() { start().finally(resolveReady); }
  async function start() {
    $("new-note").onclick=()=>open();
    $("writer-close").onclick=close;
    $("finish-note").onclick=()=>{
      $("draft-exit").close();
      $("writer-form").requestSubmit();
    };
    $("keep-note").onclick=async()=>{
      clearTimeout(timer);
      $("keep-note").disabled=true;
      const saved=await keepDraft();
      $("keep-note").disabled=false;
      $("draft-exit").close();
      if(saved) $("writer").close();
    };
    $("writer").oncancel=e=>{e.preventDefault();close();};
    $("writer-form").onsubmit=save;
    $("writer-delete").onclick=remove;
    $("writer-preview").onclick=()=>preview(!$("writer-body").hidden);
    $("writer-body").onkeydown=e=>{
      if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="b") {e.preventDefault();format("**");}
    };
    $("writer-form").onkeydown=e=>{
      if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="s"){e.preventDefault();$("writer-form").requestSubmit();}
    };
    for(const btn of document.querySelectorAll("[data-format-note]")) {
      btn.onclick=()=>format(btn.dataset.formatNote);
    }
    $("writer-form").oninput=update;
    document.addEventListener("visibilitychange",()=>{
      if (document.hidden && $("writer").open) {
        clearTimeout(timer);
        keepDraft();
      }
    });
    if(!canUse()) return;
    try {
      database=await new Promise((resolve,reject)=>{
        const request=indexedDB.open("2byte-notebook",1);
        request.onupgradeneeded=()=>request.result.createObjectStore("notes").createIndex("owner","owner");
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      });
      const all=await transact(store=>store.index("owner").getAll(ownerId));
      draft=all.find(n=>n.id==="draft");
      entries=all.filter(n=>n.id!=="draft").sort((a,b)=>b.updated-a.updated);
      $("new-note").textContent=draft?"Resume note":"+ New note";
      renderModules();
    } catch { toast("Personal notes unavailable. Check browser storage.",true); }
  }
  function fields() {
    return {title:$("writer-title").value,course_code:$("writer-course").value,
      term:$("writer-term").value,text:$("writer-body").value};
  }
  let initial="",timer,revision=0;
  function update() {
    const count=$("writer-body").value.match(/\S+/g)?.length||0;
    $("writer-count").textContent=count+" word"+(count===1?"":"s")+" · "+Math.max(1,Math.ceil(count/200))+" min read";
    clearTimeout(timer);
    revision++;
    if (JSON.stringify(fields())!==initial || draft) {
      $("writer-message").textContent="Saving draft…";
      timer=setTimeout(keepDraft,450);
    } else $("writer-message").textContent="";
  }
  async function keepDraft() {
    if(!$("writer").open || $("writer-save").disabled) return;
    const data=fields();
    if(JSON.stringify(data)===initial && !draft) return;
    const version=revision;
    const next={...data,id:"draft",owner:ownerId,editing:original?.id};
    try {
      await transact(store=>store.put(next,[ownerId,"draft"]));
      draft=next;
      $("new-note").textContent="Resume note";
      if (revision===version) $("writer-message").textContent="Draft saved on device";
      return true;
    } catch {
      if (revision===version) $("writer-message").textContent="Draft couldn’t be kept. Check free space.";
      return false;
    }
  }
  function open(note) {
    if(!canUse()||!database) return toast("Storage isn't ready. Try again.",true);
    if(note && draft && draft.editing!==note.id && !confirm("Discard the unfinished draft and edit this note?")) return;
    if(note && draft && draft.editing!==note.id) {
      draft=null;
      transact(store=>store.delete([ownerId,"draft"])).catch(()=>{});
      $("new-note").textContent="+ New note";
    }
    $("note-reader").close();
    original=note||entries.find(n=>n.id===draft?.editing);
    const data=draft||original;
    $("writer-course").replaceChildren(new Option("Personal",""),...buildSubjectsData().map(s=>new Option(s.code,s.code)));
    $("writer-course").value=data?.course_code??$("module-course").value;
    $("writer-term").value=data?.term??$("module-term").value;
    $("writer-title").value=data?.title||"";
    $("writer-body").value=data?.text||"";
    $("writer-heading").textContent=original?"Edit note":"New note";
    $("writer-delete").hidden=!data;
    $("writer-delete").textContent=original?"Delete note":"Discard draft";
    initial=JSON.stringify(fields());
    preview(false);
    update();
    clearTimeout(timer);
    $("writer-message").textContent=draft?"Draft restored":"";
    $("writer").showModal();
    $("writer-content").scrollTop=0;
    $(data?"writer-body":"writer-title").focus();
  }
  function close() {
    if($("writer-save").disabled) return;
    clearTimeout(timer);
    if(JSON.stringify(fields())!==initial) return $("draft-exit").showModal();
    $("writer").close();
  }
  function preview(show) {
    $("writer-body").hidden=$("writer-tools").hidden=show;
    $("writer-page").hidden=!show;
    $("writer-preview").textContent=show?"Write":"Preview";
    if(show) paint($("writer-page"),$("writer-body").value||"Your note will appear here.");
    else if($("writer").open) $("writer-body").focus();
  }
  function format(mark) {
    const area=$("writer-body");
    const a=area.selectionStart,b=area.selectionEnd;
    const block=mark==="#"||mark==="-";
    const start=block?area.value.lastIndexOf("\n",a-1)+1:a;
    const chosen=area.value.slice(start,b);
    const prefix=block?mark+" ":mark;
    const value=chosen||(block?(mark==="#"?"Heading":"List item"):"text");
    area.focus();
    area.setRangeText(prefix+value+(block?"":mark),start,b,"end");
    area.setSelectionRange(start+prefix.length,start+prefix.length+value.length);
    update();
  }
  // Only construct known elements. Pasted markup always stays literal text.
  function paint(target,value) {
    const paper=document.createElement("div");
    paper.className="note-paper";
    let list;
    for(const line of value.split("\n")) {
      const bullet=/^- /.test(line), heading=/^#{1,3} /.test(line);
      if(!bullet) list=null;
      if(bullet&&!list) {list=document.createElement("ul");paper.append(list);}
      const el=document.createElement(heading?"h3":bullet?"li":"p");
      const text=line.replace(/^(?:#{1,3}|-) /,"");
      for(const part of text.split(/(\*\*[^*]+\*\*|==[^=]+==)/g)) {
        if(part.length>4 && (part.startsWith("**")&&part.endsWith("**") || part.startsWith("==")&&part.endsWith("=="))) {
          const tag=document.createElement(part.startsWith("*")?"strong":"mark");
          tag.textContent=part.slice(2,-2);
          el.append(tag);
        } else el.append(part);
      }
      (list||paper).append(el);
    }
    target.replaceChildren(paper);
  }
  async function commit(note) {
    if ($("writer-save").disabled) return;
    clearTimeout(timer);
    revision++;
    $("writer-content").inert=true;
    $("writer-save").disabled=true;
    try {
      const id=original?.id||makeId();
      const entry=note && {...note,id,owner:ownerId,updated:Date.now(),personal:true};
      await transact(store=>{
        store.delete([ownerId,"draft"]);
        if(entry) store.put(entry,[ownerId,id]);
        else if(original) store.delete([ownerId,id]);
      });
      draft=null;
      entries=entries.filter(n=>n.id!==id);
      if(entry) entries.unshift(entry);
      $("new-note").textContent="+ New note";
      $("writer").close();
      renderModules();
      if(entry) notesReader.open(entry);
    } catch { $("writer-message").textContent="Couldn’t save changes. Check free space and try again."; }
    finally { $("writer-save").disabled=false; $("writer-content").inert=false; }
  }
  function save(e) {
    e.preventDefault();
    const note=fields();
    if(!note.text.trim()) {preview(false);$("writer-message").textContent="Type or paste your notes first.";return;}
    note.title=note.title.trim()||note.text.trim().split("\n")[0].replace(/^#+ /,"").slice(0,90)||"Untitled";
    commit(note);
  }
  function remove() {
    if(confirm(original?"Delete this personal note from this device?":"Discard this draft?")) commit(null);
  }
  return {init,open,items,paint,acceptText,setFiles,ready};
})();
