// background.js - service worker: extension lifecycle, message routing, per-tab state,
// and the "propose -> user confirms -> execute" loop.
//
// Rules this file enforces:
//   * Nothing is injected into a page until the user clicks "Read this page" (connect).
//   * Only extension pages (the popup) may approve / reject / start anything. A web page
//     cannot message this worker, and a content script may only send "gfg:ask".
//   * AI output is never executed. Actions are validated (ai-service.sanitizeAction),
//     previewed from the REAL element, confirmed by the user, then re-validated in the
//     page (action-controller.js).
//   * Per-tab state lives in chrome.storage.session (memory only, cleared on browser exit).
//     Only the active tab the user connected is ever touched; no other tabs, no history.

import * as AI from "./modules/ai-service.js";

const EXT_URL = chrome.runtime.getURL("");
const MAX_MESSAGES = 40;
const PAGE_FILES = [
  "modules/element-detector.js",
  "modules/page-reader.js",
  "modules/action-controller.js",
  "modules/overlay.js",
  "modules/gfg-adapter.js",
  "modules/quiz-adapter.js",
  "content.js"
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (s, n) => String(s == null ? "" : s).slice(0, n);
const KEY = (tabId) => "tab:" + tabId;

function safeUrl(u) {
  try {
    const x = new URL(u);
    return x.origin + x.pathname;
  } catch {
    return "";
  }
}
const isGfgProblem = (u) => { try { const x = new URL(u); return /(^|\.)geeksforgeeks\.org$/.test(x.hostname) && x.pathname.startsWith("/problems/"); } catch { return false; } };

// ---------------------------------------------------------------- settings

async function getSettings() {
  const local = await chrome.storage.local.get(["provider", "backendUrl", "backendToken", "geminiKeyLocal"]);
  const sess = await chrome.storage.session.get(["geminiKey"]);
  return {
    provider: local.provider === "backend" ? "backend" : "gemini",
    backendUrl: local.backendUrl || "",
    backendToken: local.backendToken || "",
    geminiKey: sess.geminiKey || local.geminiKeyLocal || "",
    remembered: !!local.geminiKeyLocal
  };
}

// Never return secrets to the popup; only whether they exist.
async function publicSettings() {
  const s = await getSettings();
  return {
    provider: s.provider, backendUrl: s.backendUrl, hasBackendToken: !!s.backendToken,
    hasKey: !!s.geminiKey, remembered: s.remembered
  };
}

function normaliseBackendUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new Error("That backend address is not a valid URL."); }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
    throw new Error("The backend must use https:// (plain http:// is only allowed for localhost).");
  }
  return u.origin + u.pathname.replace(/\/+$/, "");
}

async function saveSettings(p) {
  const patch = { provider: p.provider === "backend" ? "backend" : "gemini" };
  if (typeof p.backendUrl === "string") patch.backendUrl = p.backendUrl.trim() ? normaliseBackendUrl(p.backendUrl) : "";
  if (typeof p.backendToken === "string" && p.backendToken.trim()) patch.backendToken = p.backendToken.trim();
  await chrome.storage.local.set(patch);
  if (p.clearBackendToken) await chrome.storage.local.remove("backendToken");

  if (p.clearKey) {
    await chrome.storage.session.remove("geminiKey");
    await chrome.storage.local.remove("geminiKeyLocal");
  } else if (typeof p.geminiKey === "string" && p.geminiKey.trim()) {
    const key = p.geminiKey.trim();
    await chrome.storage.session.set({ geminiKey: key });
    if (p.remember) await chrome.storage.local.set({ geminiKeyLocal: key });
    else await chrome.storage.local.remove("geminiKeyLocal");
  } else if (p.remember === false) {
    await chrome.storage.local.remove("geminiKeyLocal"); // stop remembering, keep session copy
  }
  return publicSettings();
}

async function apiStatus() {
  const s = await getSettings();
  if (s.provider === "backend") {
    return s.backendUrl
      ? { configured: true, provider: "backend", label: "Backend: " + new URL(s.backendUrl).host }
      : { configured: false, provider: "backend", label: "Backend: not set" };
  }
  return s.geminiKey
    ? { configured: true, provider: "gemini", label: "Gemini (direct key)" }
    : { configured: false, provider: "gemini", label: "No API key" };
}

// Older versions kept the key in chrome.storage.local under "geminiKey". Move it to the
// "remembered key" slot so existing users keep working.
async function migrate() {
  const old = await chrome.storage.local.get(["geminiKey"]);
  if (old.geminiKey) {
    await chrome.storage.local.set({ geminiKeyLocal: old.geminiKey });
    await chrome.storage.local.remove("geminiKey");
  }
}
chrome.runtime.onInstalled.addListener(() => { migrate(); });

// ---------------------------------------------------------------- per-tab state

function defaultState(tabId) {
  return {
    tabId, url: "", title: "", connected: false, mode: "understand",
    status: "idle", statusText: "Ready", error: null, runId: 0,
    messages: [], pending: null, queue: [], task: null,
    gfg: { kind: null, watching: false, autoScroll: false, autoFix: false, fixAttempts: 0 },
    quiz: { count: 0, running: false, done: 0, total: 0, current: "", last: "" }
  };
}

const locks = new Map();
/** Serialise read-modify-write of one tab's state. fn may be async; it must not call update() again. */
function update(tabId, fn) {
  const prev = locks.get(tabId) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    const raw = await chrome.storage.session.get(KEY(tabId));
    const st = raw[KEY(tabId)] || defaultState(tabId);
    const result = await fn(st);
    st.messages = st.messages.slice(-MAX_MESSAGES);
    await chrome.storage.session.set({ [KEY(tabId)]: st });
    syncBadge(tabId, st);
    return result;
  });
  locks.set(tabId, next);
  return next;
}

async function peek(tabId) {
  const raw = await chrome.storage.session.get(KEY(tabId));
  return raw[KEY(tabId)] || defaultState(tabId);
}

function addMsg(st, role, text) {
  const last = st.messages[st.messages.length - 1];
  if (role === "system" && last && last.role === "system" && last.text === text) return;
  st.messages.push({ role, text: clip(text, 8000), ts: Date.now() });
}

function setStatus(st, status, text) {
  st.status = status;
  st.statusText = text;
}

