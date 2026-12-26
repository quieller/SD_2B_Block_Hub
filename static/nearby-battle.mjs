// One host-authoritative match. Guests send answers, never points or player IDs.
// Nothing here is a server attempt, an account credential or a leaderboard submission.
import {describe,checkAccount,requireValid} from "./nearby-data.mjs";

const seconds=20;
const limit=12;
let host=null, upstream=null, localId, clock;
const playerName=()=>String(getCachedUser()?.display_name||"Classmate").trim().slice(0,60);
const player=(id,name,link)=>({id,name,link,points:0,correct_count:0,streak:0,answer:null});
const number=(n,max)=>Number.isInteger(n) && n>=0 && n<=max;
const text=(s,max)=>typeof s==="string" && s.length<=max;

function validate(r) {
  requireValid(["lobby","playing","reveal","finished"].includes(r.status) &&
    text(r.quiz_title,400) && number(r.total_questions,250) && number(r.question_index,250) &&
    number(r.turn,1000000) && number(r.remaining_seconds,seconds) &&
    Array.isArray(r.players) && r.players.length>0 && r.players.length<=limit);
  for(const p of r.players) {
    requireValid(number(p.id,1000000) && text(p.name,60) && number(p.points,1000000) &&
      number(p.correct_count,250) && number(p.streak,250));
  }
  const q=r.current_question;
  if(["playing","reveal"].includes(r.status)) {
    requireValid(q && text(q.prompt,4000) && Array.isArray(q.options) && q.options.length<=6 &&
      q.options.every(o=>text(o,1000)) && text(q.answer,1000) && text(q.explanation,4000));
    q.index=r.question_index;
    q.total=r.total_questions;
  }
  if(r.viewer_answer) requireValid(number(r.viewer_answer.points_earned,200));
}

function present(r) {
  validate(r);
  const previous=arenaRoom;
  r.local=true;
  r.code="local";
  r.is_host=!!host;
  r.question_seconds=seconds;
  r.player_count=r.players.length;
  r.answered_count=r.players.filter(p=>p.answered_current).length;
  r.players=r.players.map(p=>({...p,member_name:p.name,username:null,is_host:p.id===0,
    id:p.id===localId?ownerId:"peer-"+p.id}));
  if(!previous) {
    checkAccount();
    stopArenaPolling();
    closeQuizRunner();
    showTab("quizzes");
    document.querySelector('[data-mode="live"]').click();
    arenaCode=r.code;
    arenaRoom=r;
  } else updateArenaRoom(r);
  // A tick or a classmate answering must not replace a student's half-typed answer.
  const input=document.getElementById("arena-answer");
  if(input && previous?.turn===r.turn && r.status==="playing" && !r.viewer_answer) {
    const timer=document.querySelector("#arena-stage .timer-pill");
    timer.textContent=r.remaining_seconds+"s";
    timer.classList.toggle("urgent",r.remaining_seconds<=5);
    document.querySelector("#arena-stage .battery-fill").style.width=100*r.remaining_seconds/seconds+"%";
  } else renderArenaStage();
}

function broadcast() {
  const h=host;
  if(!h) return;
  const all=[...h.players.values()].sort((a,b)=>b.points-a.points||a.id-b.id);
  if(h.status==="playing" && (Date.now()>=h.ends || all.every(p=>p.answer))) {
    h.status="reveal";
    clearInterval(clock);
  }
  const q=h.quiz.questions[h.index];
  const reveal=h.status==="reveal";
  const snapshot={
    status:h.status,quiz_title:h.quiz.title,total_questions:h.quiz.questions.length,
    question_index:h.index,turn:h.turn,
    remaining_seconds:h.status==="playing"?Math.min(seconds,Math.max(0,Math.ceil((h.ends-Date.now())/1000))):0,
    players:all.map(p=>({id:p.id,name:p.name,points:p.points,correct_count:p.correct_count,
      streak:p.streak,answered_current:!!p.answer})),
    current_question:["reveal","playing"].includes(h.status)?{
      kind:q.kind,prompt:q.prompt,options:q.kind==="identification"?[]:q.options,
      correct_index:reveal?q.correct_index:null,answer:reveal?q.answer:"",explanation:reveal?q.explanation:""
    }:null
  };
  for(const p of all) {
    const view={...snapshot,viewer_answer:p.answer};
    if(p.link) p.link.send({id:p.id,room:view});
    else present(view);
  }
}

