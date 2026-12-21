// gfg-adapter.js - everything that is specific to GeeksforGeeks practice pages.
// Content-script module. Generic modules never contain GFG selectors; they live here.
//
//   Quiz pages    (/quizzes/...):  read the question on screen, ask for a recommendation,
//                                  and select an option ONLY after the user approves.
//   Problem pages (/problems/...): read the statement + editor, and insert code ONLY after
//                                  the user approves.
//
// This file never clicks Submit, Compile & Run, Finish or similar. A guard also stops the
// generic click action from pressing them.
(() => {
  "use strict";
  const AIA = (globalThis.AIA = globalThis.AIA || {});
  if (AIA.gfg) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isGfg = () => /(^|\.)geeksforgeeks\.org$/.test(location.hostname);

  // ------------------------------------------------ guard: no submitting on GFG
  const SUBMITISH = /\b(submit|finish|end (the )?(quiz|test)|compile( & | and )?run|run|check( answer)?)\b/i;
  AIA.guards = AIA.guards || [];
  AIA.guards.push((el) => {
    if (!isGfg()) return null;
    const text = [AIA.detector.labelFor(el), el.getAttribute("title"), el.id].filter(Boolean).join(" ");
    return SUBMITISH.test(text)
      ? "On GeeksforGeeks the assistant never submits or runs anything. Press that button yourself."
      : null;
  });

  // Code goes into the editor through the editor bridge only. Typing into any other box on a
  // problem page (for example the "Write your doubt here..." box) is refused.
  AIA.guards.push((el, action) => {
    if (!isGfg() || !location.pathname.startsWith("/problems/") || action.type !== "fill") return null;
    return "On a GeeksforGeeks problem the code goes into the editor with the Write the code button, not into other boxes.";
  });

  // text the page shows about the last run (compile errors, wrong answer, test output)
  function readOutput() {
    const seen = new Set();
    const parts = [];
    document.querySelectorAll('[class*="output" i],[class*="compil" i],[class*="console" i],[class*="error" i],[class*="verdict" i],[class*="testcase" i]').forEach((el) => {
      if (parts.length >= 6 || el.closest("[data-aia-overlay]") || !AIA.detector.isVisible(el)) return;
      if (el.querySelector('[class*="output" i],[class*="compil" i],[class*="error" i]')) return; // take the innermost
      const t = (el.innerText || "").replace(/\n{3,}/g, "\n\n").trim();
      if (t.length > 3 && !seen.has(t)) { seen.add(t); parts.push(t.slice(0, 1500)); }
    });
    return AIA.reader.redact(parts.join("\n---\n").slice(0, 4000));
  }

  // ------------------------------------------------ detection
  function detect() {
    if (!isGfg()) return { ok: true, kind: null };
    if (document.querySelector('ul[class*="optionsList"]')) return { ok: true, kind: "quiz" };
    if (location.pathname.startsWith("/problems/") && document.querySelector(".ace_editor")) return { ok: true, kind: "problem" };
    if (location.pathname.startsWith("/quizzes/")) return { ok: true, kind: "quiz" };
    if (location.pathname.startsWith("/problems/")) return { ok: true, kind: "problem" };
    return { ok: true, kind: null };
  }

  // ------------------------------------------------ coding on ANY site (Monaco / Ace / CodeMirror / big text box)
  const EDITOR_SEL = ".monaco-editor,.ace_editor,.CodeMirror,.cm-editor";
  function codeBox() { // fallback: a large visible text area that looks like a code box
    const D = AIA.detector;
    return Array.from(document.querySelectorAll("textarea")).filter((t) =>
      !t.closest("[data-aia-overlay]") && !D.isSensitiveField(t) && !t.readOnly && D.isVisible(t) &&
      t.getBoundingClientRect().height >= 120 && t.getBoundingClientRect().width >= 250 &&
      !/doubt|comment|feedback|message|search|inputarea/i.test((t.name || "") + " " + (t.id || "") + " " + (t.placeholder || "") + " " + (t.getAttribute("aria-label") || ""))
    ).sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0] || null;
  }
  async function detectAny() {
    const base = detect();
    if (base.kind) return base;
    if (document.querySelector(EDITOR_SEL) || codeBox()) return { ok: true, kind: "problem" };
    return { ok: true, kind: null };
  }

  // ------------------------------------------------ quiz: reading
  function cleanText(el) {
    if (!el) return "";
    const c = el.cloneNode(true);
    c.querySelectorAll(".katex").forEach((k) => {
      const ann = k.querySelector('annotation[encoding="application/x-tex"]');
      const tex = ann ? ann.textContent : k.textContent;
      k.replaceWith(document.createTextNode(" $" + tex.trim() + "$ "));
    });
    c.querySelectorAll("br").forEach((b) => b.replaceWith(document.createTextNode("\n")));
    c.querySelectorAll("p, div, li").forEach((b) => b.append(document.createTextNode("\n")));
    return c.textContent
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function readQuestions() {
    const out = [];
    document.querySelectorAll('ul[class*="optionsList"]').forEach((ul) => {
      const card = ul.parentElement;
      const header = card.querySelector('[class*="questionNumber"]');
      const number = header ? header.textContent.trim() : "?";
      const m = number.match(/\d+/);
      const qBox = card.querySelector('[class*="quizQuestionTextContainer"]');
      const options = [];
      ul.querySelectorAll(":scope > li").forEach((li, idx) => {
        let letter = ((li.querySelector('[class*="innerCircle"]') || {}).textContent || "").trim();
        if (!/^[A-Z]$/.test(letter)) letter = String.fromCharCode(65 + idx);
        options.push({ letter, text: cleanText(li.querySelector('[class*="optionLabel"]')), li });
      });
      const r = card.getBoundingClientRect();
      const visible = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      const question = cleanText(qBox);
      const low = question.toLowerCase();
      out.push({
        number, n: m ? parseInt(m[0], 10) : 0, question, options, card, visible,
        multiple: ["is/are", "msq", "one or more"].some((w) => low.includes(w))
      });
    });
    return out;
  }

  const mostVisible = (qs) => qs.reduce((b, q) => (!b || q.visible > b.visible ? q : b), null);
  const publicQuestion = (q) => ({
    number: q.number, question: q.question, multiple: q.multiple,
    options: q.options.map((o) => ({ letter: o.letter, text: o.text }))
  });

  function readQuestion() {
    const best = mostVisible(readQuestions());
    if (!best || best.visible < 60) return { ok: false, error: "No quiz question is on screen. Scroll to a question first." };
    return { ok: true, question: publicQuestion(best) };
  }

  // ------------------------------------------------ quiz: applying (only after approval)
  const snapshot = (li) => [li, ...li.querySelectorAll("*")].map((e) => e.className && e.className.toString()).join("|");

  async function selectOption(q, letter) {
    const opt = q.options.find((o) => o.letter === letter);
    if (!opt) return false;
    const li = opt.li;
    li.scrollIntoView({ block: "center" });
    await sleep(300);
    const before = snapshot(li);
    const targets = [li.querySelector('[class*="optionLabel"]'), li.querySelector('[class*="innerCircle"]'), li];
    for (const t of targets) {
      if (!t) continue;
      t.click();
      await sleep(400);
      if (snapshot(li) !== before) return true; // the page reacted
    }
    return false;
  }

  function scrollToNext(n) {
    const next = readQuestions().find((x) => x.n === n + 1);
    if (next) next.card.scrollIntoView({ block: "start", behavior: "smooth" });
    else scrollBy({ top: innerHeight * 0.8, behavior: "smooth" });
  }

  async function apply(number, letters, autoScroll) {
    const q = readQuestions().find((x) => x.number === number);
    if (!q) return { ok: false, error: "Question " + number + " is not on the page." };
    const valid = new Set(q.options.map((o) => o.letter));
    const chosen = (Array.isArray(letters) ? letters : []).filter((l) => valid.has(l));
    if (!chosen.length) return { ok: false, error: "No valid option to select." };
    const failed = [];
    for (const L of chosen) if (!(await selectOption(q, L))) failed.push(L);
    if (autoScroll) { await sleep(1200); scrollToNext(q.n); }
    return failed.length
      ? { ok: false, error: "The page did not react to option " + failed.join(", ") + ". Please check it yourself." }
      : { ok: true, message: "Selected " + chosen.join(", ") + ". Nothing was submitted." };
  }

  // ------------------------------------------------ quiz: optional watch mode
  // While watching, a question that stays on screen is analysed and the recommendation is
  // shown in the on-page box. Nothing is selected until the user clicks Apply there.
  const watch = { timer: null, autoScroll: false, handled: new Set(), last: null, since: 0, busy: false };

  async function watchTick() {
    if (watch.busy) return;
    const best = mostVisible(readQuestions());
    if (!best || best.visible < 120 || watch.handled.has(best.number)) { watch.last = null; return; }
    if (best.number !== watch.last) { watch.last = best.number; watch.since = Date.now(); return; }
    if (Date.now() - watch.since < 2000) return;

    watch.busy = true;
    try {
      AIA.overlay.show({ title: "Question " + best.number, lines: ["Asking the AI..."] });
      const resp = await chrome.runtime.sendMessage({ type: "gfg:ask", question: publicQuestion(best) });
      const now = mostVisible(readQuestions());
      if (!watch.timer) return; // stopped meanwhile
      if (!resp || !resp.ok) {
        AIA.overlay.show({ title: "AI problem", lines: [(resp && resp.error) || "No answer."] });
        watch.last = null;
        await sleep(3000);
        return;
      }
      if (!now || now.number !== best.number) { AIA.overlay.hide(); watch.last = null; return; }
      watch.handled.add(best.number);
      const r = resp.result;
      const lines = [
        "Recommended: " + (r.answer.length ? r.answer.join(", ") : "(no clear answer)") + "   (confidence " + r.confidence + "%)",
        r.explanation,
        "The AI can be wrong. Nothing is selected until you press Apply."
      ];
      const actions = [{ label: "Dismiss", secondary: true, onClick: () => AIA.overlay.hide() }];
      if (r.answer.length) {
        actions.unshift({
          label: "Apply",
          onClick: async () => {
            const res = await apply(best.number, r.answer, watch.autoScroll);
            AIA.overlay.show({ title: "Question " + best.number, lines: [res.ok ? res.message : res.error] });
          }
        });
      }
      AIA.overlay.show({ title: "Question " + best.number, lines, actions });
      watch.last = null;
    } catch (e) {
      AIA.overlay.show({ title: "Problem", lines: [String((e && e.message) || e)] });
      watch.last = null;
    } finally {
      watch.busy = false;
    }
  }

  function startWatch(autoScroll) {
    watch.autoScroll = !!autoScroll;
    if (!watch.timer) watch.timer = setInterval(watchTick, 1000);
    return { ok: true };
  }

  function stopWatch() {
    if (watch.timer) clearInterval(watch.timer);
    watch.timer = null;
    watch.last = null;
    watch.busy = false;
    return { ok: true };
  }

  // ------------------------------------------------ problem pages: Ace editor bridge
  // The Ace editor object lives in the page's own JS world, so modules/ace-bridge.js is
  // injected there (only on /problems/ pages, only after the user connected).
  let seq = 0;
  function bridge(type, extra) {
    return new Promise((resolve) => {
      const id = ++seq;
      const on = (e) => {
        if (e.source === window && e.data && e.data.src === "gfg-asst-res" && e.data.id === id) {
          window.removeEventListener("message", on);
          resolve(e.data);
        }
      };
      window.addEventListener("message", on);
      window.postMessage(Object.assign({ src: "gfg-asst-req", id, type }, extra), "*");
      setTimeout(() => { window.removeEventListener("message", on); resolve({ ok: false, error: "The code editor did not respond." }); }, 4000);
    });
  }

  const LANGS = {
    c_cpp: "C++", java: "Java", python: "Python 3", javascript: "JavaScript", csharp: "C#", golang: "Go",
    php: "PHP", ruby: "Ruby", kotlin: "Kotlin", scala: "Scala", rust: "Rust", swift: "Swift", typescript: "TypeScript"
  };

  async function readProblem() {
    let ed = await bridge("get");
    let box = null;
    if (!ed.ok) { // no known editor object: try a plain text box
      box = codeBox();
      if (!box) return ed;
      ed = { ok: true, code: box.value, mode: "" };
    }
    const el = document.querySelector('[class*="problems_problem_content"]');
    // GeeksforGeeks has a dedicated statement box; on other sites the visible page text is the description
    const statement = el ? el.innerText.trim() : (AIA.reader.read({ maxChars: 9000 }).text || "").trim();
    if (!statement) return { ok: false, error: "Could not find the problem statement on this page." };
    const key = (ed.mode || "").split("/").pop();
    return { ok: true, statement: AIA.reader.redact(statement.slice(0, 8000)), starter: ed.code.slice(0, 6000), output: readOutput(), language: LANGS[key] || key || "the language selected in the editor" };
  }

  async function insertCode(code) {
    if (typeof code !== "string" || !code.trim() || code.length > 20000) return { ok: false, error: "No usable code to insert." };
    let r = await bridge("set", { code });
    if (!r.ok) {
      const box = codeBox();
      if (box) { // plain text box
        box.focus();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, code);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        box.dispatchEvent(new Event("change", { bubbles: true }));
        r = box.value === code ? { ok: true, persisted: true } : r;
      }
    }
    return r.ok ? { ok: true, message: "Code inserted in the editor (Ctrl+Z undoes it). Nothing was run or submitted." } : r;
  }

  // ------------------------------------------------ same interface as AIA.quiz, for the "answer all" walker
  const walker = {
    detect: () => ({ ok: true, count: detect().kind === "quiz" ? readQuestions().length : 0 }),
    list: () => ({ ok: true, questions: readQuestions().map((q, i) => ({ index: i, number: q.number, kind: "choice", answered: false })) }),
    read: (i) => {
      const q = readQuestions()[i];
      return q ? { ok: true, question: Object.assign({ index: i, kind: "choice" }, publicQuestion(q)) } : { ok: false, error: "Question " + (i + 1) + " is not on the page." };
    },
    scroll: async (i) => {
      const q = readQuestions()[i];
      if (!q) return { ok: false, error: "Question " + (i + 1) + " is not on the page." };
      q.card.scrollIntoView({ block: "start", behavior: "smooth" });
      await sleep(600);
      return { ok: true };
    },
    select: async (i, letters) => {
      const q = readQuestions()[i];
      return q ? apply(q.number, letters, false) : { ok: false, error: "Question " + (i + 1) + " is not on the page." };
    },
    fill: async () => ({ ok: false, error: "This quiz has no text boxes." })
  };

  // ------------------------------------------------ auto-fix: react to the result of YOUR Compile & Run
  // Polls the output panel. When it changes to something new and then stays still, it tells the
  // worker "ok" or "fail". It never presses Compile & Run / Submit.
  const fixw = { timer: null, base: "", pending: "", since: 0, busy: false, path: "" };
  const BAD_RE = /(error|wrong answer|time limit|tle\b|runtime|exception|failed|segmentation|incorrect|cannot find symbol|not accepted)/i;
  const GOOD_RE = /(problem solved successfully|all test cases passed|correct answer)/i;
  const norm = (t) => String(t).replace(/\s+/g, " ").trim().toLowerCase();

  /** "ok" | "fail" | null (nothing to judge yet). "Compilation Completed" alone means ONLY that it compiled. */
  function classify(out) {
    if (!out.trim()) return null;
    if (BAD_RE.test(out) && !GOOD_RE.test(out)) return "fail";
    const frac = out.match(/(?:test\s*cases?\s*passed|passed)\D{0,15}(\d+)\s*\/\s*(\d+)/i) || out.match(/(\d+)\s*\/\s*(\d+)\s*(?:test\s*cases?\s*)?passed/i);
    if (frac) return +frac[1] < +frac[2] ? "fail" : "ok";
    // compiled and ran: compare what it printed with what was expected
    const m = out.match(/your\s+(?:code'?s?\s+)?output\s*:?([\s\S]*?)expected\s+output\s*:?([\s\S]*)$/i);
    if (m && norm(m[1]) && norm(m[2])) return norm(m[1]) === norm(m[2]) ? "ok" : "fail";
    const rev = out.match(/expected\s+output\s*:?([\s\S]*?)your\s+(?:code'?s?\s+)?output\s*:?([\s\S]*)$/i);
    if (rev && norm(rev[1]) && norm(rev[2])) return norm(rev[1]) === norm(rev[2]) ? "ok" : "fail";
    if (GOOD_RE.test(out)) return "ok";
    return null; // e.g. only "Compilation Completed": do not call it a success or a failure
  }
  const hash = (s) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h + ":" + s.length; };

  async function fixTick() {
    if (fixw.busy || !location.pathname.startsWith("/problems/")) return;
    const out = readOutput();
    const h = hash(out);
    if (fixw.path !== location.pathname) { fixw.path = location.pathname; fixw.base = h; fixw.pending = ""; return; } // new problem
    if (h === fixw.base) { fixw.pending = ""; return; }
    if (h !== fixw.pending) { fixw.pending = h; fixw.since = Date.now(); return; }
    if (Date.now() - fixw.since < 2500) return; // wait until the result stops changing
    fixw.base = h; fixw.pending = "";
    if (!out.trim()) return;
    const verdict = classify(out);
    if (!verdict) return;
    const ok = verdict === "ok";
    fixw.busy = true;
    try {
      AIA.overlay.show({ title: ok ? "Solved" : "Run failed", lines: [ok ? "That run succeeded." : "Reading the error and fixing the code..."] });
      const r = await chrome.runtime.sendMessage({ type: "gfg:autofix", status: ok ? "ok" : "fail" });
      if (r && r.ok && !ok) AIA.overlay.show({ title: "Code updated", lines: [r.message || "Press Compile & Run again."], actions: [{ label: "OK", onClick: () => AIA.overlay.hide() }] });
      else if (ok) AIA.overlay.show({ title: "Solved", lines: ["That run succeeded."], actions: [{ label: "OK", onClick: () => AIA.overlay.hide() }] });
      else AIA.overlay.hide();
    } catch (e) { AIA.overlay.hide(); } finally { fixw.busy = false; fixw.base = hash(readOutput()); }
  }

  function startFix() {
    fixw.base = hash(readOutput()); fixw.pending = ""; fixw.path = location.pathname;
    if (!fixw.timer) fixw.timer = setInterval(fixTick, 1000);
    return { ok: true };
  }
  function stopFix() {
    if (fixw.timer) clearInterval(fixw.timer);
    fixw.timer = null; fixw.busy = false;
    return { ok: true };
  }

  AIA.gfg = { classify, detect, detectAny, readQuestion, apply, startWatch, stopWatch, startFix, stopFix, readProblem, insertCode, walker };
})();