function syncBadge(tabId, st) {
  const waiting = !!st.pending;
  chrome.action.setBadgeText({ tabId, text: waiting ? "!" : "" }).catch(() => {});
  if (waiting) chrome.action.setBadgeBackgroundColor({ tabId, color: "#d97706" }).catch(() => {});
}

const controllers = new Map();
function newController(tabId) {
  const old = controllers.get(tabId);
  if (old) old.abort();
  const c = new AbortController();
  controllers.set(tabId, c);
  return c;
}
function abortTab(tabId) {
  const c = controllers.get(tabId);
  if (c) c.abort();
  controllers.delete(tabId);
}

// ---------------------------------------------------------------- talking to the page

async function toTab(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    throw new Error('Cannot reach the page. Click "Read this page" again (reload the tab if that fails).');
  }
}

function checkSupported(url) {
  if (!url) return { ok: true }; // unknown until Chrome grants access; injection will tell us
  let u;
  try { u = new URL(url); } catch { return { ok: false, reason: "This tab has no readable address." }; }
  if (!/^https?:$/.test(u.protocol)) {
    return { ok: false, reason: "Chrome does not allow extensions on " + u.protocol + " pages (chrome://, file://, the new-tab page and similar). Open a normal http(s) website." };
  }
  if (u.hostname === "chromewebstore.google.com" || (u.hostname === "chrome.google.com" && u.pathname.startsWith("/webstore"))) {
    return { ok: false, reason: "Chrome blocks extensions on the Chrome Web Store." };
  }
  return { ok: true };
}

/** After a click that may load a new page: wait for it, then make sure our scripts are in it. */
async function afterNavigation(tabId) {
  await sleep(900); // let the page start loading
  for (let i = 0; i < 80; i++) {
    let t;
    try { t = await chrome.tabs.get(tabId); } catch { throw new Error("That tab no longer exists."); }
    if (t.status === "complete") break;
    await sleep(250);
  }
  await sleep(500);
  let alive = false;
  try { const r = await chrome.tabs.sendMessage(tabId, { type: "aia:ping" }); alive = !!(r && r.ok); } catch { /* new page, not injected yet */ }
  if (!alive) {
    await chrome.scripting.executeScript({ target: { tabId }, func: () => { delete globalThis.AIA; delete globalThis.__AIA_CONTENT__; } });
    await chrome.scripting.executeScript({ target: { tabId }, files: PAGE_FILES });
  }
}

async function connect(tabId) {
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch { throw new Error("That tab no longer exists."); }
  const sup = checkSupported(tab.url);
  if (!sup.ok) {
    await update(tabId, (st) => { st.connected = false; st.error = sup.reason; setStatus(st, "error", "Unsupported page"); });
    return { ok: false, error: sup.reason };
  }

  let alive = false;
  try { const r = await chrome.tabs.sendMessage(tabId, { type: "aia:ping" }); alive = !!(r && r.ok); } catch { /* not injected yet */ }
  if (!alive) {
    try {
      // clear leftovers from an older copy of the extension, then inject the modules
      await chrome.scripting.executeScript({ target: { tabId }, func: () => { delete globalThis.AIA; delete globalThis.__AIA_CONTENT__; } });
      await chrome.scripting.executeScript({ target: { tabId }, files: PAGE_FILES });
    } catch {
      const msg = "Chrome did not give this extension access to the page. Close and reopen the extension popup on this tab (that grants access), then click Read this page. Some pages (other extensions, PDFs, the web store) can never be read.";
      await update(tabId, (st) => { st.connected = false; st.error = msg; setStatus(st, "error", "No access"); });
      return { ok: false, error: msg };
    }
  }
  // the editor bridge works on any site (Monaco, Ace, CodeMirror); it is inserted only now, after the user pressed Read/Start
  try { await chrome.scripting.executeScript({ target: { tabId }, files: ["modules/ace-bridge.js"], world: "MAIN" }); } catch { /* optional */ }
  let kind = null;
  try { const g = await toTab(tabId, { type: "gfg:detect" }); kind = (g && g.kind) || null; } catch { /* ignore */ }

  let quizCount = 0;
  try { const q = await toTab(tabId, { type: "quiz:detect" }); quizCount = (q && q.count) || 0; } catch { /* ignore */ }

  await update(tabId, (st) => {
    const was = st.connected;
    st.quiz = Object.assign({ running: false, done: 0, total: 0 }, st.quiz, { count: quizCount, running: false });
    st.connected = true; st.error = null; st.url = safeUrl(tab.url); st.title = clip(tab.title || "", 200);
    st.gfg.kind = kind; st.gfg.watching = false;
    st.gfg.autoFix = kind === "problem"; st.gfg.fixAttempts = 0; // auto-fix is on by default on problem pages
    setStatus(st, "idle", "Ready");
    if (!was) addMsg(st, "system", "Connected to " + (st.url ? new URL(st.url).host : "this page") + ". I only read the page when you ask me something, and I never submit or buy anything without your confirmation.");
  });
  if (kind === "problem") { try { await toTab(tabId, { type: "gfg:fixwatch", on: true }); } catch { /* retried when toggled */ } }
  return { ok: true };
}

// ---------------------------------------------------------------- actions: preview, approve, execute