export function create(item) {
  requireValid(!arenaRoom && !host && !upstream,"Leave the current room first.");
  const quiz=describe(item);
  requireValid(quiz.questions);
  checkAccount();
  localId=0;
  host={quiz,players:new Map([[0,player(0,playerName())]]),status:"lobby",index:0,turn:0,nextId:1};
  broadcast();
}
export function addGuest(link,ready) {
  const h=host;
  requireValid(h?.status==="lobby" && h.players.size<limit,"This room is full or already playing.");
  let guest;
  const fail=link.fail;
  link.fail=reason=>{
    if (!guest) return fail(reason);
    if(host===h) {
      h.players.delete(guest.id);
      broadcast();
      toast(guest.name+" disconnected.");
    }
  };
  link.message=msg=>{
    checkAccount();
    requireValid(host===h);
    if(!guest) {
      requireValid(h.status==="lobby" && h.players.size<limit && text(msg.name,60) && msg.name.trim());
      guest=player(h.nextId++,msg.name,link);
      h.players.set(guest.id,guest);
      ready();
      broadcast();
    } else if(msg.turn===h.turn) score(guest,msg.choice);
  };
}
export function join(link,ready) {
  requireValid(!arenaRoom && !upstream && !host,"Leave the current room first.");
  link.onopen=()=>link.send({name:playerName()});
  const fail=link.fail;
  link.fail=reason=>{
    if(upstream!==link) return fail(reason);
    leave();
    toast("Disconnected from the host.",true);
  };
  link.message=msg=>{
    checkAccount();
    requireValid(number(msg.id,1000000) && msg.id>0 && msg.room);
    if(!upstream) {
      validate(msg.room);
      requireValid(!arenaRoom && msg.room.status==="lobby");
      upstream=link;
      localId=msg.id;
      ready();
    }
    requireValid(upstream===link && localId===msg.id);
    present(msg.room);
  };
}
function question() {
  const h=host;
  clearInterval(clock);
  for(const p of h.players.values()) p.answer=null;
  h.turn++;
  h.status="playing";
  h.ends=Date.now()+1000*seconds;
  broadcast();
  clock=setInterval(broadcast,1000);
}
export function start() {
  if(!host || !["lobby","finished"].includes(host.status)) return;
  if(host.players.size<2) return toast("Invite a classmate before starting.");
  host.index=0;
  for(const p of host.players.values()) p.points=p.correct_count=p.streak=0;
  question();
}
export function next() {
  if(host?.status!=="reveal") return;
  if(host.index+1===host.quiz.questions.length) {
    host.status="finished";
    broadcast();
  } else {
    host.index++;
    question();
  }
}
function score(p,choice) {
  if(host?.status!=="playing" || !p || p.answer || Date.now()>=host.ends) return;
  const q=host.quiz.questions[host.index];
  const short=q.kind==="identification";
  if(short? !text(choice,500)||!choice.trim() : !number(choice,q.options.length-1)) return;
  const normalize=s=>s.trim().replace(/\s+/g," ").toLowerCase();
  const correct=short?normalize(choice)===normalize(q.answer):choice===q.correct_index;
  const points=correct?100+Math.max(0,Math.min(seconds,Math.ceil((host.ends-Date.now())/1000))):0;
  p.points+=points;
  p.streak=correct?p.streak+1:0;
  if(correct) p.correct_count++;
  p.answer={choice_index:short?-1:choice,is_correct:correct,points_earned:points};
  broadcast();
}
export function answer(choice) {
  if(host) score(host.players.get(0),choice);
  else if(upstream && arenaRoom?.status==="playing" && !arenaRoom.viewer_answer)
    upstream.send({turn:arenaRoom.turn,choice});
}
export function leave() {
  clearInterval(clock);
  if(host) for(const p of host.players.values()) p.link?.stop();
  upstream?.stop();
  host=upstream=null;
  if(arenaRoom?.local) {
    arenaRoom=arenaCode=null;
    renderArenaStage();
  }
}
