const notebook = (() => {
  const $=id=>document.getElementById(id);
  let attachments=[], entries=[], database, original=null, draft=null;
  let publicNote=false, targetBlock=null;
  function audience(shared) {
    publicNote=shared;
    $("writer-public").setAttribute("aria-pressed",String(shared));
    $("writer-private").setAttribute("aria-pressed",String(!shared));
    $("writer-destination").textContent=shared ? "Visible to "+cache.ilearn_block.name : "Only on this device";
    $("writer-save").textContent=shared ? "Share note" : "Save";
    $("finish-note").textContent=shared ? "Share with "+cache.ilearn_block.name : "Save private note";
    $("writer-course").options[0].textContent=shared ? "Choose subject" : "Personal";
    $("writer-course").options[0].disabled=shared;
    notesReader.describeField($("writer-course"));
  }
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
    $("writer-public").onclick=()=>{
      if (targetBlock!==cache.ilearn_block?.id) return;
      audience(true);
      update();
    };
    $("writer-private").onclick=()=>{audience(false);update();};
    $("writer-delete").onclick=remove;
    $("writer-preview").onclick=()=>preview(!$("writer-body").hidden);
    $("writer-body").onkeydown=e=>{
      if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="b") {e.preventDefault();format("**");}
    };
    $("writer-form").onkeydown=e=>{
      if (e.key==="Enter" && e.target===$("writer-title")) {
        e.preventDefault();
        $("writer-body").focus();
      }
      if ((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==="s") {
        e.preventDefault();
        // A keyboard save must never publish a draft by accident.
        if (publicNote) {
          clearTimeout(timer);
          keepDraft();
        } else $("writer-form").requestSubmit();
      }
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
      term:$("writer-term").value,text:$("writer-body").value,
      shareBlock:publicNote?targetBlock:null};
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
      if (revision===version && $("writer-message").textContent==="Saving draft…") $("writer-message").textContent="Draft saved on device";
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
    const subjects=buildSubjectsData();
    targetBlock=cache.ilearn_block?.id;
    const canShare=!!targetBlock && subjects.length>0;
    const selected=data?.course_code??$("module-course").value;
    const course=$("writer-course"), term=$("writer-term");
    course.replaceChildren(new Option("Personal",""),...subjects.map(s=>new Option(s.code,s.code)));
    course.value=subjects.some(s=>s.code===selected)?selected:!data && subjects.length===1?subjects[0].code:"";
    term.value=data?.term??$("module-term").value;
    if (term.selectedIndex<0) term.value="";
    // Existing notes, QR imports and drafts from older versions stay private.
    $("writer-audience").hidden=!!original || !canShare;
    audience(!original && canShare && (!data || data.shareBlock===targetBlock));
    notesReader.describeField(term);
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
  async function share(note) {
    const fail=message=>{$("writer-message").textContent=message;};
    if (!canUse() || !targetBlock || targetBlock!==cache.ilearn_block?.id)
      return fail("Your block changed. Keep this as a private draft.");
    const course=note.course_code;
    if (!course || !cache.subjects.some(s=>s.code===course)) {
      $("writer-course-btn").focus();
      return fail("Choose a subject before sharing.");
    }
    const text=note.text.trim(), title=note.title, term=note.term;
    if (text.length>50000 || text.includes("\0")) return fail("Share up to 50,000 characters or save privately.");
    const prior=outbox.notes.find(n=>n.block_id===targetBlock && n.course===course &&
      n.term===term && n.title===title && n.text===text);
    if (!prior && outbox.notes.length>=20) return fail("Sync your queued notes before sharing another.");
    const item=prior || {id:makeId(),title,course,term,text,block_id:targetBlock};
    if (!prior) {
      outbox.notes.push(item);
      // Persist the upload before retiring the private draft, including offline.
      if (!saveLocal() && !queueStored) {
        outbox.notes.pop();
        return fail("Couldn’t queue this note. Check storage or save privately.");
      }
    }
    clearTimeout(timer);
    revision++;
    $("writer-save").disabled=true;
    $("writer-form").inert=true;
    try {
      await transact(store=>store.delete([ownerId,"draft"]));
      draft=null;
      $("new-note").textContent="+ New note";
    } catch { toast("Note queued. Its local draft could not be cleared.",true); }
    finally {
      $("writer-form").inert=false;
      $("writer-save").disabled=false;
    }
    $("writer").close();
    $("module-course").value=course;
    $("module-term").value=term;
    $("note-search").value="";
    renderModules();
    updateStatus();
    await syncNow();
    if (canUse() && item.block_id===cache.ilearn_block?.id)
      toast(outbox.notes.some(n=>n.id===item.id)?"Queued for your block. Will share on sync.":"Shared with your block.");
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
    if ($("writer-save").disabled) return;
    const note=fields();
    if(!note.text.trim()) {preview(false);$("writer-message").textContent="Type or paste your notes first.";return;}
    note.title=note.title.trim()||note.text.trim().split("\n")[0].replace(/^#+ /,"").slice(0,90)||"Untitled";
    if (publicNote) return share(note);
    commit(note);
  }
  function remove() {
    if(confirm(original?"Delete this personal note from this device?":"Discard this draft?")) commit(null);
  }
  return {init,open,items,paint,acceptText,setFiles,ready};
})();
