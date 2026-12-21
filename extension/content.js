// content.js - the only message router inside a web page.
// It is NOT declared in the manifest: background.js injects it (together with /modules/*)
// only after the user clicked the extension and pressed "Read this page".
// It does no work on its own. Every request comes from the service worker.
(() => {
  "use strict";
  if (globalThis.__AIA_CONTENT__) return;
  globalThis.__AIA_CONTENT__ = true;
  const AIA = globalThis.AIA;

  const Q = () => (AIA.gfg && AIA.gfg.detect().kind === "quiz" ? AIA.gfg.walker : AIA.quiz);

  const handlers = {
    "aia:ping": async () => ({ ok: true, version: 2 }),
    "aia:readPage": async (m) => ({ ok: true, page: AIA.reader.read({ maxChars: m.maxChars }) }),
    "aia:detect": async (m) => ({ ok: true, ...AIA.detector.detect({ kinds: m.kinds, limit: m.limit }) }),
    "aia:describe": async (m) => AIA.actions.describe(m.action),
    "aia:execute": async (m) => AIA.actions.execute(m.action, { expectedUrl: m.expectedUrl }),
    "aia:stop": async () => { AIA.gfg.stopWatch(); AIA.gfg.stopFix(); AIA.overlay.hide(); return { ok: true }; },
    "gfg:fixwatch": async (m) => (m.on ? AIA.gfg.startFix() : AIA.gfg.stopFix()),

    // GeeksforGeeks quizzes use their own reader; every other site uses the generic one
    "quiz:detect": async () => Q().detect(),
    "quiz:list": async () => Q().list(),
    "quiz:read": async (m) => Q().read(m.index | 0),
    "quiz:scroll": async (m) => Q().scroll(m.index | 0),
    "quiz:select": async (m) => Q().select(m.index | 0, m.letters),
    "quiz:fill": async (m) => Q().fill(m.index | 0, m.text),
    // Next / Save & Next / arrow icon. GFG quizzes keep every question on one page, so no clicking there.
    "quiz:next": async () => (Q() === AIA.quiz ? AIA.quiz.next() : { ok: false, error: "All questions are already on this page." }),

    "gfg:detect": async () => AIA.gfg.detectAny(),
    "gfg:readQuestion": async () => AIA.gfg.readQuestion(),
    "gfg:apply": async (m) => AIA.gfg.apply(m.number, m.letters, !!m.autoScroll),
    "gfg:watch": async (m) => (m.on ? AIA.gfg.startWatch(!!m.autoScroll) : AIA.gfg.stopWatch()),
    "gfg:readProblem": async () => AIA.gfg.readProblem(),
    "gfg:insertCode": async (m) => AIA.gfg.insertCode(m.code)
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // only our own extension may talk to this script
    if (sender.id !== chrome.runtime.id || !msg || typeof msg.type !== "string") return;
    const handler = handlers[msg.type];
    if (!handler) return;
    handler(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true; // async response
  });
})();
