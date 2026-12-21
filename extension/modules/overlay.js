// overlay.js - a small status / recommendation box on the page.
// Built with createElement + textContent only (no innerHTML). It lives in a CLOSED shadow
// root so page scripts cannot read it or click its buttons. Buttons also ignore clicks
// that are not real user clicks (event.isTrusted).
(() => {
  "use strict";
  const AIA = (globalThis.AIA = globalThis.AIA || {});
  if (AIA.overlay) return;

  let host = null;
  let box = null;

  const CSS = `
    .box{box-sizing:border-box;width:340px;max-height:60vh;overflow:auto;background:#14213d;color:#fff;
      font:13px/1.45 system-ui,sans-serif;padding:10px 12px;border-radius:8px;box-shadow:0 2px 12px rgba(0,0,0,.4)}
    .title{font-weight:600;margin-bottom:4px}
    .line{white-space:pre-wrap;margin:2px 0}
    .row{display:flex;gap:6px;margin-top:8px;justify-content:flex-end}
    button{font:inherit;cursor:pointer;border:0;border-radius:5px;padding:5px 10px;background:#fca311;color:#14213d}
    button.sec{background:#3a4a6b;color:#fff}`;

  function ensure() {
    if (host && host.isConnected) return;
    host = document.createElement("div");
    host.setAttribute("data-aia-overlay", "1");
    host.style.cssText = "all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CSS;
    box = document.createElement("div");
    box.className = "box";
    root.append(style, box);
    document.documentElement.appendChild(host);
  }

  /** show({ title, lines: [string], actions: [{ label, secondary, onClick }] }) */
  function show(opts) {
    ensure();
    box.replaceChildren();
    const t = document.createElement("div");
    t.className = "title";
    t.textContent = opts.title || "AI Page Assistant";
    box.append(t);
    (opts.lines || []).forEach((l) => {
      const d = document.createElement("div");
      d.className = "line";
      d.textContent = l;
      box.append(d);
    });
    const actions = opts.actions || [];
    if (actions.length) {
      const row = document.createElement("div");
      row.className = "row";
      actions.forEach((a) => {
        const b = document.createElement("button");
        b.textContent = a.label;
        if (a.secondary) b.className = "sec";
        b.addEventListener("click", (ev) => {
          if (!ev.isTrusted) return; // a web page cannot press this for the user
          a.onClick();
        });
        row.append(b);
      });
      box.append(row);
    }
    host.style.display = "block";
  }

  function hide() {
    if (host) host.style.display = "none";
  }

  AIA.overlay = { show, hide };
})();
