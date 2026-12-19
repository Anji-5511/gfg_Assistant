// Runs inside GFG quiz pages. Reads the question on screen, asks the AI (via
// background.js), SELECTS the recommended option(s), and can scroll on.
// It never clicks Submit - there is no submit code in this file.

(() => {
  if (window.__gfgAssistantLoaded) return;
  window.__gfgAssistantLoaded = true;

  const DWELL_MS = 2000;       // a question must stay on screen this long
  const MIN_VISIBLE_PX = 120;  // ...and be at least this visible
  const state = { running: false, autoScroll: true, handled: new Set(), last: null, since: 0, busy: false };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- small status badge (bottom-right of the page) ----------
  let badgeEl = null;
  function badge(text) {
    if (!badgeEl) {
      badgeEl = document.createElement("div");
      badgeEl.style.cssText =
        "position:fixed;right:12px;bottom:12px;z-index:2147483647;max-width:360px;" +
        "background:#14213d;color:#fff;font:13px/1.4 system-ui,sans-serif;padding:10px 12px;" +
        "border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.35);pointer-events:none;";
      document.documentElement.appendChild(badgeEl);
    }
    badgeEl.textContent = "GFG Assistant: " + text;
    badgeEl.style.display = "block";
  }
  function hideBadge() { if (badgeEl) badgeEl.style.display = "none"; }

  // ---------- reading the page (same idea as the Python reader) ----------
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
      const visible = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));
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

  function buildPrompt(q) {
    const options = q.options.map((o) => `${o.letter}) ${o.text}`).join("\n");
    const rule = q.multiple
      ? "This may be a multiple-select question: MORE THAN ONE option can be correct. List every correct letter."
      : "Exactly ONE option is correct. List just that letter.";
    return (
      "You are helping a student learn from a practice quiz.\n" +
      "Work out the correct answer carefully. Maths is written in LaTeX.\n" + rule + "\n\n" +
      "QUESTION:\n" + q.question + "\n\nOPTIONS:\n" + options + "\n\n" +
      "Reply in JSON with: answer (list of letters), explanation (short, simple English), confidence (0-100)."
    );
  }

  // ---------- selecting an option ----------
  function snapshot(li) {
    return [li, ...li.querySelectorAll("*")].map((e) => e.className && e.className.toString()).join("|");
  }

  async function selectOption(q, letter) {
    const opt = q.options.find((o) => o.letter === letter);
    if (!opt) return false;
    const li = opt.li;
    li.scrollIntoView({ block: "center" });
    await sleep(300);
    const before = snapshot(li);
    // click the text first, then the letter circle, then the whole row
    const targets = [li.querySelector('[class*="optionLabel"]'), li.querySelector('[class*="innerCircle"]'), li];
    for (const t of targets) {
      if (!t) continue;
      t.click();
      await sleep(400);
      if (snapshot(li) !== before) return true; // the page reacted
    }
    return false;
  }

  function scrollToNext(q) {
    const next = readQuestions().find((x) => x.n === q.n + 1);
    if (next) next.card.scrollIntoView({ block: "start", behavior: "smooth" });
    else window.scrollBy({ top: window.innerHeight * 0.8, behavior: "smooth" });
  }

  // ---------- the watch loop ----------
  async function tick() {
    if (!state.running || state.busy) return;
    const best = mostVisible(readQuestions());
    if (!best || best.visible < MIN_VISIBLE_PX || state.handled.has(best.number)) {
      state.last = null;
      return;
    }
    if (best.number !== state.last) { state.last = best.number; state.since = Date.now(); return; }
    if (Date.now() - state.since < DWELL_MS) return;

    state.busy = true;
    try {
      badge(best.number + ": asking the AI...");
      const resp = await chrome.runtime.sendMessage({ type: "ask", prompt: buildPrompt(best) });
      if (!resp || !resp.ok) {
        badge("AI problem: " + (resp && resp.error ? resp.error : "no answer"));
        state.last = null;
        await sleep(3000);
        return;
      }
      const valid = best.options.map((o) => o.letter);
      const letters = (resp.result.answer || []).filter((a) => valid.includes(a));

      // did the user scroll to another question while the AI was thinking?
      const now = mostVisible(readQuestions());
      if (!now || now.number !== best.number) {
        badge("You moved on, skipped " + best.number);
        state.last = null;
        return;
      }
      if (!letters.length) {
        state.handled.add(best.number);
        badge(best.number + ": no usable answer, nothing selected");
        return;
      }
      let allOk = true;
      for (const L of letters) { if (!(await selectOption(now, L))) allOk = false; }
      state.handled.add(best.number);
      badge(best.number + ": " + (allOk ? "selected " : "tried ") + letters.join(", ") +
            " (" + resp.model + "). " + resp.result.explanation +
            (allOk ? "" : "  [page did not change - please check]"));
      if (state.autoScroll) { await sleep(2500); scrollToNext(best); }
      state.last = null;
    } catch (e) {
      badge("Problem: " + e.message);
      state.last = null;
    } finally {
      state.busy = false;
    }
  }
  setInterval(tick, 1000);

  // Proof that the extension loaded on this page (shows for a few seconds)
  setTimeout(() => {
    if (state.running) return;
    badge("loaded. Found " + readQuestions().length + " question(s) on screen. " +
          "Click the extension icon and press Start.");
    setTimeout(() => { if (!state.running) hideBadge(); }, 8000);
  }, 2500);

  // ---------- messages from the popup ----------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return;
    if (msg.type === "start") {
      state.running = true;
      state.autoScroll = msg.autoScroll !== false;
      badge("running. It selects answers but NEVER submits.");
    } else if (msg.type === "stop") {
      state.running = false;
      hideBadge();
    }
    if (msg.type === "start" || msg.type === "stop" || msg.type === "status") {
      sendResponse({ running: state.running, handled: state.handled.size, questions: readQuestions().length });
    }
  });
})();
