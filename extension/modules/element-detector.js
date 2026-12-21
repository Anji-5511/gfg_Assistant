// element-detector.js - finds interactive elements on ANY page and classifies them.
// Content-script module (classic script, shares the isolated world via globalThis.AIA).
//
// Privacy: this file never reads what the user typed. For inputs it only reports
// whether the field is empty or filled. Password / payment / secret-looking fields are
// reported as `sensitive` with no other detail, and can never be filled.
(() => {
  "use strict";
  const AIA = (globalThis.AIA = globalThis.AIA || {});
  if (AIA.detector) return;

  // ------------------------------------------------ id registry (shared by all modules)
  // Elements get short ids (e1, e2... for controls, s1, s2... for headings). The page is
  // never modified; ids live in this script's memory only.
  const idByEl = new WeakMap();
  const refById = new Map();
  const counters = { e: 0, s: 0 };
  AIA.registry = {
    idFor(el, prefix) {
      const p = prefix === "s" ? "s" : "e";
      let id = idByEl.get(el);
      if (!id) {
        id = p + ++counters[p];
        idByEl.set(el, id);
        refById.set(id, new WeakRef(el));
      }
      return id;
    },
    get(id) {
      const ref = refById.get(id);
      const el = ref && ref.deref();
      return el && el.isConnected ? el : null;
    }
  };

  const clip = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    if (parseFloat(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  // ------------------------------------------------ sensitivity
  const SENSITIVE_RE = new RegExp(
    [
      "passw(or)?d", "passcode", "passphrase", "\\bpwd\\b", "secret", "token", "api[-_ ]?key", "\\botp\\b",
      "one[-_ ]?time", "\\bcvv\\b", "\\bcvc\\b", "\\bcsc\\b", "card[-_ ]?(number|no|num)\\b",
      "\\bcc[-_ ]?(num|number|exp|csc)", "credit[-_ ]?card", "\\biban\\b", "account[-_ ]?number",
      "routing[-_ ]?number", "\\bssn\\b", "social[-_ ]?security", "\\bpin\\b"
    ].join("|"),
    "i"
  );

  function isSensitiveField(el) {
    const tag = el.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return false;
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (type === "password" || type === "hidden" || type === "file") return true;
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    if (/(^|\s)(cc-|current-password|new-password|one-time-code)/.test(ac)) return true;
    const hay = [el.name, el.id, el.getAttribute("aria-label"), el.getAttribute("placeholder")].filter(Boolean).join(" ");
    return SENSITIVE_RE.test(hay);
  }

  // ------------------------------------------------ describing one element
  function kindOf(el) {
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute("role") || "").toLowerCase();
    if (tag === "a") return "link";
    if (tag === "select") return "select";
    if (tag === "textarea") return "textarea";
    if (tag === "input") {
      const t = (el.type || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (["submit", "button", "reset", "image"].includes(t)) return "button";
      return "input";
    }
    if (tag === "button" || role === "button" || role === "tab" || role === "menuitem") return "button";
    if (role === "link") return "link";
    if (role === "checkbox" || role === "switch") return "checkbox";
    if (role === "radio") return "radio";
    if (role === "combobox") return "select";
    if (el.isContentEditable) return "textarea";
    return "button";
  }

  function labelFor(el) {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return clip(aria, 80);
    const by = el.getAttribute("aria-labelledby");
    if (by) {
      const t = by.split(/\s+/).map((i) => (document.getElementById(i) || {}).textContent || "").join(" ");
      if (t.trim()) return clip(t, 80);
    }
    if (el.labels && el.labels.length) {
      const t = Array.from(el.labels).map((l) => l.textContent).join(" ");
      if (t.trim()) return clip(t, 80);
    }
    if (el.tagName === "INPUT") {
      const t = (el.type || "").toLowerCase();
      if (["submit", "button", "reset"].includes(t) && el.value) return clip(el.value, 80);
    }
    const ph = el.getAttribute("placeholder");
    if (ph && ph.trim()) return clip(ph, 80);
    const text = clip(el.innerText || el.textContent, 80);
    if (text) return text;
    const title = el.getAttribute("title");
    if (title && title.trim()) return clip(title, 80);
    const img = el.querySelector && el.querySelector("img[alt]");
    if (img && img.alt.trim()) return clip(img.alt, 80);
    if (el.tagName === "INPUT" && ["radio", "checkbox"].includes((el.type || "").toLowerCase())) {
      // options without a <label>: use the text next to the control (stop before another control)
      let best = "";
      let node = el;
      for (let i = 0; i < 4; i++) {
        node = node.parentElement;
        if (!node || node === document.body) break;
        const others = Array.from(node.querySelectorAll('input[type="radio"],input[type="checkbox"]')).filter((x) => x !== el);
        if (others.length) break;
        const t = clip(node.innerText || node.textContent, 80);
        if (t) best = t;
      }
      if (best) return best;
    }
    return "(no label)";
  }

  function safeHref(el) {
    try {
      const u = new URL(el.getAttribute("href") || "", location.href);
      if (!/^https?:$/.test(u.protocol)) return u.protocol; // e.g. "mailto:" / "javascript:" - never the content
      return u.origin + u.pathname;
    } catch {
      return "";
    }
  }

  // ------------------------------------------------ risk (decided here, never by the AI)
  const HIGH_WORDS = new RegExp(
    "\\b(submit|pay|payment|purchase|buy( now)?|order|checkout|place order|delete|remove|erase|destroy|" +
      "cancel (my )?(subscription|account|order)|unsubscribe|send|post|publish|reply|confirm|sign ?out|log ?out|" +
      "save|apply|transfer|withdraw|donate|subscribe|deactivate|close account|upgrade|authorize|allow|grant|" +
      "accept|agree|finish|end (test|quiz|exam))\\b",
    "i"
  );
  const HIGH_PATH = /(log-?out|sign-?out|delete|remove|checkout|payment|unsubscribe|deactivate)/i;

  /** -> { level: 'low' | 'medium' | 'high' | 'blocked', reason } */
  function classifyRisk(el, type) {
    if (type === "scroll_to") return { level: "low", reason: "Only scrolls the page." };
    if (type === "fill" || type === "select" || type === "check") {
      if (isSensitiveField(el)) return { level: "blocked", reason: "Sensitive field (password, payment or secret)." };
      return { level: "medium", reason: "Changes what is entered on the page." };
    }
    const kind = kindOf(el);
    const inputType = el.tagName === "INPUT" ? (el.type || "").toLowerCase() : "";
    if (inputType === "submit" || inputType === "image") return { level: "high", reason: "Submits a form." };
    if (el.tagName === "BUTTON" && el.type === "submit" && el.form) {
      return { level: "high", reason: "This is a submit button inside a form." };
    }
    const text = [labelFor(el), el.getAttribute("title"), el.getAttribute("name"), el.id].filter(Boolean).join(" ");
    if (HIGH_WORDS.test(text)) {
      return { level: "high", reason: "The label suggests it may send, buy, delete or change something." };
    }
    if (kind === "link") {
      let u = null;
      try { u = new URL(el.getAttribute("href") || "", location.href); } catch { /* ignore */ }
      if (u && /^https?:$/.test(u.protocol)) {
        if (HIGH_PATH.test(u.pathname)) return { level: "high", reason: "The link address suggests sign-out, delete or payment." };
        if (u.origin !== location.origin) return { level: "medium", reason: "Leaves this website." };
      }
      return { level: "low", reason: "Opens another page." };
    }
    if (kind === "checkbox" || kind === "radio") return { level: "medium", reason: "Changes a setting on the page." };
    return { level: "low", reason: "Clicks a control." };
  }

  // ------------------------------------------------ detection
  const SELECTOR = [
    "a[href]", "button", "input", "select", "textarea", "summary",
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
    '[role="tab"]', '[role="menuitem"]', '[role="combobox"]', "[onclick]", '[contenteditable=""]', '[contenteditable="true"]'
  ].join(",");

  function describe(el) {
    const kind = kindOf(el);
    const rect = el.getBoundingClientRect();
    const out = {
      id: AIA.registry.idFor(el, "e"),
      kind,
      label: labelFor(el),
      in_viewport: rect.bottom > 0 && rect.top < innerHeight
    };
    if (isSensitiveField(el)) {
      out.sensitive = true; // no label detail, no values: the AI cannot act on it
      out.label = "(sensitive field)";
      return out;
    }
    if (el.disabled || el.getAttribute("aria-disabled") === "true") out.disabled = true;
    if (el.required) out.required = true;
    if (el.form) out.in_form = true;
    if (kind === "link") out.href = safeHref(el);
    if (kind === "input" || kind === "textarea") {
      out.type = (el.type || "text").toLowerCase();
      const ph = el.getAttribute("placeholder");
      if (ph) out.placeholder = clip(ph, 60);
      out.filled = el.isContentEditable ? !!el.textContent.trim() : !!el.value; // never the value itself
    }
    if (kind === "checkbox" || kind === "radio") {
      out.checked = el.tagName === "INPUT" ? !!el.checked : el.getAttribute("aria-checked") === "true";
    }
    if (kind === "select" && el.tagName === "SELECT") {
      out.options = Array.from(el.options).slice(0, 15).map((o) => clip(o.textContent, 40));
      const sel = el.selectedOptions && el.selectedOptions[0];
      if (sel) out.selected = clip(sel.textContent, 40);
    }
    out.risk = classifyRisk(el, kind === "input" || kind === "textarea" ? "fill" : "click").level;
    return out;
  }

  /** options: { kinds: ['link'] | null, limit: number } */
  function detect(options) {
    const opts = options || {};
    const limit = Math.max(1, Math.min(120, opts.limit || 80));
    const kinds = Array.isArray(opts.kinds) ? opts.kinds : null;
    const seen = new Set();
    const items = [];
    for (const el of document.querySelectorAll(SELECTOR)) {
      if (seen.has(el) || el.closest("[data-aia-overlay]")) continue;
      seen.add(el);
      if (el.tagName === "INPUT" && (el.type || "").toLowerCase() === "hidden") continue;
      if (!isVisible(el)) continue;
      if (kinds && !kinds.includes(kindOf(el))) continue;
      items.push(el);
    }
    // controls on screen first, then the rest in document order
    const rank = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight ? 0 : 1; };
    const sorted = items.map((el, i) => ({ el, i, r: rank(el) })).sort((a, b) => a.r - b.r || a.i - b.i);
    const elements = sorted.slice(0, limit).map((x) => describe(x.el));
    return { elements, total: items.length, truncated: items.length > limit };
  }

  AIA.detector = { detect, describe, kindOf, labelFor, classifyRisk, isSensitiveField, isVisible, safeHref };
})();
