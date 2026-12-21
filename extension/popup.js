// popup.js - the assistant's user interface (kept deliberately simple).
// One chat box. Typing a message connects to this tab if needed, then asks the AI.
// All page/AI work happens in background.js; this file only shows state and sends the
// user's choices. Rendering uses createElement + textContent (no innerHTML), so text from
// web pages or from the AI can never become markup.

const $ = (id) => document.getElementById(id);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  kids.flat().forEach((kid) => kid != null && el.append(kid));
  return el;
}

const QUICK = ["Summarize this page", "List the key points", "What can I do on this page?"];
const BUSY = new Set(["reading", "thinking", "executing"]);

let tabId = null;
let tab = null;
let state = null;
let api = null;

// ------------------------------------------------ talking to the background worker
async function call(msg) {
  const r = await chrome.runtime.sendMessage({ ...msg, tabId });
  if (!r) throw new Error("The extension did not answer. Try again.");
  if (r.ok === false) throw new Error(r.error || "Something went wrong.");
  return r;
}

async function act(msg) {
  try { await call(msg); showError(""); } catch (e) { showError(e.message); }
}

function showError(text) {
  $("pageError").hidden = !text;
  $("pageError").textContent = text || "";
}

async function refresh() {
  if (tabId == null) return;
  try {
    const r = await call({ type: "aia:getState" });
    state = r.state;
    api = r.api;
    render();
  } catch (e) { showError(e.message); }
}

// ------------------------------------------------ rendering
function hostOf(url) { try { return new URL(url).host; } catch { return ""; } }

function render() {
  if (!state) return;
  const busy = BUSY.has(state.status);
  const connected = state.connected;

  $("statusText").textContent = state.statusText || "Ready";
  $("dot").className = "dot " + (busy ? "busy" : state.status === "awaiting" ? "awaiting" : state.status === "error" ? "error" : "idle");

  const host = hostOf((tab && tab.url) || state.url);
  $("pageLine").textContent = host ? host + " - " + ((connected && state.title) || (tab && tab.title) || "") : "";
  $("keyBanner").hidden = !(api && !api.configured);
  if (state.error && !connected) showError(state.error);

  // GFG helper (only on GeeksforGeeks pages)
  const kind = connected ? state.gfg.kind : null;
  $("gfgPanel").hidden = !kind;
  $("gfgQuiz").hidden = kind !== "quiz";
  $("gfgProblem").hidden = kind !== "problem";
  $("gfgWatch").checked = !!state.gfg.watching;
  $("gfgAutoFix").checked = !!state.gfg.autoFix;
  for (const id of ["gfgAnalyse", "gfgHintBtn", "gfgPasteBtn"]) $(id).disabled = busy || !!state.pending;

  const qz = (connected && state.quiz) || { count: 0 };
  $("quizPanel").hidden = !(qz.count >= 2);
  $("quizInfo").textContent = qz.running ? "Working: " + qz.done + " of " + qz.total + " done." : qz.count + " multiple-choice questions found on this page.";

  const run = qz.running;
  $("progress").hidden = !(run || (qz.last && qz.done));
  if (!$("progress").hidden) {
    $("progressTitle").textContent = run ? "Working one by one: " + qz.done + " of " + qz.total + " done" : "Finished: " + qz.done + " of " + qz.total;
    $("progressBar").max = Math.max(1, qz.total);
    $("progressBar").value = qz.done;
    $("progressNow").textContent = run ? qz.current : "";
    $("progressLast").textContent = qz.last ? "Last: " + qz.last : "";
  }

  $("taskMode").checked = state.mode === "task";
  renderChat();
  renderPending();
  renderPlan();

  const quick = $("quick");
  quick.replaceChildren();
  if (!busy && !state.pending) {
    quick.append(h("button", {
      text: "Explain this question", title: "Reads the question on screen and explains the answer. Clicks nothing.",
      onclick: () => send("Explain the question that is on screen: say which option is correct and why, and why each other option is wrong. Teach me the idea behind it. Do not click or select anything.", "understand")
    }));
  }
  if (!busy && !state.pending && !state.messages.some((m) => m.role === "user")) {
    QUICK.forEach((q) => quick.append(h("button", { text: q, onclick: () => send(q) })));
  }

  const canType = !busy && !state.pending;
  $("input").disabled = !canType;
  $("sendBtn").disabled = !canType;
  // ONE button: Start when idle, Stop while anything is running
  const running = busy || qz.running || !!state.pending || !!(state.task && state.task.running) || state.gfg.watching;
  const mb = $("mainBtn");
  mb.textContent = running ? "Stop" : "Start";
  mb.className = (running ? "danger" : "primary") + " big";
  $("mainHint").textContent = running ? "" : qz.count >= 2 ? "Answers the questions one by one" : kind === "problem" ? "Writes the code for this problem" : "Reads this page and answers what you typed";
  $("sendBtn").hidden = busy;
}

