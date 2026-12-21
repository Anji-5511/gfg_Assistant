// action-controller.js - performs ONE approved action on the page.
// Content-script module.
//
// The AI only ever proposes { type, target_id, value }. This file re-validates that
// proposal against the real page right before acting. It contains no eval and runs no
// code from the AI. Risk is decided here from the real element, not from AI text.
(() => {
  "use strict";
  const AIA = (globalThis.AIA = globalThis.AIA || {});
  if (AIA.actions) return;

  // Site adapters can add guards: (el, action) => string reason to REFUSE, or null.
  AIA.guards = AIA.guards || [];

  const TYPES = ["click", "fill", "select", "check", "scroll_to"];
  const ID_RE = /^[es]\d{1,6}$/;
  const FILLABLE_TYPES = new Set(["text", "search", "email", "url", "tel", "number", "date", "datetime-local", "month", "week", "time"]);

  const fail = (code, error) => ({ ok: false, code, error });
  const clip = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);

  function validate(action) {
    if (!action || typeof action !== "object") return fail("invalid", "No action given.");
    if (!TYPES.includes(action.type)) return fail("invalid", "Unknown action type.");
    if (typeof action.target_id !== "string" || !ID_RE.test(action.target_id)) return fail("invalid", "Bad target id.");
    if (action.type !== "scroll_to" && !action.target_id.startsWith("e")) return fail("invalid", "That target cannot be used for this action.");
    if (action.type === "fill" && (typeof action.value !== "string" || !action.value || action.value.length > 2000)) {
      return fail("invalid", "Nothing (or too much) to type.");
    }
    if (action.type === "select" && (typeof action.value !== "string" || !action.value || action.value.length > 200)) {
      return fail("invalid", "No option given.");
    }
    return { ok: true };
  }

  function isDisabled(el) {
    return !!el.disabled || el.getAttribute("aria-disabled") === "true";
  }

  /** Find the element and check that this action is allowed on it. */
  function resolve(action) {
    const v = validate(action);
    if (!v.ok) return v;
    const D = AIA.detector;
    const el = AIA.registry.get(action.target_id);
    if (!el) return fail("target_not_found", "That element is no longer on the page.");
    if (!D.isVisible(el)) return fail("not_visible", "That element is not visible any more.");
    if (action.type === "scroll_to") return { ok: true, el };
    if (isDisabled(el)) return fail("disabled", "That control is disabled.");

    const risk = D.classifyRisk(el, action.type);
    if (risk.level === "blocked") return fail("sensitive_field", risk.reason + " The assistant never touches these.");

    for (const guard of AIA.guards) {
      const reason = guard(el, action);
      if (reason) return fail("blocked_by_adapter", reason);
    }

    const tag = el.tagName;
    if (action.type === "click") {
      if (tag === "A" && /^\s*javascript:/i.test(el.getAttribute("href") || "")) {
        return fail("unsafe_link", "Links that run scripts are never clicked.");
      }
    } else if (action.type === "fill") {
      const ok = tag === "TEXTAREA" || el.isContentEditable || (tag === "INPUT" && FILLABLE_TYPES.has((el.type || "text").toLowerCase()));
      if (!ok) return fail("not_fillable", "That control cannot be typed into.");
      if (el.readOnly) return fail("not_fillable", "That field is read-only.");
    } else if (action.type === "select") {
      if (tag !== "SELECT") return fail("not_selectable", "That is not a standard drop-down list.");
    } else if (action.type === "check") {
      const role = (el.getAttribute("role") || "").toLowerCase();
      const ok = (tag === "INPUT" && ["checkbox", "radio"].includes((el.type || "").toLowerCase())) || role === "checkbox" || role === "switch" || role === "radio";
      if (!ok) return fail("not_checkable", "That is not a checkbox or radio button.");
    }
    return { ok: true, el, risk };
  }

  /** Human-readable preview, built from the REAL element (not from AI text). */
  function describe(action) {
    const r = resolve(action);
    if (!r.ok) return r;
    const D = AIA.detector;
    const label = D.labelFor(r.el);
    const kind = D.kindOf(r.el);
    let summary;
    switch (action.type) {
      case "scroll_to": summary = 'Scroll to "' + label + '"'; break;
      case "fill": summary = 'Type "' + clip(action.value, 80) + '" into the field "' + label + '"'; break;
      case "select": summary = 'Choose "' + clip(action.value, 60) + '" in the list "' + label + '"'; break;
      case "check": summary = (action.value === "false" ? "Untick" : "Tick") + ' "' + label + '"'; break;
      default: {
        summary = "Click the " + kind + ' "' + label + '"';
        if (kind === "link") {
          const href = D.safeHref(r.el);
          if (href) summary += " (goes to " + href + ")";
        }
      }
    }
    const risk = r.risk || { level: "low", reason: "Only scrolls the page." };
    return { ok: true, summary, label, risk };
  }

  // ------------------------------------------------ performing
  function highlight(el) {
    const prev = el.style.outline;
    el.style.outline = "3px solid #f59e0b";
    setTimeout(() => { el.style.outline = prev; }, 1500);
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(el, value); // works with React/Vue controlled inputs
  }

  /** ctx: { expectedUrl } - the page address the user saw when approving */
  function execute(action, ctx) {
    const expected = ctx && ctx.expectedUrl;
    if (expected && AIA.reader.safeUrl(location.href) !== expected) {
      return fail("page_changed", "The page changed since this was proposed. Nothing was done.");
    }
    const r = resolve(action);
    if (!r.ok) return r;
    const el = r.el;
    try {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      if (action.type === "scroll_to") {
        highlight(el);
        return { ok: true, message: "Scrolled to it." };
      }
      highlight(el);
      if (action.type === "click") {
        el.click();
        return { ok: true, message: "Clicked." };
      }
      if (action.type === "fill") {
        el.focus();
        if (el.isContentEditable) el.textContent = action.value;
        else setNativeValue(el, action.value);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, message: "Typed the text." };
      }
      if (action.type === "select") {
        const want = action.value.trim().toLowerCase();
        const opt = Array.from(el.options).find(
          (o) => o.value.toLowerCase() === want || o.textContent.trim().toLowerCase() === want
        );
        if (!opt) return fail("option_not_found", "That option is not in the list.");
        el.value = opt.value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ok: true, message: "Chose the option." };
      }
      if (action.type === "check") {
        const want = action.value !== "false";
        const now = el.tagName === "INPUT" ? !!el.checked : el.getAttribute("aria-checked") === "true";
        if (now !== want) el.click();
        return { ok: true, message: want ? "Ticked." : "Unticked." };
      }
    } catch (e) {
      return fail("exception", "The page did not allow that: " + (e && e.message ? e.message : e));
    }
    return fail("invalid", "Unsupported action.");
  }

  AIA.actions = { validate, describe, execute };
})();
