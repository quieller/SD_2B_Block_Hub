// Only the selected material goes on the wire. No session, course links or attempts.
import {zlibSync} from "./fflate.mjs";

export const MAX_PACKET = 12 * 1024 * 1024;
const MAX_FILE = 8 * 1024 * 1024;
const MAX_QR = 128 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8",{fatal:true});
const validText = (s,n) => typeof s==="string" && s.length<=n && s.trim().length>0;
export function requireValid(ok, reason="Not a valid 2BYTE code.") {
  if (!ok) throw Error(reason);
}
export function checkAccount() {
  requireValid(ownerId && getCachedUser()?.id===ownerId,"Reopen 2BYTE and sign in first.");
}
function base64(bytes) {
  let s="";
  for(let i=0;i<bytes.length;i+=16384) s+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return btoa(s);
}
function bytes(str) {
  return Uint8Array.from(atob(str),c=>c.charCodeAt(0));
}
export function pack(value) {
  return base64(zlibSync(encoder.encode(JSON.stringify(value))));
}
export async function unpack(text,max=MAX_QR) {
  requireValid(text.length<=12000);
  const stream=new Blob([bytes(text)]).stream().pipeThrough(new DecompressionStream("deflate"));
  const reader=stream.getReader();
  const out=new Uint8Array(max);
  let offset=0;
  while(true) {
    const {value,done}=await reader.read();
    if (done) break;
    if (offset+value.length>max) {
      await reader.cancel();
      throw Error("This code is too large.");
    }
    out.set(value,offset);
    offset+=value.length;
  }
  return JSON.parse(decoder.decode(out.subarray(0,offset)));
}

export function makeQuiz(title,course,questions) {
  return [1,"quiz",title,course||"General",questions.map(q=>[
    q.prompt,q.kind==="identification" ? (q.answer ?? q.correct_answer ?? q.options?.[0]) : q.options,
    q.kind==="identification" ? -1 : q.correct_index,q.explanation||""
  ])];
}
export async function quizFromLibrary(id) {
  const q=getAvailableQuizzes().find(item=>item.id===id);
  requireValid(q,"Choose a quiz first.");
  if (outbox.quizzes.some(x=>x.id===q.id)) return makeQuiz(q.title,q.course_code,q.questions);
  let cards=planner.savedCards(q);
  if (!cards.length && navigator.onLine) {
    try {
      const res=await fetch("/api/quizzes/"+encodeURIComponent(id)+"/flashcards",
        {signal:AbortSignal.timeout(9000)});
      if (res.ok) {
        const data=await res.json();
        if(data.quiz_id===id && data.cards?.length) {
          cards=data.cards;
          planner.keepDeck(q,cards);
          renderQuizzes();
        }
      }
    } catch { /* An isolated hotspot can report online. */ }
  }
  requireValid(cards.length,"Answers aren’t saved. Open Study flashcards once online, or choose a saved quiz.");
  return makeQuiz(q.title,q.course_code,cards.map(c=>({...c,kind:q.questions.find(x=>x.id===c.id)?.kind||c.kind})));
}

const formats = new Set(["txt","md","csv","json","java","py","js","css","html","sql","pdf","docx","pptx",
  "png","jpg","jpeg","gif","webp","avif"]);