function renderChat() {
  const chat = $("chat");
  const box = $("scroll"); // the middle area scrolls, not the chat box itself
  const stick = (state.quiz && state.quiz.running) || box.scrollTop + box.clientHeight >= box.scrollHeight - 40; // follow the newest line
  chat.replaceChildren();
  if (!state.messages.length) {
    chat.append(h("div", { class: "empty", text: "Ask a question about this page, or tell me what to do. I'll always ask before clicking or typing anything." }));
  }
  state.messages.forEach((m) => chat.append(h("div", { class: "msg " + m.role, text: m.text })));
  if (stick) box.scrollTop = box.scrollHeight;
}

function renderPending() {
  const p = state.pending;
  $("pending").hidden = !p;
  if (!p) return;
  $("pendingSummary").textContent = p.summary;
  $("pendingWhy").textContent = p.why ? "Why: " + p.why : "";
  const risk = (p.risk && p.risk.level) || "low";
  const r = $("pendingRisk");
  r.className = "risk " + risk;
  r.textContent = risk === "high" ? "Careful: " + p.risk.reason + " Only say yes if you are sure."
    : risk === "medium" ? p.risk.reason : "";
  const code = $("pendingCode");
  code.hidden = p.kind !== "gfg_code";
  code.textContent = p.kind === "gfg_code" ? p.code : "";
  $("approveBtn").dataset.id = p.id;
  $("rejectBtn").dataset.id = p.id;
}

function renderPlan() {
  const t = state.task;
  const show = state.mode === "task" && t && t.steps.length > 0;
  $("plan").hidden = !show;
  if (!show) return;
  const list = $("planSteps");
  list.replaceChildren();
  t.steps.forEach((s) => {
    const label = (s.status === "done" ? "[done] " : s.status === "failed" ? "[failed] " : s.status === "skipped" ? "[skipped] " : "") + s.description;
    list.append(h("li", { class: s.status }, label, s.note ? h("span", { class: "step-note", text: s.note }) : null));
  });
  const hasWork = t.steps.some((s) => s.status === "pending" || s.status === "failed" || s.status === "skipped");
  $("runPlan").hidden = t.running || !hasWork;
  $("replanBtn").hidden = t.running;
  $("runPlan").disabled = !!state.pending || BUSY.has(state.status);
  $("replanBtn").disabled = BUSY.has(state.status);
}

// ------------------------------------------------ user actions
// Every action first makes sure this tab is connected (this is the user's explicit "go").
async function ensureConnected() {
  if (state && state.connected) return true;
  try { await call({ type: "aia:connect" }); showError(""); await refresh(); return !!(state && state.connected); }
  catch (e) { showError(e.message); await refresh(); return false; }
}

async function send(text, mode) {
  const value = (text != null ? text : $("input").value).trim();
  if (!value) return;
  if (!(await ensureConnected())) return;
  $("input").value = "";
  await act({ type: "aia:ask", text: value, mode: mode || ($("taskMode").checked ? "task" : "assist") });
}

$("composer").addEventListener("submit", (e) => { e.preventDefault(); send(); });
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
});

$("mainBtn").onclick = async () => {
  if ($("mainBtn").textContent === "Stop") return act({ type: "aia:stop" });
  if (!(await ensureConnected())) return;
  const qz = (state && state.quiz) || { count: 0 };
  let kind = state && state.gfg && state.gfg.kind;
  if (!kind && qz.count < 1) { // editors on other sites often load late: look again
    try { await call({ type: "aia:connect" }); await refresh(); } catch { /* ignore */ }
    kind = state && state.gfg && state.gfg.kind;
  }
  // one press = analyse, answer, press Next, and repeat (also for pages that show one question at a time)
  if (qz.count >= 1 && !$("input").value.trim()) return act({ type: "quiz:run", from: 0, only: false });
  if (kind === "problem") return act({ type: "gfg:code", hintOnly: false });
  if ($("input").value.trim()) return send();
  $("input").focus();
  showError("Type what you want in the box below, then press Start (or Send).");
};
$("clearBtn").onclick = () => act({ type: "aia:clear" });
$("approveBtn").onclick = (e) => act({ type: "aia:approve", pendingId: e.currentTarget.dataset.id });
$("rejectBtn").onclick = (e) => act({ type: "aia:reject", pendingId: e.currentTarget.dataset.id });
$("runPlan").onclick = () => act({ type: "aia:runTask" });
$("replanBtn").onclick = () => act({ type: "aia:replan" });
// "Don't ask for Next": stored by the browser, read by background.js (default: on)
chrome.storage.local.get({ autoNext: true }).then((v) => { $("autoNext").checked = !!v.autoNext; });
$("autoNext").onchange = (e) => chrome.storage.local.set({ autoNext: e.currentTarget.checked });
$("taskMode").onchange = (e) => act({ type: "aia:setMode", mode: e.currentTarget.checked ? "task" : "assist" });

