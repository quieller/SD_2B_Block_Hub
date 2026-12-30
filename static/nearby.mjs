import qrcode from "./qr-code.mjs";
import {collector,codesFor,checkAccount,requireValid,makeQuiz,makeNote,quizFromLibrary,
  serialize,decodePacket,describe,listItems,saveItem,getItem,removeItem} from "./nearby-data.mjs";
import {Link,isLink,signal} from "./nearby-link.mjs";
import * as battle from "./nearby-battle.mjs";

const $=id=>document.getElementById(id);
const dialog=$("nearby-dialog"), view=$("nearby-view"), actions=$("nearby-actions"), status=$("nearby-status");
let step=0,media=null,interval=null,pending=null;
const current=id=>dialog.open && step===id;
function cleanup() {
  ++step;
  clearInterval(interval);
  media?.getTracks().forEach(track=>track.stop());
  media=null;
}
function dismiss() {
  cleanup();
  pending?.stop();
  pending=null;
  view.replaceChildren();
  actions.replaceChildren();
  dialog.close();
}
function screen(title,help="",label="Offline sharing") {
  cleanup();
  $("nearby-title").textContent=title;
  $("nearby-help").textContent=help;
  $("nearby-kicker").textContent="2BYTE · "+label;
  view.replaceChildren();
  actions.replaceChildren();
  status.textContent="";
  if(!dialog.open) dialog.showModal();
  $("nearby-title").focus({preventScroll:true});
  dialog.scrollTop=0;
  return step;
}
function button(parent,title,run,primary=false) {
  const el=document.createElement("button");
  el.type="button";
  el.textContent=title;
  if(!primary) el.className="secondary";
  el.onclick=run;
  parent.append(el);
  return el;
}
function action(title,run,primary=false) { return button(actions,title,run,primary); }
function fail(reason,retry) {
  pending?.stop();
  pending=null;
  screen("Couldn’t connect",reason);
  if(retry) action("Try again",retry,true);
  action("Close",dismiss);
}
async function load(title,work,done) {
  const id=screen(title,"Preparing your offline copy…");
  try {
    checkAccount();
    const value=await work();
    if(current(id)) await done(value);
  } catch(e) {
    if(!current(id)) return;
    screen("Couldn’t open this item",e.message);
    action("Close",dismiss);
  }
}
function renderCode(code) {
  requireValid(code.length<=2500,"Too many network addresses. Disconnect unused networks and retry.");
  const qr=qrcode(0,code.length>800?"L":"M");
  qr.addData(code,"Byte");
  qr.make();
  const n=qr.getModuleCount(), size=(n+8)*6;
  const canvas=document.createElement("canvas");
  canvas.width=canvas.height=size;
  canvas.setAttribute("role","img");
  canvas.setAttribute("aria-label","Scan this 2BYTE QR code");
  const ctx=canvas.getContext("2d");
  ctx.fillStyle="white";
  ctx.fillRect(0,0,size,size);
  ctx.fillStyle="black";
  for(let y=0;y<n;y++) for(let x=0;x<n;x++) if(qr.isDark(y,x)) ctx.fillRect((x+4)*6,(y+4)*6,6,6);
  view.replaceChildren(canvas);
}
async function share(item) {
  const meta=describe(item);
  const id=step;
  const codes=await codesFor(item);
  if(!current(id)) return;
  if(!codes.length) return pairHost("file",item);
  screen(meta.title,"On the other device, open Scan QR in Practice or Notes. "+
    (codes.length>1?"Keep the camera steady until all parts are captured.":"No connection needed."));
  let index=0;
  const draw=()=>{
    renderCode(codes[index]);
    status.textContent=codes.length>1 ? "Part "+(index+1)+" of "+codes.length : meta.detail+" · Anyone who scans can save a copy.";
  };
  draw();
  if(codes.length>1) {
    const advance=()=>{ index=(index+1)%codes.length;draw(); };
    const play=()=>{interval=setInterval(advance,1350);};
    const toggle=action("Pause",()=>{
      if(interval) { clearInterval(interval); interval=null; toggle.textContent="Play"; }
      else { play();toggle.textContent="Pause"; }
    });
    action("Next part",()=>{if(interval) toggle.click(); advance();});
    if(matchMedia("(prefers-reduced-motion: reduce)").matches) {
      interval=null;
      toggle.textContent="Play";
    } else play();
    action("Use hotspot instead",()=>pairHost("file",item));
  } else action("Done",dismiss,true);
  if(meta.kind==="quiz") action("Host offline",()=>hostItem(item));
}
const shareQuiz=id=>load("Share quiz",()=>quizFromLibrary(id),share);
const shareNote=m=>load("Share note",()=>makeNote(m.personal?{...m,pending:true}:m),share);
const draft=()=>makeQuiz($("quiz-title").value.trim()||"Untitled draft",$("quiz-course").value,draftQuestions);
const hostQuiz=id=>load("Host offline",()=>quizFromLibrary(id),hostItem);
function hostItem(item) {
  battle.create(item);
  dismiss();
}
function openItem(item,savedId) {
  const meta=describe(item);
  dismiss();
  if(meta.kind==="note") {
    showTab("modules");
    $("module-course").value=$("module-term").value=$("note-search").value="";
    renderModules();
    notesReader.open(notebook.items().find(m=>m.id==="qr-"+savedId)||meta.note);
  } else {
    showTab("quizzes");
    document.querySelector('[data-mode="solo"]').click();
    activeQuiz={title:meta.title,questions:meta.questions};
    beginSoloRun(true);
  }
}
// Keep the downloaded answers in IndexedDB, outside the server sync/outbox.
let downloads=[], shelfVersion=0;
function library(quizzes) {
  const result=[...quizzes];
  for (const copy of downloads) {
    if (copy.block!==cache.ilearn_block?.id || isHiddenCourse(copy.course_code)) continue;
    // Reuse the official entry (and server grading) only for the same questions.
    const index=quizzes.findIndex(q=>!outbox.quizzes.some(p=>p.id===q.id) && q.title===copy.title && q.course_code===copy.course_code &&
      q.questions.length===copy.questions.length && q.questions.every((question,i)=>{
        const card=copy.questions[i];
        return question.prompt===card.prompt && (question.kind==="identification"
          ? card.kind==="identification" : JSON.stringify(question.options)===JSON.stringify(card.options));
      }));
    if(index<0) result.push(copy);
    else {
      const q=quizzes[index];
      result[index]={...q,downloadId:copy.downloadId,downloadCards:copy.questions.map((c,i)=>({...c,id:q.questions[i].id}))};
    }
  }
  return result;
}
function selectCopy(id) {
  const quiz=getAvailableQuizzes().find(q=>q.downloadId===id);
  requireValid(quiz,"Open this quiz in the block where you saved it.");
  $("solo-quiz-select").value=$("arena-quiz-select").value=quiz.id;
  studio.describe();
  updateArenaQuizPickerTrigger();
  return quiz.id;
}
function preview(item) {
  const {title,kind,course,detail}=describe(item);
  const id=screen("Save this "+kind+"?",kind==="quiz"
    ?"Save to Practice and Flashcards. Hosting online shares questions with the room. Private copies don’t earn XP."
    :"This copy stays on your device, separate from class posts and rankings.");
  const name=document.createElement("strong"), info=document.createElement("p");
  name.textContent=title;
  info.textContent=course+" · "+detail;
  view.append(name,info);
  let saving=false;
  async function save(mode) {
    if(saving) return;
    saving=true;
    try {
      const savedId=await saveItem(item);
      await shelves();
      if(!current(id)) return;
      if(kind==="note") return openItem(item,savedId);
      const quizId=selectCopy(savedId);
      if(mode==="play") return openItem(item,savedId);
      dismiss();
      if(mode==="host") return createArenaRoom(quizId);
      showTab("quizzes");
      document.querySelector('[data-mode="solo"]').click();
      toast("Quiz saved offline.");
    } catch {
      if(current(id)) {status.textContent="Couldn’t save. Check free storage and try again.";saving=false;}
    }
  }
  action("Save and "+(kind==="note"?"read":"practice"),()=>save("play"),true);
  if(kind==="quiz") {
    action("Save and host",()=>save("host"));
    action("Save to quizzes",()=>save("library"));
  }
  action("Cancel",dismiss);
}
async function shelves() {
  if(!ownerId || getCachedUser()?.id!==ownerId) return;
  const version=++shelfVersion,block=cache.ilearn_block?.id;
  const labels=await listItems();
  const shelf=$("nearby-quizzes");
  const entries=labels.filter(e=>e.kind==="quiz" && (!e.block || e.block===block) && !isHiddenCourse(e.course)).sort((a,b)=>b.at-a.at);
  const copies=await Promise.all(entries.map(async label=>{
    const item=await getItem(label.id);
    if (!item) return null;
    const meta=describe(item);
    const id="qr-"+label.id;
    const questions=meta.questions.map((q,i)=>({...q,id:id+"-"+i,correct_answer:q.answer}));
    return {id,block,title:meta.title,course_code:meta.course,created_by:"From classmates",questions,
      downloadId:label.id,downloadCards:questions,localCopy:true};
  }));
  if(version!==shelfVersion || ownerId!==getCachedUser()?.id || block!==cache.ilearn_block?.id) return;
  const changed=downloads.length || copies.length;
  downloads=copies.filter(Boolean);
  if (changed) {
    renderQuizzes();
    renderSubjects();
  }
  shelf.hidden=!entries.length;
  const details=document.createElement("details");
  details.open=shelf.querySelector("details")?.open??true;
  const title=document.createElement("summary");
  title.textContent="From classmates · "+entries.length;
  details.append(title);
  for(const label of entries) {
    const row=document.createElement("div");
    row.className="nearby-row";
    const use=done=>load("Opening copy",()=>getItem(label.id),done);
    const open=button(row,label.title,()=>use(openItem));
    open.className="nearby-open";
    const subtitle=document.createElement("small");
    subtitle.textContent=label.course+" · "+label.detail;
    open.append(subtitle);
    const more=button(row,"Options",()=>{
      screen(label.title,label.course+" · "+label.detail,"From classmates");
      action("Host live",()=>{const id=selectCopy(label.id);dismiss();createArenaRoom(id);});
      action("Flashcards",()=>{const id=selectCopy(label.id);dismiss();openFlashcards(id);});
      action("Share by QR",()=>use(share),true);
      action("Host offline",()=>use(hostItem));
      action("Remove copy",()=>{
        screen("Remove this copy?",label.title+" will be removed from this device.");
        action("Remove",async()=>{
          try {await removeItem(label.id);await shelves();dismiss();}
          catch {status.textContent="Couldn’t remove this copy.";}
        },true);
        action("Cancel",dismiss);
      });
    });
    more.setAttribute("aria-label","Options for "+label.title);
    details.append(row);
  }
  shelf.replaceChildren(details);

  await notebook.ready;
  const files=[];
  for(const label of labels.filter(e=>e.kind==="note")) {
    // Older transfers only recorded the extension in the display label.
    const ext=label.type||label.detail.split(" ")[0].toLowerCase();
    const ref={id:"qr-"+label.id,importId:label.id,title:label.title,course_code:label.course,
      file_name:"shared."+ext,updated:label.at};
    if(ext==="txt") {
      try {
        const file=await readFile(ref);
        const text=new TextDecoder("utf-8",{fatal:true}).decode(file.data);
        if(text.trim() && text.length<=250000 && file.title.length<=140) {
          await notebook.acceptText(label,text);
          await removeItem(label.id).catch(()=>{});
          continue;
        }
      } catch { /* Keep the original if conversion or local storage failed. */ }
    }
    files.push(ref);
  }
  notebook.setFiles(files);
}
async function readFile(ref) {
  const meta=describe(await getItem(ref.importId));
  requireValid(meta.kind==="note");
  return {...ref,...meta.note};
}
async function removeFile(ref) {
  await removeItem(ref.importId);
  await shelves();
}

