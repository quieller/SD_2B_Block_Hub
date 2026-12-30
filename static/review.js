// The existing account-scoped mistake map is the only source of truth.
// Each answer affects its source question, including during mixed offline runs.
const reviewDeck = (() => {
  const deck=document.getElementById("review-deck");
  let groups=new Map();
  function render(quizzes=getAvailableQuizzes(), missed=_loadJsonMap(MISSED_QS_KEY)) {
    groups=new Map();
    for(const quiz of quizzes) {
      const questions=missed[quiz.id];
      if(!Array.isArray(questions) || !questions.length || isHiddenCourse(quiz.course_code)) continue;
      const code=quizCourseLabel(getQuizFolderCode(quiz.course_code));
      for(const question of questions) {
        const answer=question.answer??question.correct_answer??question.options?.[question.correct_index];
        if(answer==null) continue;
        if(!groups.has(code)) groups.set(code,[]);
        groups.get(code).push({...question,answer,sourceQuiz:quiz.id});
      }
    }
    deck.hidden=!groups.size;
    deck.innerHTML='<h3>Needs review</h3>'+Array.from(groups,([code,items])=>
      '<button type="button" data-review="'+escapeHtml(code)+'">'+studio.courseIcon(code)+
      '<b>'+escapeHtml(code)+'</b><small>'+items.length+(items.length===1?' question':' questions')+'</small><span aria-hidden="true">›</span></button>'
    ).join("");
  }
  function record(question,correct) {
    const id=question.sourceQuiz || activeQuiz.id;
    if (!id || !ownerId || getCachedUser()?.id!==ownerId) return;
    const previous=getMissedQuestions(id);
    const rest=previous.filter(item=>question.id!=null?item.id!==question.id:item.prompt!==question.prompt);
    if(correct && previous.length===rest.length) return;
    if(!correct) rest.push({...question,sourceQuiz:id});
    saveMissedQuestions(id,rest);
  }
  deck.addEventListener("click",event=>{
    const code=event.target.closest("[data-review]")?.dataset.review;
    if(!groups.has(code)) return;
    activeQuiz={course_code:code,title:code+" · Needs review",questions:groups.get(code).slice()};
    beginSoloRun(true);
  });
  return {render,record};
})();