$("gfgAnalyse").onclick = () => act({ type: "gfg:analyse", autoScroll: false });
$("gfgWatch").onchange = (e) => act({ type: "gfg:watch", on: e.currentTarget.checked, autoScroll: false });
$("gfgAutoCode").onchange = async (e) => {
  const on = e.currentTarget.checked;
  await chrome.storage.local.set({ autoCode: on });
  if (on && (await ensureConnected()) && state.gfg.kind === "problem") await act({ type: "gfg:autocode", force: true }); // do it right now
};
$("gfgAutoFix").onchange = (e) => act({ type: "gfg:setAutoFix", on: e.currentTarget.checked });
$("gfgHintBtn").onclick = () => act({ type: "gfg:code", hintOnly: true });
$("gfgPasteBtn").onclick = async () => {
  const code = $("myCode").value;
  if (!code.trim()) { showError("Paste your code in the box first."); return; }
  await act({ type: "gfg:paste", code });
};

// ------------------------------------------------ settings
async function loadSettings() {
  const r = await call({ type: "aia:getSettings" });
  const s = r.settings;
  $("keyState").textContent = s.hasKey ? "(saved" + (s.remembered ? " on this computer)" : " until Chrome closes)") : "";
  $("remember").checked = s.remembered;
  $("useBackend").checked = s.provider === "backend";
  $("backendUrl").value = s.backendUrl;
  $("tokenState").textContent = s.hasBackendToken ? "(saved)" : "";
  $("advanced").open = s.provider === "backend";
  api = r.api;
  render();
}

async function toggleSettings(forceOpen) {
  const open = forceOpen === true ? true : $("settings").hidden;
  $("settings").hidden = !open;
  if (open) { await loadSettings(); $("settings").scrollIntoView({ block: "nearest" }); }
}
$("settingsBtn").onclick = () => toggleSettings();
$("openSettings").onclick = () => toggleSettings(true);

async function askBackendPermission(url) {
  // Best effort: lets Chrome contact your backend even if it sends no CORS headers.
  try {
    const origins = [new URL(url).origin + "/*"];
    if (!(await chrome.permissions.contains({ origins }))) await chrome.permissions.request({ origins });
  } catch { /* the backend may still work through CORS */ }
}

$("saveSettings").onclick = async () => {
  const backendUrl = $("backendUrl").value.trim();
  const useBackend = $("useBackend").checked;
  const settings = {
    provider: useBackend ? "backend" : "gemini", backendUrl,
    backendToken: $("backendToken").value, geminiKey: $("geminiKey").value, remember: $("remember").checked
  };
  try {
    if (useBackend && backendUrl) await askBackendPermission(backendUrl); // first, while the click is fresh
    await call({ type: "aia:saveSettings", settings });
    $("backendToken").value = "";
    $("geminiKey").value = "";
    $("settingsMsg").textContent = "Saved.";
    await loadSettings();
  } catch (e) { $("settingsMsg").textContent = e.message; }
};

$("forgetKey").onclick = async () => {
  try {
    await call({ type: "aia:saveSettings", settings: { provider: "gemini", clearKey: true } });
    $("settingsMsg").textContent = "Key forgotten.";
    await loadSettings();
  } catch (e) { $("settingsMsg").textContent = e.message; }
};

$("testBtn").onclick = async () => {
  $("settingsMsg").textContent = "Testing...";
  try {
    const r = await call({ type: "aia:testConnection" });
    $("settingsMsg").textContent = "It works (" + r.model + ", " + r.ms + " ms).";
  } catch (e) { $("settingsMsg").textContent = "Failed: " + e.message; }
};

// ------------------------------------------------ start up
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "session" || tabId == null) return;
  const c = changes["tab:" + tabId];
  if (c && c.newValue) { state = c.newValue; render(); }
});

(async () => {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) { showError("No active tab found."); return; }
  tabId = tab.id;
  await refresh();
  // On a GeeksforGeeks page, opening the popup is enough to connect (this only injects the
  // helper scripts; the page is not read until you send a message or press a button).
  if (state && !state.connected && /(^|\.)geeksforgeeks\.org$/.test(hostOf(tab.url))) {
    await ensureConnected();
  }
  // opening a GFG problem: read the description + header and write the code (once per problem)
  const pref = await chrome.storage.local.get("autoCode");
  $("gfgAutoCode").checked = pref.autoCode !== false;
  if (pref.autoCode !== false && state && state.connected && state.gfg.kind === "problem") {
    await act({ type: "gfg:autocode" });
  }
})();