async function describeAction(tabId, action) {
  try {
    const r = await toTab(tabId, { type: "aia:describe", action });
    if (r && r.ok) return r;
    return { ok: false, error: (r && r.error) || "The page could not check that action." };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function makePending(kind, base, stepIndex) {
  return Object.assign({ id: crypto.randomUUID(), kind, stepIndex: stepIndex == null ? null : stepIndex, createdAt: Date.now() }, base);
}

function finishTask(st, note) {
  const t = st.task;
  if (!t) return;
  t.running = false;
  const done = t.steps.filter((s) => s.status === "done").length;
  const failed = t.steps.filter((s) => s.status === "failed").length;
  const skipped = t.steps.filter((s) => s.status === "skipped").length;
  addMsg(st, "system", (note ? note + " " : "") + "Task report: " + done + " of " + t.steps.length + " steps done" +
    (failed ? ", " + failed + " failed" : "") + (skipped ? ", " + skipped + " skipped" : "") + ".");
}

/** Moving between questions is safe: scrolling, or clicking Next / Save & Next / a forward arrow. These run without asking.
 *  Anything else (Submit, Finish, typing, ticking...) still waits for the user. Links that load another page are never auto-run. */
const AUTO_NEXT = /^[\s\u2192\u203a\u00bb>\u25b6\u276f]*(save\s*(&|and)\s*next|next(\s+question)?|go to (the )?next( question)?|continue)[\s\u2192\u203a\u00bb>\u25b6\u276f]*$/i;
const NEVER_AUTO = /\b(submit|finish|end|check|previous|prev|back|report|reset|clear|skip|exit|quit)\b/i;
function isAutoSafe(action, d) {
  if (action.type === "scroll_to") return true;
  if (action.type !== "click" || !d.risk || d.risk.level !== "low") return false;
  const label = String(d.label || "");
  if (NEVER_AUTO.test(label.replace(/save\s*(&|and)\s*next/i, ""))) return false;
  if (/goes to http/i.test(d.summary || "")) return false;
  return AUTO_NEXT.test(label);
}

/** Runs after the current update() finishes (approve() takes the same lock). */
function autoApproveSoon(tabId, id) { setTimeout(() => { approve(tabId, id).catch(() => {}); }, 50); }

/** Show the next thing that needs the user: first queued assist action, then the next task step. Runs inside update(). */
async function presentNext(tabId, st) {
  const autoNext = !!(await chrome.storage.local.get({ autoNext: true })).autoNext;
  while (st.queue.length) {
    const a = st.queue.shift();
    const d = await describeAction(tabId, a);
    if (d.ok) {
      st.pending = makePending("action", { action: a, summary: d.summary, risk: d.risk, why: a.explanation, url: st.url }, null);
      if (autoNext && isAutoSafe(a, d)) { setStatus(st, "executing", "Doing it..."); autoApproveSoon(tabId, st.pending.id); return; }
      setStatus(st, "awaiting", "Waiting for your confirmation");
      return;
    }
    addMsg(st, "system", "Skipped a proposed action: " + d.error);
  }
  const t = st.task;
  if (t && t.running) {
    while (t.index < t.steps.length) {
      const step = t.steps[t.index];
      if (!step.action) { step.status = "done"; t.index++; continue; }
      const d = await describeAction(tabId, step.action);
      if (!d.ok) {
        step.status = "failed"; step.note = d.error;
        finishTask(st, "Step " + (t.index + 1) + " could not be done (" + d.error + "). Press Replan to plan again from the page as it is now.");
        setStatus(st, "idle", "Ready");
        return;
      }
      step.status = "awaiting";
      st.pending = makePending("action", { action: step.action, summary: d.summary, risk: d.risk, why: step.action.explanation || step.description, url: st.url }, t.index);
      if (autoNext && isAutoSafe(step.action, d)) { setStatus(st, "executing", "Doing it..."); autoApproveSoon(tabId, st.pending.id); return; }
      setStatus(st, "awaiting", "Waiting for your confirmation");
      return;
    }
    finishTask(st, "");
  }
  setStatus(st, "idle", "Ready");
}

async function approve(tabId, pendingId) {
  let pending = null;
  await update(tabId, (st) => {
    if (!st.pending || st.pending.id !== pendingId) throw new Error("That proposal is no longer waiting for you.");
    pending = st.pending;
    st.pending = null;
    setStatus(st, "executing", "Doing it...");
  });

  let res;
  try {
    if (pending.kind === "gfg_answer") {
      res = await toTab(tabId, { type: "gfg:apply", number: pending.number, letters: pending.letters, autoScroll: pending.autoScroll });
    } else if (pending.kind === "gfg_code") {
      res = await toTab(tabId, { type: "gfg:insertCode", code: pending.code });
    } else {
      res = await toTab(tabId, { type: "aia:execute", action: pending.action, expectedUrl: pending.url });
    }
  } catch (e) {
    res = { ok: false, error: e.message };
  }
  if (res && res.ok) await sleep(700); // let the page react before looking at it again

  await update(tabId, async (st) => {
    const ok = !!(res && res.ok);
    const t = st.task;
    if (pending.stepIndex != null && t && t.steps[pending.stepIndex]) {
      const step = t.steps[pending.stepIndex];
      step.status = ok ? "done" : "failed";
      step.note = ok ? "" : (res && res.error) || "failed";
      if (ok) t.index = pending.stepIndex + 1;
    }
    addMsg(st, "system", (ok ? "Done: " : "Could not do it: ") + pending.summary + (ok ? "" : " - " + ((res && res.error) || "unknown problem")) +
      (ok && res.message ? " (" + res.message + ")" : ""));
    if (!ok) {
      st.queue = [];
      if (t && t.running) finishTask(st, "Stopped because a step failed. Press Replan to plan again from the page as it is now.");
      setStatus(st, "idle", "Ready");
      return;
    }
    await presentNext(tabId, st);
  });
}

async function reject(tabId, pendingId) {
  await update(tabId, (st) => {
    if (!st.pending || st.pending.id !== pendingId) return;
    const p = st.pending;
    st.pending = null;
    st.queue = [];
    addMsg(st, "system", "You declined: " + p.summary);
    const t = st.task;
    if (p.stepIndex != null && t && t.steps[p.stepIndex]) {
      t.steps[p.stepIndex].status = "skipped";
      if (t.running) finishTask(st, "Stopped because you declined a step.");
    }
    setStatus(st, "idle", "Ready");
  });
}

async function stop(tabId) {
  abortTab(tabId);
  try { await chrome.tabs.sendMessage(tabId, { type: "aia:stop" }); } catch { /* page may be gone */ }
  await update(tabId, (st) => {
    st.runId++;
    const had = !!st.pending || st.queue.length || (st.quiz && st.quiz.running) || (st.task && st.task.running) || st.status === "thinking" || st.status === "reading";
    st.pending = null; st.queue = [];
    if (st.task && st.task.running) { st.task.running = false; }
    st.gfg.watching = false;
    st.gfg.autoFix = false;
    if (st.quiz) st.quiz.running = false;
    if (had) addMsg(st, "system", "Stopped. Nothing further will happen until you ask.");
    setStatus(st, "idle", "Stopped");
  });
}

// ---------------------------------------------------------------- chat (Understand / Assist / Task)

async function readContext(tabId, mode) {
  const page = await toTab(tabId, { type: "aia:readPage", maxChars: 12000 });
  if (!page || !page.ok) throw new Error((page && page.error) || "Could not read the page.");
  const els = await toTab(tabId, { type: "aia:detect", kinds: mode === "understand" ? ["link"] : null, limit: mode === "understand" ? 40 : 80 });
  if (!els || !els.ok) throw new Error((els && els.error) || "Could not inspect the page.");
  return { page: page.page, elements: els.elements };
}

// "answer the questions one by one", "go for the second and so on", "put the answer for q3" ...
const QUIZ_INTENT = /(answer|solve|select|tick|mark|choose|put|fill)\b.*\b(questions?|q\s*\d+|all|one by one|each|next)\b|one by one|and so on|\bq(uestion)?\s*\d+\b/i;

async function ask(tabId, text, wantedMode) {
  text = clip(String(text || "").trim(), 4000);
  if (!text) throw new Error("Type a question or task first.");
  {
    const st0 = await peek(tabId);
    if (st0.connected && wantedMode !== "understand" && st0.gfg.kind === "problem" && st0.status !== "thinking" && st0.status !== "reading" &&
        /\b(code|solution|solve|error|fix|compile|debug|wrong|fail|rename|method|function|signature|write|hint)\b/i.test(text)) {
      return gfgCode(tabId, /\bhint\b/i.test(text) && !/\b(write|fix|code)\b/i.test(text), text);
    }
    if (st0.connected && wantedMode !== "understand" && QUIZ_INTENT.test(text) && st0.status !== "thinking" && st0.status !== "reading") {
      let n = 0;
      try { const q = await toTab(tabId, { type: "quiz:detect" }); n = (q && q.count) || 0; } catch { /* fall through to the normal chat */ }
      if (n >= 1) {
        const m = text.match(/\bq(?:uestion)?\s*(\d+)\b/i);
        const single = m && !/\b(all|one by one|so on|next|then|rest|every|each)\b/i.test(text);
        return quizRun(tabId, { text, from: m ? Math.max(0, parseInt(m[1], 10) - 1) : 0, only: !!single });
      }
      if (/\b(next|so on|all|every|each|one by one)\b/i.test(text)) {
        await update(tabId, (st) => addMsg(st, "system", "I could not recognise answer options on this page, so I cannot go question by question. I will answer this one in chat; please tell me what the options look like if it keeps happening."));
      }
    }
  }
  const settings = await getSettings();
  let myRun = 0, mode = "understand", history = [];
  await update(tabId, (st) => {
    if (!st.connected) throw new Error('Click "Read this page" first.');
    if (st.status === "thinking" || st.status === "reading") throw new Error("Still working on the last request. Press Stop to cancel it.");
    if (["assist", "task"].includes(wantedMode)) st.mode = wantedMode;
    mode = wantedMode === "understand" ? "understand" : st.mode; // "understand" is one-shot: read and explain only, no actions
    history = st.messages.filter((m) => m.role === "user" || m.role === "assistant");
    myRun = ++st.runId;
    st.pending = null; st.queue = [];
    if (mode === "task") st.task = { goal: text, steps: [], index: 0, running: false };
    addMsg(st, "user", text);
    setStatus(st, "reading", "Reading the page...");
  });

  const ctrl = newController(tabId);
  try {
    const ctx = await readContext(tabId, mode);
    if (ctrl.signal.aborted) return;
    await update(tabId, (st) => { if (st.runId === myRun) setStatus(st, "thinking", "Thinking..."); });
    const out = await AI.chat({ settings, mode, text, history, page: ctx.page, elements: ctx.elements, signal: ctrl.signal });

    await update(tabId, async (st) => {
      if (st.runId !== myRun) return; // stopped, cleared or navigated meanwhile
      addMsg(st, "assistant", out.reply);
      if (mode === "assist" && out.actions.length) {
        st.queue = out.actions;
        await presentNext(tabId, st);
      } else if (mode === "task") {
        st.task = { goal: text, steps: out.plan.map((s) => ({ description: s.description, action: s.action, status: "pending", note: "" })), index: 0, running: false };
        if (!st.task.steps.length) addMsg(st, "system", "The AI did not produce a plan. Try describing the goal differently.");
        setStatus(st, "idle", st.task.steps.length ? "Plan ready - review it, then press Run plan" : "Ready");
      } else {
        setStatus(st, "idle", "Ready");
      }
    });
  } catch (e) {
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      if (e.code === "aborted") { setStatus(st, "idle", "Stopped"); return; }
      addMsg(st, "system", "Problem: " + e.message);
      setStatus(st, "error", e.message);
    });
  } finally {
    if (controllers.get(tabId) === ctrl) controllers.delete(tabId);
  }
}