export async function makeNote(m) {
  if (m.nearby) return m.nearby;
  const ext=m.pending || m.note_author ? "txt" : m.file_name?.split(".").pop()?.toLowerCase();
  requireValid(formats.has(ext),"Share a text note, document or image supported by the reader.");
  requireValid(!(m.size_bytes>MAX_FILE),"Choose a file under 8 MB.");
  const data=m.pending ? encoder.encode(m.text) : new Uint8Array(await (await library.read(library.path(m))).arrayBuffer());
  requireValid(data.length<=MAX_FILE,"Choose a file under 8 MB.");
  return [1,ext,m.title||m.file_name||"Note",m.course_code||m.course||"General",base64(data)];
}
export function decodePacket(raw) {
  requireValid(raw.byteLength<=MAX_PACKET);
  return JSON.parse(decoder.decode(raw));
}
export const serialize = item => encoder.encode(JSON.stringify(item));
export function describe(item) {
  requireValid(Array.isArray(item) && item.length===5);
  const [v,type,title,course,body]=item;
  requireValid(v===1 && validText(title,400) && validText(course,200) && !isHiddenCourse(course));
  if (type==="quiz") {
    requireValid(Array.isArray(body) && body.length && body.length<=250,"Choose a quiz with 1–250 questions.");
    const questions=body.map(row=>{
      requireValid(Array.isArray(row) && row.length===4);
      const [prompt,values,idx,explanation]=row;
      const short=idx===-1;
      requireValid(validText(prompt,4000) && typeof explanation==="string" && explanation.length<=4000);
      requireValid(short ? validText(values,500) :
        Array.isArray(values) && values.length>=2 && values.length<=6 &&
        values.every(o=>validText(o,1000)) && Number.isInteger(idx) && idx>=0 && idx<values.length);
      return {prompt,options:short?[values]:values,correct_index:short?0:idx,
        kind:short?"identification":"multiple_choice",answer:short?values:values[idx],explanation};
    });
    return {title,course,questions,kind:"quiz",detail:questions.length+" question"+(questions.length===1?"":"s")};
  }
  requireValid(formats.has(type) && validText(body,Math.ceil(MAX_FILE/3)*4));
  const data=bytes(body);
  requireValid(data.length<=MAX_FILE);
  return {title,course,kind:"note",detail:type.toUpperCase()+" · "+formatBytes(data.length),
    note:{title,course_code:course,file_name:"shared."+type,nearby:item,data}};
}

export async function codesFor(item) {
  const raw=serialize(item);
  requireValid(raw.length<=MAX_PACKET,"This item is too large to share.");
  if (raw.length>MAX_QR) return [];
  const text=pack(item);
  const chunks=text.length<=740?[text]:text.match(/.{1,430}/g);
  if (chunks.length>16) return [];
  const id=await fingerprint(raw);
  return chunks.map((part,i)=>["2B1",id,i,chunks.length,part].join(":"));
}

async function fingerprint(raw) {
  const hash=new Uint8Array(await crypto.subtle.digest("SHA-256",raw));
  return Array.from(hash.slice(0,12),b=>b.toString(16).padStart(2,"0")).join("");
}
export function collector() {
  let token,parts;
  return async code=>{
    const match=/^2B1:([a-f0-9]{24}):(\d{1,2}):(\d{1,2}):([A-Za-z0-9+/=]{1,740})$/.exec(code);
    requireValid(match,"Scan a quiz, note or invitation from 2BYTE.");
    const [,id,pos,n,chunk]=match;
    requireValid(+n>0 && +n<=16 && +pos<+n);
    if(!parts) { token=id; parts=Array(+n).fill(""); }
    requireValid(token===id && parts.length===+n,"Finish this code or restart scanning to switch.");
    parts[+pos]=chunk;
    const count=parts.filter(Boolean).length;
    if (count<parts.length) return {progress:count+" of "+n+" captured. Keep scanning."};
    const item=await unpack(parts.join(""));
    requireValid(await fingerprint(serialize(item))===token,"Incomplete QR. Please scan again.");
    return {item};
  };
}

// Private imports live outside the sync state. Store small labels separately from file bytes.
let dbPromise;
async function db() {
  if (!dbPromise) dbPromise=new Promise((resolve,reject)=>{
    const req=indexedDB.open("2byte-nearby",1);
    req.onupgradeneeded=()=>{
      req.result.createObjectStore("items");
      req.result.createObjectStore("labels").createIndex("owner","owner");
    };
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
  return dbPromise;
}
async function transact(mode,operation) {
  const database=await db();
  checkAccount();
  return new Promise((resolve,reject)=>{
    const tx=database.transaction(["labels","items"],mode);
    const req=operation(tx.objectStore("labels"),tx.objectStore("items"));
    tx.oncomplete=()=>resolve(req?.result);
    tx.onabort=()=>reject(tx.error);
  });
}
export const listItems=()=>transact("readonly",labels=>labels.index("owner").getAll(ownerId));
export const getItem=id=>transact("readonly",(_,items)=>items.get([ownerId,id]));
export async function saveItem(item) {
  const {title,kind,course,detail}=describe(item);
  const id=await fingerprint(serialize(item));
  await transact("readwrite",(labels,items)=>{
    labels.put({id,owner:ownerId,block:cache.ilearn_block?.id,title,kind,course,detail,type:item[1],at:Date.now()},[ownerId,id]);
    items.put(item,[ownerId,id]);
  });
  return id;
}
export const removeItem=id=>transact("readwrite",(labels,items)=>{
  labels.delete([ownerId,id]);
  items.delete([ownerId,id]);
});
