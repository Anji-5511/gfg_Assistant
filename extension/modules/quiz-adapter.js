// quiz-adapter.js - generic multiple-choice quiz support for ANY page (IndiaBix and similar).
// Content-script module. A "question" is a group of radio buttons that share a name.
//
//   read     : list the questions (text + options) without touching anything
//   scroll   : bring question N into view
//   select   : tick the recommended option(s) of question N
//
// It only ever clicks radio buttons / checkboxes of a question (or their label). It never
// presses Submit, Finish, Check Answer or any other button, and never reads typed text.
(() => {
  "use strict";
  const AIA = (globalThis.AIA = globalThis.AIA || {});
  if (AIA.quiz) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clip = (s, n) => String(s == null ? "" : s).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  const LEAD_RE = /^[\(\[]?[A-Ha-h1-8][\)\.\]:]\s+/;

  function visible(el) {
    const D = AIA.detector;
    return D.isVisible(el) || (el.parentElement && D.isVisible(el.parentElement)) || !!(el.labels && el.labels[0] && D.isVisible(el.labels[0])) ||
      !!(el.closest("label") && D.isVisible(el.closest("label")));
  }

  /** Text that belongs to ONE option: the biggest ancestor that holds no other option. */
  function optionText(input, group) {
    if (input.labels && input.labels.length) {
      const t = clip(Array.from(input.labels).map((l) => l.textContent).join(" "), 600);
      if (t) return t.replace(LEAD_RE, "");
    }
    let best = "";
    let node = input;
    for (let i = 0; i < 5; i++) {
      node = node.parentElement;
      if (!node || node === document.body) break;
      if (group.some((o) => o !== input && node.contains(o))) break;
      const t = clip(node.innerText || node.textContent, 600);
      if (t) best = t;
    }
    return best.replace(LEAD_RE, "");
  }

  /** The card that holds one question: climb until another question's radios appear. */
  function cardFor(group, allRadios) {
    let node = group[0].parentElement;
    while (node && !group.every((o) => node.contains(o))) node = node.parentElement;
    let card = node;
    for (let i = 0; i < 6 && card && card.parentElement && card.parentElement !== document.body; i++) {
      const parent = card.parentElement;
      if (allRadios.some((o) => !group.includes(o) && parent.contains(o))) break;
      card = parent;
    }
    return card || node;
  }

  const SUBMITISH = /\b(submit|finish|end (the )?(test|quiz)|check|next|previous|explain|view answer|show answer|workspace|report|discuss|save|reset|clear)\b/i;
  const before = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

  function radioQuestions(radios) {
    const byName = new Map();
    const loose = [];
    for (const el of radios) {
      if (!el.name) { loose.push(el); continue; }
      const key = (el.form ? "f" : "n") + "|" + el.name;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(el);
    }
    const groups = [];
    for (const g of byName.values()) { if (g.length >= 2) groups.push(g); else loose.push(...g); }
    // radios with no shared name (React/Vue pages): group the ones that sit together in the same container
    const used = new Set();
    for (const el of loose) {
      if (used.has(el)) continue;
      let node = el.parentElement, found = null;
      for (let i = 0; i < 8 && node && node !== document.body; i++, node = node.parentElement) {
        const inside = loose.filter((r) => node.contains(r) && !used.has(r));
        if (inside.length > 8) break;
        if (inside.length >= 2) { found = inside; break; }
      }
      if (found) { found.forEach((r) => used.add(r)); groups.push(found); }
    }
    return groups.filter((g) => g.length >= 2 && g.length <= 8).map((inputs) => ({
      kind: "choice", first: inputs[0], inputs, card: cardFor(inputs, radios),
      options: inputs.map((input, k) => ({ letter: String.fromCharCode(65 + k), text: optionText(input, inputs), input, el: input }))
    }));
  }

  // options that are not real radio buttons: role=radio/option, or list items called option/choice/answer
  function clickableQuestions(skip) {
    const D = AIA.detector;
    const sel = '[role="radio"],[role="option"],[class*="option" i],[class*="choice" i],[class*="answer" i]';
    const cands = Array.from(document.querySelectorAll(sel)).filter((el) =>
      !el.closest("[data-aia-overlay]") && !skip.some((r) => el === r || el.contains(r) || r.contains(el)) &&
      (!/^(A|BUTTON|INPUT|SELECT|TEXTAREA|LABEL)$/.test(el.tagName) || /^(radio|option)$/.test(el.getAttribute("role") || "")) && el.tagName !== "INPUT" && D.isVisible(el) &&
      !el.querySelector(sel) && clip(el.innerText || el.textContent, 400) && !SUBMITISH.test(clip(el.innerText || el.textContent, 40)));
    const byParent = new Map();
    for (const el of cands) {
      if (!byParent.has(el.parentElement)) byParent.set(el.parentElement, []);
      byParent.get(el.parentElement).push(el);
    }
    const out = [];
    for (const els of byParent.values()) {
      if (els.length < 2 || els.length > 8) continue;
      const card = cardFor(els, cands);
      out.push({
        kind: "choice", first: els[0], inputs: [], card,
        options: els.map((el, k) => ({ letter: String.fromCharCode(65 + k), text: clip(el.innerText || el.textContent, 600).replace(LEAD_RE, ""), input: null, el }))
      });
    }
    return out;
  }

  // free-writing questions: text boxes / text areas (never password, payment, search or sensitive fields)
  function textQuestions() {
    const D = AIA.detector;
    const fields = Array.from(document.querySelectorAll('textarea,input[type="text"],input:not([type])')).filter((el) =>
      !el.closest("[data-aia-overlay]") && !D.isSensitiveField(el) && !el.disabled && !el.readOnly && D.isVisible(el) &&
      !/search|email|user|login|name$/i.test((el.name || "") + " " + (el.getAttribute("aria-label") || "") + " " + (el.type === "search" ? "search" : "")));
    return fields.map((el) => ({ kind: "text", first: el, inputs: [], el, card: cardFor([el], fields), options: [] }));
  }

  function readQuestions() {
    const D = AIA.detector;
    const radios = Array.from(document.querySelectorAll('input[type="radio"]')).filter(
      (el) => !el.closest("[data-aia-overlay]") && !D.isSensitiveField(el) && !el.disabled && visible(el)
    );
    const boxes = Array.from(document.querySelectorAll('input[type="checkbox"]')).filter(
      (el) => !el.closest("[data-aia-overlay]") && !D.isSensitiveField(el) && !el.disabled && visible(el)
    );
    const multi = radioQuestions(boxes).map((q) => Object.assign(q, { multiple: true })); // 2-8 tick boxes together = multiple-select
    const used = [...radios, ...boxes];
    const raw = [...radioQuestions(radios), ...multi, ...clickableQuestions(used), ...textQuestions()]
      .sort((a, b) => before(a.first, b.first));
    return raw.map((q, i) => {
      let stem = clip(q.card ? q.card.innerText || q.card.textContent : "", 6000);
      q.options.forEach((o) => { if (o.text) stem = stem.replace(o.text, " "); });
      stem = stem.replace(/\b[A-H][\)\.]\s/g, " ").replace(/\s+/g, " ").trim().slice(0, 3000);
      const hint = /(select|choose|pick|mark|tick)\s+(all|two|three|2|3|more than one|multiple)|all that apply|more than one|one or more|\(choose\s+\d\)|select\s+\d/i.test(stem);
      const multiple = q.kind === "choice" && (q.multiple || (hint && !q.inputs.some((x) => x.type === "radio")));
      return Object.assign(q, { index: i, number: String(i + 1), multiple, question: AIA.reader.redact(stem) });
    });
  }

  const answeredOf = (q) => q.kind === "text" ? !!q.el.value : q.inputs.length ? q.inputs.some((x) => x.checked) : false;
  const pub = (q) => ({
    index: q.index, number: q.number, kind: q.kind, question: q.question, multiple: !!q.multiple,
    options: q.options.map((o) => ({ letter: o.letter, text: AIA.reader.redact(o.text) })),
    answered: answeredOf(q)
  });

  function detect() { return { ok: true, count: readQuestions().length }; }

  function list() {
    return { ok: true, questions: readQuestions().map((q) => ({ index: q.index, number: q.number, kind: q.kind, answered: answeredOf(q) })) };
  }

  function read(index) {
    const q = readQuestions()[index];
    if (!q) return { ok: false, error: "Question " + (index + 1) + " is not on the page." };
    if (!q.question) return { ok: false, error: "Could not read question " + (index + 1) + "." };
    return { ok: true, question: pub(q) };
  }

  async function scroll(index) {
    const q = readQuestions()[index];
    if (!q) return { ok: false, error: "Question " + (index + 1) + " is not on the page." };
    (q.card || q.first).scrollIntoView({ block: "start", behavior: "smooth" });
    await sleep(500);
    return { ok: true };
  }

  const snap = (el) => [el, ...el.querySelectorAll("*")].map((e) => (e.className && e.className.toString()) + (e.getAttribute("aria-checked") || "") + (e.getAttribute("aria-selected") || "")).join("|");

  const isOn = (o) => (o.input ? o.input.checked : o.el.getAttribute("aria-checked") === "true" || o.el.getAttribute("aria-selected") === "true");

  async function pressOption(q, opt) {
    opt.el.scrollIntoView({ block: "center", behavior: "smooth" });
    await sleep(300);
    if (opt.input) {
      const was = opt.input.checked;
      opt.input.click();
      await sleep(150);
      if (opt.input.checked === was) {
        const label = (opt.input.labels && opt.input.labels[0]) || opt.input.closest("label") || opt.input.parentElement;
        if (label) label.click();
        await sleep(150);
      }
      return opt.input.checked !== was;
    }
    const b = snap(q.card || opt.el);
    const was = isOn(opt);
    opt.el.click();
    await sleep(400);
    return snap(q.card || opt.el) !== b || isOn(opt) !== was;
  }

  async function select(index, letters) {
    const q = readQuestions()[index];
    if (!q || q.kind !== "choice") return { ok: false, error: "Question " + (index + 1) + " has no options to tick." };
    const wanted = (Array.isArray(letters) ? letters : []).filter((l) => q.options.some((o) => o.letter === l));
    if (!wanted.length) return { ok: false, error: "No valid option to select." };
    const chosen = q.multiple ? [...new Set(wanted)] : wanted.slice(0, 1); // one answer unless the question is multiple-select
    const failed = [];
    for (const opt of q.options) {
      const want = chosen.includes(opt.letter);
      if (!q.multiple) { if (!want) continue; if (isOn(opt)) continue; }
      else if (want === isOn(opt)) continue; // already right: ticked when it should be, clear when it should be
      if (!(await pressOption(q, opt)) || (q.multiple && isOn(opt) !== want)) failed.push(opt.letter);
    }
    return failed.length
      ? { ok: false, error: "The page did not accept option " + failed.join(", ") + "." }
      : { ok: true, message: "Selected " + chosen.join(", ") + ". Nothing was submitted." };
  }

  async function fill(index, text) {
    const q = readQuestions()[index];
    if (!q || q.kind !== "text") return { ok: false, error: "Question " + (index + 1) + " has no text box." };
    if (typeof text !== "string" || !text.trim() || text.length > 5000) return { ok: false, error: "No usable text to type." };
    const el = q.el;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    await sleep(350);
    el.focus();
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return el.value === text ? { ok: true, message: "Typed the answer. Nothing was submitted." } : { ok: false, error: "The page did not accept the text." };
  }

  // ------------------------------------------------ moving to the next question (Next / Save & Next / arrow icon)
  // Finds the page's own forward control and clicks ONLY that. Never Submit, Finish, Check, Previous, Skip...
  const NAV_BAD = /\b(submit|finish|end|check|previous|prev|back|explain|report|reset|clear|answer|review|bookmark|skip|exit|quit|discuss|solution|workspace|hint|test)\b/i;
  const ARROWS = "\u2192\u203a\u00bb>\u25b6\u276f\u279c\u27a1\u27e9\u25b8";
  const ARROW_ONLY = new RegExp("^[" + ARROWS + "\\s]+$");
  const NEXT_WORDS = /^(save\s*(&|and)\s*next|next(\s+question)?|go to (the )?next( question)?|continue)$/i;
  const FWD_ICON = /(arrow|chevron|caret|angle)[-_ ]?(right|forward)|right[-_ ]?(arrow|chevron|caret|angle)|(^|[-_ \/#])(next|forward)([-_ ]|$)|\bfa-(arrow|chevron|angle|caret)-right\b/i;
  const BACK_ICON = /(left|prev|previous|back|backward)/i;

  function iconHints(el) {
    const parts = [el.getAttribute("aria-label"), el.getAttribute("title"), el.getAttribute("data-testid"), el.getAttribute("data-icon"), el.className && el.className.baseVal === undefined ? el.className : ""];
    el.querySelectorAll("svg, i, span, img, use").forEach((c, k) => {
      if (k > 6) return;
      parts.push(c.getAttribute("aria-label"), c.getAttribute("title"), c.getAttribute("data-icon"), c.getAttribute("alt"), c.getAttribute("href"), c.getAttribute("xlink:href"),
        typeof c.className === "string" ? c.className : c.getAttribute("class"));
    });
    return parts.filter(Boolean).join(" ");
  }

  /** The forward control: { el, score, label } or null. score: 3 Save&Next, 2 Next text, 1 arrow icon. */
  function findNext() {
    const D = AIA.detector;
    const sel = 'button,a,[role="button"],input[type="button"],input[type="submit"],[tabindex],[class*="next" i],[class*="arrow" i],[class*="chevron" i],[aria-label*="next" i],[title*="next" i]';
    let best = null, blocked = false;
    const why = []; // why next-looking controls were refused (shown to the user when nothing is found)
    for (const el of document.querySelectorAll(sel)) {
      if (el.closest("[data-aia-overlay]")) continue;
      // every name the control has: label, tooltip, visible text
      const names = [el.getAttribute("aria-label"), el.getAttribute("title"), el.value, el.innerText, el.textContent].map((x) => clip(x || "", 60)).filter(Boolean);
      const stripped = names.map((n) => n.replace(new RegExp("[" + ARROWS + "]", "g"), "").trim());
      const nameHit = stripped.find((n) => NEXT_WORDS.test(n));
      const arrowOnly = !stripped.some(Boolean) || names.some((n) => ARROW_ONLY.test(n));
      const hints = iconHints(el);
      const iconHit = arrowOnly && FWD_ICON.test(hints) && !BACK_ICON.test(hints.replace(/forward/gi, ""));
      if (!nameHit && !iconHit && !(names.some((n) => ARROW_ONLY.test(n)))) continue;
      const tag = clip(names[0] || "(icon)", 30);
      if (!D.isVisible(el)) { why.push(tag + ": hidden"); continue; }
      if (el.disabled || el.getAttribute("aria-disabled") === "true") { why.push(tag + ": disabled"); continue; }
      const r = el.getBoundingClientRect();
      if (!nameHit && (r.width > 260 || r.height > 120)) { why.push(tag + ": too big"); continue; }
      let score, label;
      if (nameHit && /^save\s*(&|and)\s*next$/i.test(nameHit)) { score = 3; label = '"' + nameHit + '" button'; }
      else if (nameHit) { score = 2; label = '"' + nameHit + '" button'; }
      else { score = 1; label = "forward arrow icon"; }
      if (NAV_BAD.test(String(nameHit || "").replace(/save\s*(&|and)\s*next/i, ""))) { why.push(tag + ": looks like submit/previous"); continue; }
      // an outer wrapper that merely contains the real control is skipped, the inner one is used
      if (el.querySelector('button,a,[role="button"]') && !nameHit) continue;
      if (el.tagName === "A") {
        const h = el.getAttribute("href") || "";
        if (h && !/^(#|javascript:)/i.test(h)) { blocked = true; why.push(tag + ": link to another page"); continue; }
      }
      if (!best || score > best.score || (score === best.score && r.top >= best.top)) best = { el, score, label, top: r.top };
    }
    if (!best) return { blocked, why };
    return best;
  }

  const signature = () => readQuestions().map((q) => q.question.slice(0, 80) + "|" + q.options.map((o) => o.text.slice(0, 20)).join(",")).join("##");

  async function next() {
    const f = findNext();
    if (!f || !f.el) {
      const all = Array.from(document.querySelectorAll('button,a,[role="button"],input[type="button"]'))
        .filter((e) => !e.closest("[data-aia-overlay]") && AIA.detector.isVisible(e))
        .map((e) => clip(e.getAttribute("aria-label") || e.innerText || e.value || e.getAttribute("title") || "(icon)", 30));
      const likely = all.filter((t) => /next|continue|\u2192|\u203a|\u00bb/i.test(t));
      const rest = all.filter((t) => !likely.includes(t)).slice(0, 10);
      return { ok: false, error: "No Next / Save & Next button or arrow icon found." +
        (f && f.why && f.why.length ? " Refused: " + f.why.slice(0, 4).join("; ") + "." : "") +
        " Buttons: " + ([...likely, ...rest].join(" | ") || "none") + "." };
    }
    const sig = signature();
    f.el.scrollIntoView({ block: "center", behavior: "smooth" });
    await sleep(400);
    f.el.click();
    for (let i = 0; i < 12; i++) { // up to ~3s for the page to show the next question
      await sleep(250);
      if (signature() !== sig) return { ok: true, changed: true, label: f.label };
    }
    return { ok: true, changed: false, label: f.label };
  }

  AIA.quiz = { detect, list, read, scroll, select, fill, next, findNext };
})();