async function runTask(tabId) {
  await update(tabId, async (st) => {
    const t = st.task;
    if (!st.connected) throw new Error('Click "Read this page" first.');
    if (!t || !t.steps.length) throw new Error("There is no plan to run.");
    if (st.pending) throw new Error("Answer the pending confirmation first.");
    t.steps.forEach((s) => { if (s.status === "failed" || s.status === "skipped") s.status = "pending"; });
    t.index = Math.max(0, t.steps.findIndex((s) => s.status === "pending"));
    t.running = true;
    addMsg(st, "system", "Running the plan. I will ask before every step that changes anything.");
    await presentNext(tabId, st);
  });
}

async function replan(tabId) {
  const st = await peek(tabId);
  const t = st.task;
  if (!t) throw new Error("There is no task to re-plan.");
  const progress = t.steps.map((s, i) => (i + 1) + ". " + s.description + " [" + s.status + (s.note ? ": " + s.note : "") + "]").join("\n");
  await ask(tabId, "Continue this goal from the page as it is now: " + t.goal + "\nProgress so far (written by you earlier):\n" + progress);
}

// ---------------------------------------------------------------- generic quiz walker (IndiaBix etc.)
// One go from the user ("Answer the questions"), then it goes question by question:
// scroll to it -> ask the AI -> tick the recommended option -> next. It NEVER submits.

async function recommendWithRetry(args) {
  for (let attempt = 1; ; attempt++) {
    try { return await AI.recommendQuizAnswer(args); }
    catch (e) {
      if (e.code !== "rate_limit" || attempt >= 4 || args.signal.aborted) throw e;
      await sleep(15000 * attempt);
    }
  }
}

