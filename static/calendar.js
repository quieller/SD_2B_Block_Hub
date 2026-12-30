// Philippine civil dates are represented as UTC-midnight day numbers. Only convert
// to instants at the input/output boundary. The device time zone never changes a class.
const campus = (() => {
  const DAY = 86400000;
  const offset = 8 * 3600000;
  const key = (ms = Date.now()) => Math.floor((Number(ms) + offset) / DAY);
  const weekday = day => new Date(day * DAY).getUTCDay();
  const minute = (ms = Date.now()) => Math.floor((ms + offset - key(ms) * DAY) / 60000);
  const instant = (day, mins = 0) => new Date(day * DAY - offset + mins * 60000);
  const date = (day, options) => new Date(day * DAY).toLocaleDateString("en-PH", {...options, timeZone:"UTC"});
  const format = (ms, options) => new Date(ms).toLocaleString("en-PH", {...options, timeZone:"Asia/Manila"});
  const token = day => new Date(day * DAY).toISOString().slice(0,10);
  const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

  function parse(raw) {
    if (!raw) return null;
    const s = String(raw).trim().replace(/^due\s+/i,"")
      .replace(/\s*\((?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\)/i,"")
      .replace(/\s+(?:at|@)\s+/i," ").replace(/\s+(?:PHT|PH time)$/i,"");
    const iso = s.match(/^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d{1,2}):(\d\d)(?::(\d\d)(\.\d+)?)?\s*(Z|[+-]\d\d:?\d\d|AM|PM)?)?$/i);
    const human = s.match(/^([a-z]+)\s+(\d{1,2}),?(?:\s+(\d{4}))?(?:\s+(\d{1,2}):(\d\d)\s*(am|pm)?)?$/i);
    if (!iso && !human) return null;
    const year = iso ? +iso[1] : Number(human[3] || token(key()).slice(0,4));
    const month = iso ? +iso[2]-1 : months.indexOf(human[1].slice(0,3).toLowerCase());
    const day = Number(iso ? iso[3] : human[2]);
    const parts = iso || human;
    const suffix = String(iso ? iso[8] || "" : human[6] || "").toUpperCase();
    let hour = Number(parts[4] ?? 23);
    const mins = Number(parts[5] ?? 59);
    const seconds = Number(iso?.[6] ?? (parts[4] ? 0 : 59));
    if (month < 0 || month > 11 || day < 1 || day > new Date(Date.UTC(year,month+1,0)).getUTCDate() ||
        hour > 23 || mins > 59 || seconds > 59) return null;
    if (suffix === "AM" || suffix === "PM") {
      if (!hour || hour > 12) return null;
      hour = hour % 12 + (suffix === "PM" ? 12 : 0);
    } else if (suffix) {
      const ms = Date.parse(s.replace(" ","T"));
      return Number.isFinite(ms) ? new Date(ms) : null;
    }
    return new Date(Date.UTC(year,month,day,hour-8,mins,seconds,Math.floor(Number(iso?.[7] || 0)*1000)));
  }
  return {DAY, key, weekday, minute, instant, date, format, token, parse};
})();

