// Use the same appearance as the student's main window.
let theme;
try { theme = localStorage.getItem("sd2b_theme"); } catch {}
const dark = theme ? theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
document.documentElement.dataset.theme = dark ? "dark" : "light";
document.querySelector('meta[name="theme-color"]').content = dark ? "#121314" : "#ffffff";

// A notification opens this authenticated page, never a Play Store listing.
const openMeet = document.getElementById("open-meet");
const manual = new URL(location.href);
manual.hash = "manual";
openMeet.href = "intent://" + openMeet.href.slice(8) +
  "#Intent;scheme=https;package=com.google.android.apps.tachyon;S.browser_fallback_url=" +
  encodeURIComponent(manual.href) + ";end";

document.getElementById("copy-meet").onclick = async function () {
  const code = document.querySelector("code");
  try {
    await navigator.clipboard.writeText(code.textContent);
    this.textContent = "Copied";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    this.textContent = "Long press to copy";
  }
};

// Try immediately. If Android requires a tap, the same intent is a real link.
// Do not relaunch when returning from Meet or following Chrome's fallback.
if (location.hash !== "#manual") {
  history.replaceState(null, "", manual.href);
  location.replace(openMeet.href);
}