async function writeWithRetry(args) {
  for (let attempt = 1; ; attempt++) {
    try { return await AI.writeAnswer(args); }
    catch (e) {
      if (e.code !== "rate_limit" || attempt >= 4 || args.signal.aborted) throw e;
      await sleep(15000 * attempt);
    }
  }
}

async function quizRun(tabId, opts) {
  const settings = await getSettings();
  let myRun = 0;
  await update(tabId, (st) => {
    if (!st.connected) throw new Error('Click "Read this page" first.');
    if (st.status === "thinking" || st.status === "reading") throw new Error("Still working on the last request. Press Stop to cancel it.");
    myRun = ++st.runId;
    st.pending = null; st.queue = [];
    if (opts.text) addMsg(st, "user", opts.text);
    st.quiz = Object.assign({}, st.quiz, { running: true, done: 0, total: 0, current: "Starting...", last: "" });
    setStatus(st, "reading", "Reading the questions...");
  });
  const ctrl = newController(tabId);
  const alive = async () => !ctrl.signal.aborted && (await peek(tabId)).runId === myRun;
  const summary = [];
  try {
    const list = await toTab(tabId, { type: "quiz:list" });
    if (!list || !list.ok || !list.questions.length) throw new AI.AIError("I could not find multiple-choice questions on this page.", "page");
    const all = list.questions;
    const first = Math.min(opts.from || 0, all.length - 1);
    const last = opts.only ? first : all.length - 1;
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      st.quiz.total = last - first + 1;
      addMsg(st, "assistant", "Found " + all.length + " questions. I will do " + (opts.only ? "question " + (first + 1) : "questions " + (first + 1) + " to " + (last + 1)) +
        " one by one: scroll to it, work out the answer, tick it. I will not submit anything. Press Stop to cancel.");
    });

    // one question: read it, ask the AI, tick it. Returns false if the run was stopped.
    const doOne = async (i, shown) => {
      await update(tabId, (st) => { if (st.runId === myRun) { setStatus(st, "thinking", "Question " + shown + "..."); st.quiz.current = "Question " + shown + ": working out the answer..."; } });
      const sc = await toTab(tabId, { type: "quiz:scroll", index: i });
      if (!sc || !sc.ok) { summary.push("Q" + shown + ": not on page"); return true; }
      const rd = await toTab(tabId, { type: "quiz:read", index: i });
      if (!rd || !rd.ok) { summary.push("Q" + shown + ": could not read"); return true; }
      let line;
      if (rd.question.kind === "text") {
        const w = await writeWithRetry({ settings, question: rd.question, signal: ctrl.signal });
        if (!(await alive())) return false;
        if (!w.text) line = "Q" + shown + ": no answer written, left for you.";
        else {
          const f = await toTab(tabId, { type: "quiz:fill", index: i, text: w.text });
          line = "Q" + shown + ": typed - " + clip(w.text, 200) + (f && f.ok ? "" : "\n  Could not type it: " + ((f && f.error) || "unknown problem") + ".");
        }
      } else {
        const rec = await recommendWithRetry({ settings, question: rd.question, signal: ctrl.signal });
        if (!(await alive())) return false;
        if (!rec.answer.length) {
          line = "Q" + shown + ": no clear answer, left for you.";
        } else {
          const sel = await toTab(tabId, { type: "quiz:select", index: i, letters: rec.answer });
          line = "Q" + shown + ": " + rec.answer.join(", ") + " (confidence " + rec.confidence + "%) - " + rec.explanation +
            (sel && sel.ok ? "" : "\n  Could not tick it: " + ((sel && sel.error) || "unknown problem") + ". Please tick it yourself.");
        }
      }
      summary.push(line);
      await update(tabId, (st) => {
        if (st.runId !== myRun) return;
        st.quiz.done++;
        st.quiz.last = line;
        addMsg(st, "assistant", line);
      });
      await sleep(700);
      return true;
    };

    for (let i = first; i <= last; i++) {
      if (!(await alive())) return;
      if (!(await doOne(i, (i + 1) + " of " + all.length))) return;
    }

    // Quizzes that show ONE question at a time: use the page's own Next / Save & Next button or
    // forward-arrow icon (never Submit / Finish / Previous), then answer what appears.
    if (!opts.only) {
      const seen = new Set();
      const stemOf = async (i) => { const r = await toTab(tabId, { type: "quiz:read", index: i }); return r && r.ok ? r.question.question : ""; };
      let n = all.length;
      seen.add(await stemOf(Math.min(last, all.length - 1)));
      for (let step = 0; step < 200; step++) {
        if (!(await alive())) return;
        let nx;
        try { nx = await toTab(tabId, { type: "quiz:next" }); }
        catch { nx = { ok: true, label: "Next button" }; } // the page unloaded while clicking = it moved on
        if (nx && nx.ok) { try { await afterNavigation(tabId); } catch (e) { await update(tabId, (st) => { if (st.runId === myRun) addMsg(st, "system", "Lost the page: " + e.message); }); break; } }
        if (!nx || !nx.ok) {
          const why = (nx && nx.error) || "The page did not answer.";
          await update(tabId, (st) => { if (st.runId === myRun) addMsg(st, "assistant", step === 0 ? "I answered this question but could not go on. " + why : "Stopped after question " + n + ". " + why); });
          break;
        }
        await update(tabId, (st) => { if (st.runId === myRun) addMsg(st, "assistant", "Pressed the " + nx.label + "."); });
        await sleep(800);
        const lst = await toTab(tabId, { type: "quiz:list" });
        if (!lst || !lst.ok || !lst.questions.length) break;
        let idx = lst.questions.findIndex((q) => !q.answered);
        if (idx < 0) idx = lst.questions.length - 1;
        const stem = await stemOf(idx);
        if (!stem || seen.has(stem)) {
          await update(tabId, (st) => { if (st.runId === myRun) addMsg(st, "assistant", "The page did not show a new question, so I stopped here."); });
          break;
        }
        seen.add(stem);
        n++;
        await update(tabId, (st) => { if (st.runId === myRun) st.quiz.total = n - first; });
        if (!(await doOne(idx, String(n)))) return;
      }
    }
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      addMsg(st, "assistant", "All done. I only ticked answers; I did not submit. The AI can be wrong, so check them, then submit yourself.");
    });
  } catch (e) {
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      if (e.code === "aborted") return;
      addMsg(st, "system", "Problem: " + e.message);
      setStatus(st, "error", e.message);
    });
  } finally {
    if (controllers.get(tabId) === ctrl) controllers.delete(tabId);
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      st.quiz.running = false;
      st.quiz.current = "";
      if (st.status !== "error") setStatus(st, "idle", "Ready");
    });
  }
}

