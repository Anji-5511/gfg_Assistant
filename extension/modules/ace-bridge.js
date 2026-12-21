// Runs in the PAGE's own JavaScript world (needed to reach GFG's Ace editor).
// It can only read the editor text and put text into it. No Run/Submit code.
(() => {
  const VERSION = 3;
  if (window.__gfgAceBridge >= VERSION) return;
  // an older copy (before an extension reload) may still be listening: switch it off
  if (window.__gfgAceOff) window.__gfgAceOff();
  window.__gfgAceBridge = VERSION;
  const editor = () => {
    const el = document.querySelector(".ace_editor");
    return el && window.ace ? window.ace.edit(el) : null;
  };
  const onMessage = (e) => {
    const m = e.data;
    if (e.source !== window || !m || m.src !== "gfg-asst-req") return;
    const reply = (extra) => window.postMessage({ src: "gfg-asst-res", id: m.id, ...extra }, "*");
    try {
      const ed = editor();
      if (!ed) return reply({ ok: false, error: "Code editor not found on this page." });
      if (m.type === "get") {
        reply({ ok: true, code: ed.getValue(), mode: ed.session.getMode().$id || "" });
      } else if (m.type === "set") {
        const code = String(m.code);
        const apply = () => { ed.selectAll(); ed.insert(code, true); ed.clearSelection(); ed.moveCursorTo(0, 0); };
        const stuck = () => ed.getValue().replace(/\r\n?/g, "\n").trim() === code.replace(/\r\n?/g, "\n").trim();
        apply(); // goes through Ace's normal edit path, so the page sees a real change (Ctrl+Z undoes it)
        let tries = 0;
        const check = () => {
          if (stuck()) { if (++tries >= 3) return reply({ ok: true, persisted: true }); return setTimeout(check, 500); }
          if (tries < 0 || ++tries > 6) return reply({ ok: false, error: "The page keeps resetting the editor. The code was not kept." });
          apply();
          setTimeout(check, 500);
        };
        setTimeout(check, 400);
      }
    } catch (e) {
      reply({ ok: false, error: "The code editor refused the change: " + (e && e.message ? e.message : e) });
    }
  };
  window.addEventListener("message", onMessage);
  window.__gfgAceOff = () => window.removeEventListener("message", onMessage);
})();