// Camera frames and uploaded screenshots stay in this tab.
let decoder;
function loadDecoder() {
  if(!decoder) decoder=new Promise((resolve,reject)=>{
    const script=document.createElement("script");
    script.src="/static/jsQR.js";
    script.onload=()=>resolve(window.jsQR);
    script.onerror=()=>{decoder=null; reject(Error("Reopen 2BYTE online once to install the offline scanner."));};
    document.head.append(script);
  });
  return decoder;
}
function scan(expected="item") {
  const reply=expected==="reply",room=expected==="battle";
  const id=screen(reply?"Scan their reply":room?"Scan the host’s QR":"Scan QR",
    reply?"Point your camera at the reply on your classmate’s screen.":
    room?"Join the host’s hotspot first. Your display name will appear in the room.":
    "Point your camera at a 2BYTE quiz, note or file code.",room?"Hotspot room":"Offline sharing");
  const collect=collector();
  const video=document.createElement("video");
  video.muted=true;
  video.playsInline=true;
  video.hidden=true;
  view.append(video);
  const capture=document.createElement("canvas");
  const ctx=capture.getContext("2d",{willReadFrequently:true});
  let busy=false,last="";
  async function read(source,width,height,upload=false) {
    if(!width || !current(id)) return;
    if(busy) { if(upload) status.textContent="Still reading. Choose the image again."; return; }
    busy=true;
    try {
      const decode=await loadDecoder();
      if(!current(id)) return;
      const scale=Math.min(1,1350/Math.max(width,height));
      capture.width=Math.floor(width*scale);
      capture.height=Math.floor(height*scale);
      ctx.drawImage(source,0,0,capture.width,capture.height);
      const pixels=ctx.getImageData(0,0,capture.width,capture.height);
      const code=decode(pixels.data,pixels.width,pixels.height,{inversionAttempts:"dontInvert"})?.data;
      if(!code) {
        if(upload) status.textContent="No QR found. Choose a clear image of the whole code.";
        return;
      }
      if(code===last && !upload) return;
      last=code;
      if(reply) {
        const result=await signal(code,"reply",pending.key);
        if(current(id)) await finishPair(result);
      } else if(isLink(code)) {
        const invite=await signal(code,"invite");
        requireValid((invite.mode==="battle")===room,room?"Scan a room invite.":"Choose Live battle → Hotspot → Join by QR.");
        if(current(id)) await pairGuest(invite);
      } else {
        requireValid(!room,"Use the QR shown by the host under Add player.");
        const result=await collect(code);
        if(!current(id)) return;
        if(result.item) preview(result.item);
        else status.textContent=result.progress;
      }
    } catch(e) {
      if(current(id)) status.textContent=e.message||"Try a clearer code.";
    } finally {busy=false;}
  }
  const file=document.createElement("input");
  file.type="file";
  file.accept="image/*";
  file.hidden=true;
  file.onchange=async()=>{
    const f=file.files[0];
    file.value="";
    if(!f) return;
    try {
      requireValid(f.size<20*1024*1024);
      const image=await createImageBitmap(f);
      await read(image,image.width,image.height,true);
      image.close();
    } catch { if(current(id)) status.textContent="Choose a QR image under 20 MB."; }
  };
  view.append(file);
  action("Choose QR image",()=>file.click());
  action("Restart scan",()=>scan(expected));
  async function camera() {
    status.textContent="Starting camera…";
    try {
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:1280}},audio:false});
      if(!current(id)) {stream.getTracks().forEach(t=>t.stop());return;}
      media=stream;
      video.srcObject=stream;
      video.hidden=false;
      await video.play();
      if(!current(id)) return;
      status.textContent="Keep the whole code in view.";
      interval=setInterval(()=>read(video,video.videoWidth,video.videoHeight),180);
    } catch {
      if(!current(id)) return;
      video.hidden=true;
      status.textContent="Allow camera access in your browser or choose a QR image.";
    }
  }
  camera();
}