// ---------------------------------------------------------------- GFG (quiz + problems)

async function gfgAnalyse(tabId, autoScroll) {
  const settings = await getSettings();
  let myRun = 0;
  await update(tabId, (st) => {
    if (!st.connected || st.gfg.kind !== "quiz") throw new Error("Open a GeeksforGeeks quiz and press Read this page.");
    st.gfg.autoScroll = !!autoScroll;
    myRun = ++st.runId;
    setStatus(st, "reading", "Reading the question...");
  });
  const ctrl = newController(tabId);
  try {
    const q = await toTab(tabId, { type: "gfg:readQuestion" });
    if (!q || !q.ok) throw new AI.AIError((q && q.error) || "Could not read the question.", "page");
    await update(tabId, (st) => { if (st.runId === myRun) setStatus(st, "thinking", "Asking the AI..."); });
    const r = await AI.recommendQuizAnswer({ settings, question: q.question, signal: ctrl.signal });
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      const ans = r.answer.length ? r.answer.join(", ") : "(no clear answer)";
      addMsg(st, "assistant", "Question " + q.question.number + ": recommended answer " + ans + " (confidence " + r.confidence + "%).\n" + r.explanation +
        "\n\nThe AI can be wrong. Nothing is selected unless you approve it below.");
      if (r.answer.length) {
        st.pending = makePending("gfg_answer", {
          number: q.question.number, letters: r.answer, autoScroll: !!autoScroll, url: st.url,
          summary: "Select option " + r.answer.join(", ") + " for question " + q.question.number + " (it will not be submitted)",
          risk: { level: "low", reason: "Only selects an option; you submit the quiz yourself." }, why: r.explanation
        }, null);
        setStatus(st, "awaiting", "Waiting for your confirmation");
      } else {
        setStatus(st, "idle", "Ready");
      }
    });
  } catch (e) {
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      if (e.code === "aborted") { setStatus(st, "idle", "Stopped"); return; }
      addMsg(st, "system", "Problem: " + e.message);
      setStatus(st, "error", e.message);
    });
  } finally {
    if (controllers.get(tabId) === ctrl) controllers.delete(tabId);
  }
}

async function gfgWatch(tabId, on, autoScroll) {
  await update(tabId, (st) => {
    if (!st.connected || st.gfg.kind !== "quiz") throw new Error("Open a GeeksforGeeks quiz and press Read this page.");
    st.gfg.watching = !!on; st.gfg.autoScroll = !!autoScroll;
    addMsg(st, "system", on
      ? "Watching: when a question stays on screen I will show a recommendation in a box on the page. You press Apply to use it; nothing is selected or submitted automatically."
      : "Stopped watching.");
  });
  const r = await toTab(tabId, { type: "gfg:watch", on: !!on, autoScroll: !!autoScroll });
  if (!r || !r.ok) throw new Error((r && r.error) || "Could not start watching.");
}

// GFG is a single-page app: moving between problems does not reload the page, so make sure
// the editor bridge is present and the page type is current before every coding request.
async function prepareProblemPage(tabId) {
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch { return; }
  if (!/^https?:/.test(tab.url || "")) return;
  try { await chrome.scripting.executeScript({ target: { tabId }, files: ["modules/ace-bridge.js"], world: "MAIN" }); } catch { /* already there or blocked */ }
  try {
    const g = await toTab(tabId, { type: "gfg:detect" });
    if (g && g.kind) await update(tabId, (st) => { st.gfg.kind = g.kind; });
  } catch { /* the main check below reports it */ }
}

async function gfgCode(tabId, hintOnly, instruction) {
  const settings = await getSettings();
  let myRun = 0;
  await prepareProblemPage(tabId);
  await update(tabId, (st) => {
    if (!st.connected || st.gfg.kind !== "problem") throw new Error("Open a coding task page (with a code editor) and press Start.");
    myRun = ++st.runId;
    if (instruction) addMsg(st, "user", instruction);
    setStatus(st, "reading", "Reading the problem...");
  });
  const ctrl = newController(tabId);
  try {
    const p = await toTab(tabId, { type: "gfg:readProblem" });
    if (!p || !p.ok) throw new AI.AIError((p && p.error) || "Could not read the problem.", "page");
    await update(tabId, (st) => { if (st.runId === myRun) setStatus(st, "thinking", "Asking the AI..."); });
    // The first code seen for this problem is the judge's header. Later reads show our own
    // earlier output, so keep the original and never let it be replaced.
    let original = p.starter;
    await update(tabId, (st) => {
      const key = st.url;
      if (!st.gfg.starter || st.gfg.starter.url !== key) st.gfg.starter = { url: key, code: p.starter };
      original = st.gfg.starter.code;
    });
    const r = await AI.codeAssist({ settings, statement: p.statement, starter: original, current: p.starter, output: p.output, instruction, language: p.language, hintOnly, signal: ctrl.signal });

    // "Write the code" is an explicit request, so the code goes straight into the editor
    // (Ctrl+Z undoes it). Nothing is ever run or submitted.
    let ins = null;
    if (!hintOnly && r.code && !ctrl.signal.aborted && (await peek(tabId)).runId === myRun) {
      try { ins = await toTab(tabId, { type: "gfg:insertCode", code: r.code }); } catch (e) { ins = { ok: false, error: e.message }; }
    }
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      if (hintOnly) {
        addMsg(st, "assistant", "Hint: " + r.hint + "\n\nTechnique: " + r.approach + "\nTarget: " + r.complexity);
      } else if (!r.code) {
        addMsg(st, "system", "The AI returned no code. Nothing was changed.");
      } else if (ins && ins.ok) {
        addMsg(st, "assistant", "I wrote the " + p.language + " solution and put it in the editor" + (ins.persisted ? " (checked: it stayed there)." : ".") + "\nApproach: " + r.approach + "\nComplexity: " + r.complexity +
          (r.warning ? "\n" + r.warning : "") +
          "\n\nPress Ctrl+Z in the editor to undo. I did not run or submit anything: press Compile & Run yourself.");
      } else {
        addMsg(st, "assistant", "I wrote the code but could not put it in the editor (" + ((ins && ins.error) || "unknown problem") +
          "). Here it is, so you can copy it:\n\n" + r.code);
      }
      setStatus(st, "idle", "Ready");
    });
  } catch (e) {
    await update(tabId, (st) => {
      if (st.runId !== myRun) return;
      if (e.code === "aborted") { setStatus(st, "idle", "Stopped"); return; }
      addMsg(st, "system", "Problem: " + e.message);
      setStatus(st, "error", e.message);
    });
  } finally {
    if (controllers.get(tabId) === ctrl) controllers.delete(tabId);
  }
}

