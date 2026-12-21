// page-reader.js - turns the current page into a small, privacy-safe summary object.
// Content-script module. Runs only after the user activates the extension.
//
// What it NEVER reads: form-control values (input / textarea / select), hidden elements,
// scripts and styles, iframes. Text that looks like a secret (tokens, keys, card numbers)
// is redacted before it can leave the page. The URL is reduced to origin + path (no
// query string or fragment, which often hold tokens).
(() => {
  "use strict";
  const AIA = (globalThis.AIA = globalThis.AIA || {});
  if (AIA.reader) return;

  const clip = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);

  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CANVAS", "IFRAME", "OBJECT", "EMBED", "HEAD",
    "INPUT", "TEXTAREA", "SELECT", "OPTION", "DATALIST", "AUDIO", "VIDEO"
  ]);

  // ------------------------------------------------ redaction
  function luhnOk(digits) {
    let sum = 0, alt = false;
    for (let i = digits.length - 1; i >= 0; i--) {
      let n = digits.charCodeAt(i) - 48;
      if (alt) { n *= 2; if (n > 9) n -= 9; }
      sum += n;
      alt = !alt;
    }
    return sum % 10 === 0;
  }

  function redact(text) {
    return String(text)
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[redacted private key]")
      .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}\b/g, "[redacted token]")
      .replace(/\bAIza[0-9A-Za-z_-]{30,}/g, "[redacted key]")
      .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[redacted key]")
      .replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}\b/g, "[redacted key]")
      .replace(/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, "[redacted key]")
      .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, "[redacted key]")
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, "Bearer [redacted]")
      .replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => {
        const d = m.replace(/[ -]/g, "");
        return d.length >= 13 && d.length <= 19 && luhnOk(d) ? "[redacted card number]" : m;
      });
  }

  function safeUrl(u) {
    try {
      const x = new URL(u, location.href);
      return x.origin + x.pathname;
    } catch {
      return "";
    }
  }

  // ------------------------------------------------ visible text
  function readText(maxChars) {
    const out = [];
    let len = 0;
    let truncated = false;
    const limit = maxChars + 500;

    const walk = (node) => {
      if (truncated) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node.nodeValue.replace(/\s+/g, " ");
        if (t.trim()) {
          out.push(t);
          len += t.length;
          if (len > limit) truncated = true;
        }
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node;
      if (SKIP_TAGS.has(el.tagName.toUpperCase())) return;
      if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("data-aia-overlay")) return;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return;
      const block = !cs.display.startsWith("inline") && cs.display !== "contents";
      if (block || el.tagName === "BR") out.push("\n");
      if (el.shadowRoot) el.shadowRoot.childNodes.forEach(walk);
      el.childNodes.forEach(walk);
      if (block) out.push("\n");
    };

    walk(document.body || document.documentElement);
    const text = out.join("")
      .replace(/[ \t]+/g, " ")
      .replace(/ ?\n ?/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (text.length > maxChars) truncated = true;
    return { text: redact(text.slice(0, maxChars)), truncated };
  }

  /** options: { maxChars } -> page summary */
  function read(options) {
    const maxChars = Math.max(1000, Math.min(30000, (options && options.maxChars) || 12000));
    const detector = AIA.detector;
    const headings = [];
    document.querySelectorAll('h1,h2,h3,h4,[role="heading"]').forEach((h) => {
      if (headings.length >= 60 || !detector.isVisible(h)) return;
      const text = clip(h.textContent, 160);
      if (!text) return;
      const level = /^H[1-4]$/.test(h.tagName) ? +h.tagName[1] : +h.getAttribute("aria-level") || 2;
      headings.push({ id: AIA.registry.idFor(h, "s"), level, text: redact(text) });
    });

    const codeBlocks = [];
    document.querySelectorAll("pre").forEach((p) => {
      if (codeBlocks.length >= 8 || !detector.isVisible(p)) return;
      const t = (p.innerText || "").trim();
      if (t) codeBlocks.push(redact(t.slice(0, 1500)));
    });

    const meta = document.querySelector('meta[name="description"]');
    const selection = redact(clip(String(getSelection ? getSelection() : ""), 2000));
    const { text, truncated } = readText(maxChars);
    return {
      url: safeUrl(location.href),
      title: redact(clip(document.title, 200)),
      description: redact(clip(meta && meta.content, 300)),
      language: document.documentElement.lang || "",
      selection,
      headings,
      text,
      codeBlocks,
      truncated
    };
  }

  AIA.reader = { read, redact, safeUrl };
})();