const agenda = (() => {
  const $ = id => document.getElementById(id);
  let view = "timetable", cursor = campus.key(), lastToday = cursor, weekdayMarkup = "";
  const shortDate = day => campus.date(day, {month:"short",day:"numeric"});
  const monday = () => cursor - (campus.weekday(cursor)+6)%7;
  const week = () => Array.from({length:7}, (_,i)=>monday()+i);

  // The class schedule repeats weekly. Only the deadline calendar owns a civil date.
  let selectedWeekday=null, deadlineView="month", scheduleMarkup="", followScroll=false;
  function markDay(day) {
    selectedWeekday=day;
    for (const b of $("weekday-links").children) {
      b.setAttribute("aria-pressed",String(Number(b.dataset.jumpDay)===day));
    }
  }
  function jump(day) {
    const target=$("class-day-"+day);
    if (!target) return;
    followScroll=false;
    markDay(day);
    const picker=$("week-picker");
    const height=getComputedStyle(picker).position==="sticky" ? picker.offsetHeight : 0;
    target.style.scrollMarginTop=(document.querySelector(".topbar").offsetHeight+height+12)+"px";
    target.focus({preventScroll:true});
    target.scrollIntoView({behavior:scrollBehavior(),block:"start"});
    motion.enter(target.querySelector(".day-header"),-8,0);
  }

  function eventIndex(timetable=false) {
    const classes = Array.from({length:7},()=>[]);
    const work = new Map();
    for (const s of timetable ? cache.schedule || [] : []) {
      if (isHiddenCourse(s.course_code)) continue;
      const weekday = DAY_NAMES.indexOf(String(s.day_of_week).toUpperCase().slice(0,3));
      const room = s.room === "OL" ? "Online" : s.room;
      classes[weekday]?.push({
        name:s.course_code, detail:[s.course_name,room,s.professor_name].filter(Boolean).join(" · "),
        time:s.start_time, endTime:s.end_time, room, start:_parseTimeToMinutes(s.start_time),
        end:_parseTimeToMinutes(s.end_time), subject:s.course_code
      });
    }
    for (const task of timetable ? [] : cache.tasks || []) {
      if (task.kind === "announcement" || isHiddenCourse(task.course_code)) continue;
      const due = campus.parse(task.due_at);
      if (!due) continue;
      const day = campus.key(due), start = campus.minute(+due);
      if (!work.has(day)) work.set(day,[]);
      work.get(day).push({name:task.title, detail:getSubjectCode(task.course_code), task, due,
        time:campus.format(due,{hour:"numeric",minute:"2-digit"}),start,end:start+1});
    }
    return day => (timetable ? classes[day] : work.get(day)||[]).sort((a,b)=>a.start-b.start);
  }

  function monthGrid(events, today) {
    const grid = $("month-grid");
    const first = cursor - new Date(cursor*campus.DAY).getUTCDate()+1;
    const count = new Date(nextMonth(first,1)*campus.DAY-1).getUTCDate();
    const parts = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"].map(d=>"<b>"+d+"</b>");
    parts.push("<span></span>".repeat((campus.weekday(first)+6)%7));
    for (let n=1;n<=count;n++) {
      const day=first+n-1, items=events(day);
      const tasks=items.filter(e=>e.task && !completedTaskIds.has(e.task.external_id));

      const label=shortDate(day)+", "+tasks.length+(tasks.length===1?" open deadline":" open deadlines");
      parts.push('<button type="button" data-day="'+day+'" aria-label="'+label+'" aria-pressed="'+
        (day===cursor)+'"'+(day===today?' aria-current="date"':'')+'>'+n+
        '<span aria-hidden="true">'+(tasks.length?'<em class="deadline-marker" aria-hidden="true"></em>':'')+'</span></button>');
    }
    grid.innerHTML=parts.join("")+'<small><em class="deadline-marker" aria-hidden="true"></em> Open deadline &nbsp; · &nbsp; Philippine time</small>';
  }
  function nextMonth(day,n) {
    const stamp = new Date(day*campus.DAY);
    return Date.UTC(stamp.getUTCFullYear(),stamp.getUTCMonth()+n,1)/campus.DAY;
  }
  function row(r) {
    const id = r.task?.external_id;
    const complete = completedTaskIds.has(id);
    const label = r.task ? (complete ? taskLabel(id) : r.due < Date.now() ? "Overdue" : "Due") : "Class";
    const attr = r.task ? 'data-task-link="'+escapeHtml(id)+'"' :
      'data-open-subject="'+escapeHtml(getSubjectCode(r.subject))+'"';
    return '<button type="button" class="event-row" style="--course:'+studio.color(getSubjectCode(r.subject||r.task?.course_code))+'" '+attr+'><span class="event-time">'+escapeHtml(r.time)+
      (r.endTime?'<span class="event-end">'+escapeHtml(r.endTime)+'</span>':"")+
      '<span class="event-kind '+(r.task&&!complete?"open-work":"")+'">'+label+'</span></span>'+
      studio.courseIcon(getSubjectCode(r.subject||r.task?.course_code))+'<span class="event-main"><b>'+copyHtml(r.name)+'</b><small>'+copyHtml(r.detail)+'</small></span>'+
      '<span aria-hidden="true">›</span></button>';
  }
  function deadlines() {
    const now=Date.now();
    const groups=[[],[]];
    for(const t of cache.tasks || []) {
      const due=campus.parse(t.due_at);
      if(!due || t.kind==="announcement" || isHiddenCourse(t.course_code)) continue;
      groups[+due<now?1:0].push({t,due});
    }
    const list=$("deadline-list");
    const expanded=list.querySelector("details")?.open;
    function group(items,past) {
      return items.sort((a,b)=>past?b.due-a.due:a.due-b.due).map(({t,due})=>{
        const id=escapeHtml(t.external_id);
        const code=getSubjectCode(t.course_code);
        const urgent=!completedTaskIds.has(t.external_id) && due-now<campus.DAY;
        const date=campus.format(due,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
        return `<div class="deadline-line">
          <button data-task-link="${id}"><b>${copyHtml(t.title)}</b><small class="${urgent?"urgent":""}">${escapeHtml(code)} · ${date}</small></button>
          <select class="task-state" data-task-state="${id}" aria-label="Personal status for ${escapeHtml(t.title)}">${tracker.options(t.external_id)}</select>
        </div>`;
      }).join("") || '<p class="meta">No '+(past?"past":"upcoming")+' deadlines.</p>';
    }
    list.innerHTML=`<div class="day-heading"><h3>Upcoming</h3><button type="button" data-calendar-jump>Calendar ↓</button></div>
      ${group(groups[0],false)}<details ${expanded?"open":""}><summary>Past · ${groups[1].length}</summary>${group(groups[1],true)}</details>`;
  }
  function render() {
    if (!hasIlearnFeed()) view="timetable";
    const today = campus.key();
    if (cursor === lastToday) cursor=today;
    if (today!==lastToday && selectedWeekday===campus.weekday(lastToday)) selectedWeekday=null;
    lastToday=today;
    const timetable=view==="timetable";
    const fullWeek=timetable || view==="week";
    const days=timetable ? (cache.schedule?.length ? [1,2,3,4,5,6,0] : []) : week();
    const events=eventIndex(timetable);
    const current=timetable ? campus.weekday(today) : today;
    $("deadline-list").hidden=timetable;
    if(!timetable) deadlines();
    $("plan-dates").hidden=timetable;
    $("deadline-tools").hidden=timetable;
    $("week-picker").hidden=!timetable || !days.length;
    if (!timetable) deadlineView=view;
    $("show-deadlines").setAttribute("aria-pressed",String(!timetable));
    $("show-deadlines").classList.toggle("active",!timetable);
    const grid=$("month-grid");
    grid.hidden=view!=="month";
    $("tab-schedule").dataset.period=view;
    if (!timetable) $("plan-date").textContent = view==="month" ? campus.date(cursor,{month:"long",year:"numeric"}) :
      view==="day" ? campus.date(cursor,{month:"short",day:"numeric",year:"numeric"}) :
      shortDate(days[0])+" – "+shortDate(days[6]);
    for (const b of $("tab-schedule").querySelectorAll("[data-view]")) {
      b.setAttribute("aria-pressed",String(b.dataset.view===view));
      b.classList.toggle("active",b.dataset.view===view);
    }
    motion.indicator($("plan-modes"));
    motion.indicator($("deadline-modes"));
    if (!grid.hidden) monthGrid(events,today);
    const links=[];
    const list=(fullWeek?days:[cursor]).map(day=>{
      const rows=events(day);
      if (!rows.length && fullWeek && (!timetable || day===0)) return "";
      const label=timetable ? DAY_LABELS[DAY_NAMES[day]] : campus.date(day,{weekday:"long",month:"short",day:"numeric"});
      if (timetable) {
        const isToday=day===current;
        links.push(`<button type="button" data-jump-day="${day}" aria-label="${label}${isToday?", today":""}"
          ${isToday?'aria-current="date"':""}>${label.slice(0,3)}</button>`);
      }
      return '<section tabindex="-1" id="class-day-'+day+'" class="day-group '+(day===current?"is-today":"")+'"><div class="day-header">'+
        label+(day===current?" · Today":"")+'</div>'+
        (rows.map(row).join("")||(timetable?'<span class="meta">No classes</span>':'<div class="empty-state">No deadlines on this day.</div>'))+'</section>';
    }).join("")||'<div class="empty-state">'+(timetable?'No class times yet. Your block admin can add them under Subjects.':'No deadlines this week.')+'</div>';
    // Keep the focused class row mounted across background refreshes.
    if (list!==scheduleMarkup) {
      $("schedule-list").innerHTML=list;
      scheduleMarkup=list;
    }
    const shortcuts=$("weekday-links");
    const markup=links.join("");
    if (weekdayMarkup!==markup) {
      shortcuts.innerHTML=markup;
      weekdayMarkup=markup;
    }
    if (timetable) {
      const day=selectedWeekday ?? current;
      markDay(day===0 && !events(0).length ? 1 : day);
    }
  }

  // iCalendar lines are limited in octets, not JavaScript characters.
  function fold(line) {
    let bytes=0, result="";
    for (const c of line) {
      const point=c.codePointAt(0);
      const size=point<128?1:point<2048?2:point<65536?3:4;
      if (bytes+size>75) {
        result+="\r\n ";
        bytes=1;
      }
      result+=c;
      bytes+=size;
    }
    return result;
  }
  function exportWeek() {
    const stamp=d=>d.toISOString().replace(/[-:]/g,"").split(".")[0]+"Z";
    const text=v=>String(v).replace(/\\/g,"\\\\").replace(/[\r\n]+/g,"\\n").replace(/[,;]/g,"\\$&");
    const events=eventIndex();
    const lines=["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//2BYTE//Blocks//EN"];
    for (const day of week()) {
      for (const r of events(day)) {
        if (completedTaskIds.has(r.task.external_id)) continue;
        const uid="task-"+encodeURIComponent(r.task.external_id);
        const start=r.due, end=new Date(+start+60000);
        lines.push("BEGIN:VEVENT","UID:"+uid+"@sd2b","DTSTAMP:"+stamp(new Date()),
          "DTSTART:"+stamp(start),"DTEND:"+stamp(end),"SUMMARY:"+text("Due · "+r.name),
          "DESCRIPTION:"+text(r.detail));

        lines.push("BEGIN:VALARM","TRIGGER:-PT60M","ACTION:DISPLAY",
          "DESCRIPTION:"+text(r.name),"END:VALARM","END:VEVENT");
      }
    }
    if (lines.length===3) return toast("No open deadlines this week.");
    lines.push("END:VCALENDAR","");
    const link=document.createElement("a");
    link.href=URL.createObjectURL(new Blob([lines.map(fold).join("\r\n")],{type:"text/calendar;charset=utf-8"}));
    link.download="2BYTE-"+campus.token(monday())+".ics";
    link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  }
  function init() {
    // Follow a manual scroll, leaving a shortcut selection alone during its smooth jump.
    for (const type of ["touchmove","wheel"]) {
      $("tab-schedule").addEventListener(type,()=>{followScroll=true;},{passive:true});
    }
    document.addEventListener("keydown",event=>{
      if (["PageUp","PageDown","ArrowUp","ArrowDown","Home","End"].includes(event.key)) followScroll=true;
    });
    window.addEventListener("scrollend",()=>{followScroll=false;});
    window.addEventListener("scroll",()=>{
      if (!followScroll || currentTab!=="schedule" || view!=="timetable") return;
      const edge=Math.max($("week-picker").getBoundingClientRect().bottom,
        document.querySelector(".topbar").getBoundingClientRect().bottom)+20;
      const group=Array.from($("schedule-list").children).find(item=>item.getBoundingClientRect().bottom>edge);
      if (!group?.id) return;
      const day=Number(group.id.slice("class-day-".length));
      if (selectedWeekday!==day) markDay(day);
    },{passive:true});
    $("deadline-list").onclick=e=>{
      if(e.target.closest("[data-calendar-jump]")) $("deadline-tools").scrollIntoView({behavior:scrollBehavior(),block:"start"});
    };
    $("tab-schedule").addEventListener("click",e=>{
      if(e.target.closest("#show-deadlines,[data-view],#plan-next,#plan-prev")) {
        motion.enter($("schedule-list"));
        if(view!=="timetable") motion.enter($("deadline-list"));
      }
    });
    $("show-deadlines").onclick=()=>{
      if (view!=="timetable") return;
      view=deadlineView;
      render();
    };
    $("weekday-links").onclick=e=>{
      const link=e.target.closest("[data-jump-day]");
      if (link) jump(Number(link.dataset.jumpDay));
    };
    $("tab-schedule").querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>{
      view=b.dataset.view;
      render();
      if (view==="timetable") jump(selectedWeekday);
    });
    for (const [id,n] of [["plan-prev",-1],["plan-next",1]]) $(id).onclick=()=>{
      cursor=view==="month"?nextMonth(cursor,n):cursor+(view==="day"?n:n*7);
      render();
    };
    $("plan-today").onclick=()=>{cursor=campus.key();render();};
    $("plan-export").onclick=exportWeek;
    $("month-grid").onclick=e=>{
      const b=e.target.closest("[data-day]");
      if (!b) return;
      cursor=Number(b.dataset.day);
      render();
      $("month-grid").querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    };
  }
  function open(initialView="timetable") {
    view=initialView;
    followScroll=false;
    if (view==="timetable") selectedWeekday=null;
    else cursor=campus.key();
    render();
  }
  return {init,render,open};
})();