// The user's own code, typed or pasted in the popup, goes into the editor exactly as written.
async function gfgPaste(tabId, code) {
  if (typeof code !== "string" || !code.trim()) throw new Error("There is no code to paste.");
  if (code.length > 20000) throw new Error("That code is too long to paste (limit 20,000 characters).");
  await prepareProblemPage(tabId);
  const st = await peek(tabId);
  if (!st.connected || st.gfg.kind !== "problem") throw new Error("Open a coding task page (with a code editor) first.");
  const res = await toTab(tabId, { type: "gfg:insertCode", code: code.replace(/\r\n?/g, "\n") });
  await update(tabId, (s) => {
    addMsg(s, "system", res && res.ok
      ? "Your code is in the editor (Ctrl+Z undoes it). I did not run or submit it: press Compile & Run yourself."
      : "Could not put your code in the editor: " + ((res && res.error) || "unknown problem"));
    setStatus(s, "idle", "Ready");
  });
  if (!res || !res.ok) throw new Error((res && res.error) || "Could not put your code in the editor.");
}

// ---- auto-fix: the page reports the result of the USER's Compile & Run
const MAX_FIX_ATTEMPTS = 5;
async function gfgAutoFix(tabId, status) {
  const st = await peek(tabId);
  if (!st.connected || !st.gfg.autoFix || st.gfg.kind !== "problem") return { ok: false, error: "Auto-fix is off." };
  if (["thinking", "reading", "executing"].includes(st.status)) return { ok: false, error: "Busy." };
  if (status === "ok") {
    await update(tabId, (s) => { s.gfg.fixAttempts = 0; addMsg(s, "system", "That run succeeded. Nothing more to fix."); });
    return { ok: true, message: "That run succeeded." };
  }
  if ((st.gfg.fixAttempts || 0) >= MAX_FIX_ATTEMPTS) {
    await update(tabId, (s) => {
      s.gfg.autoFix = false;
      addMsg(s, "system", "I tried " + MAX_FIX_ATTEMPTS + " automatic fixes and it still fails, so auto-fix is off. Tell me what you see and I will look at it differently.");
    });
    try { await toTab(tabId, { type: "gfg:fixwatch", on: false }); } catch { /* ignore */ }
    return { ok: false, error: "Too many attempts." };
  }
  let n = 0;
  await update(tabId, (s) => { n = ++s.gfg.fixAttempts; });
  await gfgCode(tabId, false, "Auto-fix " + n + " of " + MAX_FIX_ATTEMPTS + ": the last Compile & Run failed. Read the error or wrong output shown on the page and fix the code. Keep the required method header.");
  return { ok: true, message: "Code updated (attempt " + n + "). Press Compile & Run again." };
}

// Opening the popup on a problem page writes the code once for that problem.
// force = the user just ticked the box, so do it now even if it was done before.
async function gfgAutoCode(tabId, force) {
  let go = false;
  await update(tabId, (st) => {
    if (!st.connected || st.gfg.kind !== "problem") throw new Error("Open a coding task page (with a code editor) first.");
    if (st.status === "thinking" || st.status === "reading") return;
    if (!force && st.gfg.autoCoded === st.url) return; // already done for this problem
    go = true;
  });
  if (!go) return false;
  // the editor may still be loading: wait for it (up to ~8 seconds)
  let ready = false;
  for (let i = 0; i < 8 && !ready; i++) {
    await prepareProblemPage(tabId);
    try { const r = await toTab(tabId, { type: "gfg:readProblem" }); ready = !!(r && r.ok); } catch { /* retry */ }
    if (!ready) await sleep(1000);
  }
  if (!ready) {
    await update(tabId, (st) => addMsg(st, "system", "The code editor is not ready yet. Press Start, or reopen the popup in a moment."));
    return false;
  }
  await gfgCode(tabId, false, "Read the problem description and the header, then write the solution.");
  const after = await peek(tabId);
  if (after.status !== "error") await update(tabId, (st) => { st.gfg.autoCoded = st.url; }); // only mark done when it worked
  return after.status !== "error";
}

async function gfgSetAutoFix(tabId, on) {
  await update(tabId, (st) => {
    if (!st.connected || st.gfg.kind !== "problem") throw new Error("Open a coding task page (with a code editor) and press Start.");
    st.gfg.autoFix = !!on; st.gfg.fixAttempts = 0;
    addMsg(st, "system", on ? "Auto-fix is on: when your Compile & Run fails I will read the error and fix the code. I never press Compile & Run myself." : "Auto-fix is off.");
  });
  await toTab(tabId, { type: "gfg:fixwatch", on: !!on });
}

// from the on-page watch loop (content script): recommendation only, no actions
async function gfgAskFromPage(tabId, question) {
  const st = await peek(tabId);
  if (!st.connected || !st.gfg.watching) return { ok: false, error: "Watching is off." };
  const q = question && typeof question === "object" ? question : {};
  if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 12 || typeof q.question !== "string") {
    return { ok: false, error: "Bad question data." };
  }
  const clean = {
    number: clip(q.number, 20), question: clip(q.question, 6000), multiple: !!q.multiple,
    options: q.options.map((o, i) => ({ letter: /^[A-Z]$/.test(o && o.letter) ? o.letter : String.fromCharCode(65 + i), text: clip(o && o.text, 1500) }))
  };
  const ctrl = newController(tabId);
  try {
    const r = await AI.recommendQuizAnswer({ settings: await getSettings(), question: clean, signal: ctrl.signal });
    return { ok: true, result: r, model: r.model };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    if (controllers.get(tabId) === ctrl) controllers.delete(tabId);
  }
}

