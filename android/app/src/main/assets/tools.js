function sizePane() {
  if (innerHeight>0) document.documentElement.style.setProperty("--pane-height",innerHeight+"px");
}
sizePane();
window.addEventListener("resize",sizePane);
// Routes are supplied by the native screen, never an incoming URL.
document.addEventListener("DOMContentLoaded", async () => {
  await notebook.ready;
  const [tool,...args]=window.androidTools.route.split(":");
  const arg=args.join(":");
  if (tool==="modules" || tool==="notes") {
    showTab("modules");
    if (arg) {
      renderModules();
      const course=document.getElementById("module-course");
      course.value=arg;
      course.dispatchEvent(new Event("change"));
    }
  } else if (tool==="subject") openSubject(arg);
  else if (tool==="calendar") showTab("schedule","month");
  else if (tool==="inbox") {
    showTab("home");
    document.getElementById("inbox-toggle").click();
  } else if (tool==="profile" || tool==="quiz-create") showTab(tool);
  else {
    showTab("quizzes");
    const mode=tool==="live" || tool==="rank" ? tool : "solo";
    document.querySelector('[data-mode="'+mode+'"]').click();
    if(tool==="scan") document.querySelector("#tab-quizzes [data-qr-scan]").click();
    if(tool==="share") {
      document.getElementById("solo-quiz-select").value=arg;
      document.getElementById("share-quiz").click();
    }
  }
});
window.dismissToolOverlay=()=>{
  const dialog=Array.from(document.querySelectorAll("dialog[open]")).at(-1);
  if(dialog) {
    if(dialog.id==="writer") document.getElementById("writer-close").click();
    else if(dialog.id==="nearby-dialog") document.getElementById("nearby-close").click();
    else dialog.close();
    return true;
  }
  return false;
};