// One handshake per classmate. Once paired, battle owns the channel until Leave.
function attach(mode,retry) {
  const link=new Link(mode,reason=>{if(pending===link) fail(reason,retry);});
  pending=link;
  return link;
}
function paired() {
  pending=null;
  dismiss();
}
function transferProgress(fraction) {
  status.textContent="Transferring · "+Math.round(100*fraction)+"%";
}
async function pairHost(mode,item) {
  const room=mode==="battle", retry=()=>pairHost(mode,item);
  const id=screen(room?"Add a player":"Share over hotspot",
    "Connect both devices to the same hotspot or Wi-Fi. Creating invitation…");
  try {
    checkAccount();
    const link=attach(mode,retry);
    if(room) battle.addGuest(link,paired);
    else {
      const data=serialize(item);
      link.onopen=()=>link.sendFile(data,transferProgress);
      link.message=msg=>{
        requireValid(msg.received===true);
        link.stop();
        pending=null;
        screen("Transfer complete","Your classmate can now save their copy.");
        action("Done",dismiss,true);
      };
    }
    const code=await link.invite();
    if(!current(id)) return;
    $("nearby-help").textContent=(room?"":"This item needs a local transfer. ")+"Connect to the same hotspot or Wi-Fi. Ask your classmate to open "+
      (room?"Live battle → Hotspot → Join by QR":"Scan QR in Notes or Practice")+" and scan this code.";
    renderCode(code);
    status.textContent=room?"Invite one player at a time.":describe(item).title;
    action("Scan their reply",()=>scan("reply"),true);
  } catch(e) { if(current(id)) fail(e.message,retry); }
}
async function pairGuest(invite) {
  const room=invite.mode==="battle";
  const id=screen("Show your reply","Preparing your connection…");
  const retry=()=>scan(room?"battle":"item");
  try {
    checkAccount();
    const link=attach(invite.mode,retry);
    if(room) battle.join(link,paired);
    else {
      link.onopen=()=>screen("Receiving file","Keep both screens open until the transfer finishes.");
      link.receiveFile(transferProgress,raw=>{
        const item=decodePacket(raw);
        preview(item);
        pending=null;
        setTimeout(()=>link.stop(),1800);
      });
    }
    const code=await link.reply(invite);
    if(!current(id)) return;
    $("nearby-help").textContent="Have your classmate tap Scan their reply and point their camera here.";
    renderCode(code);
    status.textContent="Keep this screen open until you connect.";
  } catch(e) { if(current(id)) fail(e.message,retry); }
}
async function finishPair(reply) {
  const link=pending;
  screen("Connecting","Keep both screens open. Allow local network access if prompted.");
  try { await link.connect(reply); }
  catch { if(pending===link) fail("Couldn’t pair these devices. Create a new invitation."); }
}
function lobby(r) {
  return '<div class="nearby-lobby"><strong>Hotspot room</strong>'+
    '<p>Keep 2BYTE open on the same Wi-Fi. Scores stay in the room.</p>'+
    (r.is_host && r.player_count<12?'<button id="invite-nearby" type="button">Add player by QR</button>':'')+'</div>';
}
function shutdown() {
  downloads=[];
  shelfVersion++;
  dismiss();
  battle.leave();
  $("nearby-quizzes").replaceChildren();
}
// A phone may report online on Wi-Fi without internet. Always offer both modes.
function transport(local) {
  document.querySelector(".arena-hub").classList.toggle("is-nearby",local);
  $("room-online").setAttribute("aria-pressed",String(!local));
  $("room-hotspot").setAttribute("aria-pressed",String(local));
  $("room-hint").textContent=local
    ?"Turn on a phone hotspot. Everyone joins the same Wi-Fi, even without internet."
    :"Host a quiz or enter a room code.";
  if(local && !planner.hasDeck($("arena-quiz-select").value)) {
    const saved=getAvailableQuizzes().find(q=>planner.hasDeck(q.id));
    if(saved) {
      $("arena-quiz-select").value=saved.id;
      updateArenaQuizPickerTrigger();
    }
  }
}
$("room-online").onclick=()=>transport(false);
$("room-hotspot").onclick=()=>transport(true);
window.addEventListener("offline",()=>transport(true));
document.querySelector('[data-mode="live"]').addEventListener("click",()=>{
  if(!navigator.onLine || syncFailed) transport(true);
});
transport(!navigator.onLine);
window.nearby={battle,lobby,shareNote,hostQuiz,shutdown,readFile,removeFile,library};
let scope;
function refreshScope() {
  const next=JSON.stringify([cache.ilearn_block?.id,cache.subjects?.map(s=>s.code)]);
  if(next===scope) return;
  scope=next;
  shelves().catch(()=>{});
}
window.nearby.refreshScope=refreshScope;
dialog.oncancel=e=>{e.preventDefault();dismiss();};
$("nearby-close").onclick=dismiss;
$("share-quiz").onclick=()=>shareQuiz($("solo-quiz-select").value);
$("share-draft").onclick=()=>load("Share draft",draft,share);
$("host-nearby").onclick=()=>hostQuiz($("arena-quiz-select").value);
$("join-nearby").onclick=()=>scan("battle");
document.addEventListener("click",e=>{
  if(e.target.closest("#invite-nearby")) pairHost("battle");
  if(e.target.closest("[data-qr-scan]")) scan();
  const row=e.target.closest("[data-share-quiz]");
  if(row) shareQuiz(row.dataset.shareQuiz);
});
window.addEventListener("pagehide",()=>{ dismiss(); battle.leave(); });
refreshScope();