// ---------------------------------------------------------------- message routing

const FROM_EXTENSION_PAGE = {
  "aia:connect": (m) => connect(m.tabId).then((r) => r),
  "aia:getState": async (m) => {
    let st = await peek(m.tabId);
    if (st.connected) {
      let alive = false;
      try { const r = await chrome.tabs.sendMessage(m.tabId, { type: "aia:ping" }); alive = !!(r && r.ok); } catch { /* gone */ }
      if (!alive) {
        await update(m.tabId, (s) => { s.connected = false; s.pending = null; s.queue = []; s.runId++; setStatus(s, "idle", "Ready"); });
        st = await peek(m.tabId);
      }
    }
    return { ok: true, state: st, api: await apiStatus() };
  },
  "aia:setMode": (m) => update(m.tabId, (st) => {
    if (!["understand", "assist", "task"].includes(m.mode)) throw new Error("Unknown mode.");
    st.mode = m.mode;
  }).then(() => ({ ok: true })),
  "aia:ask": (m) => ask(m.tabId, m.text, m.mode).then(() => ({ ok: true })),
  "aia:approve": (m) => approve(m.tabId, m.pendingId).then(() => ({ ok: true })),
  "aia:reject": (m) => reject(m.tabId, m.pendingId).then(() => ({ ok: true })),
  "aia:runTask": (m) => runTask(m.tabId).then(() => ({ ok: true })),
  "aia:replan": (m) => replan(m.tabId).then(() => ({ ok: true })),
  "aia:stop": (m) => stop(m.tabId).then(() => ({ ok: true })),
  "aia:clear": async (m) => {
    abortTab(m.tabId);
    try { await chrome.tabs.sendMessage(m.tabId, { type: "aia:stop" }); } catch { /* ignore */ }
    await update(m.tabId, (st) => {
      const keep = { connected: st.connected, url: st.url, title: st.title, mode: st.mode, kind: st.gfg.kind };
      Object.assign(st, defaultState(m.tabId), { connected: keep.connected, url: keep.url, title: keep.title, mode: keep.mode, runId: st.runId + 1 });
      st.gfg.kind = keep.kind;
    });
    return { ok: true };
  },
  "aia:getSettings": async () => ({ ok: true, settings: await publicSettings(), api: await apiStatus() }),
  "aia:saveSettings": async (m) => ({ ok: true, settings: await saveSettings(m.settings || {}), api: await apiStatus() }),
  "aia:testConnection": async () => {
    const r = await AI.testConnection(await getSettings());
    return { ok: true, model: r.model, ms: r.ms };
  },
  "quiz:run": (m) => quizRun(m.tabId, { from: m.from | 0, only: !!m.only }).then(() => ({ ok: true })),
  "gfg:analyse": (m) => gfgAnalyse(m.tabId, !!m.autoScroll).then(() => ({ ok: true })),
  "gfg:watch": (m) => gfgWatch(m.tabId, !!m.on, !!m.autoScroll).then(() => ({ ok: true })),
  "gfg:paste": (m) => gfgPaste(m.tabId, m.code).then(() => ({ ok: true })),
  "gfg:autocode": (m) => gfgAutoCode(m.tabId, !!m.force).then((r) => ({ ok: true, ran: r })),
  "gfg:setAutoFix": (m) => gfgSetAutoFix(m.tabId, !!m.on).then(() => ({ ok: true })),
  "gfg:code": (m) => gfgCode(m.tabId, !!m.hintOnly, "").then(() => ({ ok: true }))
};

// A content script may send exactly one kind of message.
const FROM_CONTENT_SCRIPT = {
  "gfg:autofix": (m, sender) => gfgAutoFix(sender.tab.id, m.status === "ok" ? "ok" : "fail"),
  "gfg:ask": (m, sender) => gfgAskFromPage(sender.tab.id, m.question)
};

function friendly(e) {
  return e && e.message ? e.message : String(e);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg || typeof msg.type !== "string") return;
  const fromExtensionPage = typeof sender.url === "string" && sender.url.startsWith(EXT_URL);
  let handler = null;
  if (fromExtensionPage) {
    handler = FROM_EXTENSION_PAGE[msg.type];
    const tabId = msg.tabId;
    const needsTab = msg.type.startsWith("aia:") && !["aia:getSettings", "aia:saveSettings", "aia:testConnection"].includes(msg.type) || msg.type.startsWith("gfg:") || msg.type.startsWith("quiz:");
    if (handler && needsTab && !Number.isInteger(tabId)) { sendResponse({ ok: false, error: "No tab selected." }); return; }
  } else if (sender.tab && Number.isInteger(sender.tab.id)) {
    handler = FROM_CONTENT_SCRIPT[msg.type];
  }
  if (!handler) return; // not allowed or unknown: no answer
  Promise.resolve()
    .then(() => handler(msg, sender))
    .then(sendResponse, (e) => sendResponse({ ok: false, error: friendly(e) }));
  return true;
});

// ---------------------------------------------------------------- tab lifecycle

chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== "loading" && !info.url) return;
  const raw = await chrome.storage.session.get(KEY(tabId));
  const existing = raw[KEY(tabId)];
  if (!existing || !existing.connected) return;
  if (existing.quiz && existing.quiz.running) return; // the quiz walker caused this page load and reconnects by itself
  abortTab(tabId);
  await update(tabId, (st) => {
    if (!st.connected) return;
    const fullLoad = info.status === "loading";
    st.runId++;
    st.pending = null; st.queue = [];
    if (st.task) st.task.running = false;
    st.gfg.watching = false;
    if (st.quiz) st.quiz.running = false;
    st.gfg.starter = null; st.gfg.fixAttempts = 0;
    if (info.url && safeUrl(info.url) !== st.url) st.gfg.autoCoded = null; // a different problem
    if (fullLoad) {
      st.connected = false; st.gfg.kind = null;
      addMsg(st, "system", 'The page changed, so I stopped. Click "Read this page" to continue on the new page.');
    } else if (info.url) {
      st.url = safeUrl(info.url);
      addMsg(st, "system", "The page address changed, so I cancelled anything waiting. Ask again to read the new content.");
    }
    setStatus(st, "idle", "Ready");
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  abortTab(tabId);
  locks.delete(tabId);
  chrome.storage.session.remove(KEY(tabId));
});
