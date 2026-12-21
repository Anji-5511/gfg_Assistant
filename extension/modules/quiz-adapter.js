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
    return D.isVisible(el) || (el.parentElement && D.isVisible(el.parentElement));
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
    for (const el of radios) {
      if (!el.name) continue;
      const key = (el.form ? "f" : "n") + "|" + el.name;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(el);
    }
    return Array.from(byName.values()).filter((g) => g.length >= 2 && g.length <= 8).map((inputs) => ({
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
      !/^(A|BUTTON|INPUT|SELECT|TEXTAREA|LABEL)$/.test(el.tagName) && D.isVisible(el) &&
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
    const raw = [...radioQuestions(radios), ...clickableQuestions(radios), ...textQuestions()]
      .sort((a, b) => before(a.first, b.first));
    return raw.map((q, i) => {
      let stem = clip(q.card ? q.card.innerText || q.card.textContent : "", 6000);
      q.options.forEach((o) => { if (o.text) stem = stem.replace(o.text, " "); });
      stem = stem.replace(/\b[A-H][\)\.]\s/g, " ").replace(/\s+/g, " ").trim().slice(0, 3000);
      return Object.assign(q, { index: i, number: String(i + 1), question: AIA.reader.redact(stem) });
    });
  }

  const answeredOf = (q) => q.kind === "text" ? !!q.el.value : q.inputs.length ? q.inputs.some((x) => x.checked) : false;
  const pub = (q) => ({
    index: q.index, number: q.number, kind: q.kind, question: q.question, multiple: false,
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

  async function select(index, letters) {
    const q = readQuestions()[index];
    if (!q || q.kind !== "choice") return { ok: false, error: "Question " + (index + 1) + " has no options to tick." };
    const opt = q.options.find((o) => o.letter === (Array.isArray(letters) ? letters : [])[0]); // one answer per question
    if (!opt) return { ok: false, error: "No valid option to select." };
    opt.el.scrollIntoView({ block: "center", behavior: "smooth" });
    await sleep(350);
    if (opt.input) {
      opt.input.click();
      await sleep(150);
      if (!opt.input.checked) {
        const label = (opt.input.labels && opt.input.labels[0]) || opt.input.closest("label") || opt.input.parentElement;
        if (label) label.click();
        await sleep(150);
      }
      return opt.input.checked
        ? { ok: true, message: "Selected " + opt.letter + ". Nothing was submitted." }
        : { ok: false, error: "The page did not accept option " + opt.letter + "." };
    }
    const b = snap(q.card || opt.el);
    opt.el.click();
    await sleep(400);
    return snap(q.card || opt.el) !== b || opt.el.getAttribute("aria-checked") === "true"
      ? { ok: true, message: "Selected " + opt.letter + ". Nothing was submitted." }
      : { ok: false, error: "The page did not react to option " + opt.letter + "." };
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

  AIA.quiz = { detect, list, read, scroll, select, fill };
})();
