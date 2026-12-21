// Runs in the PAGE's own JavaScript world (needed to reach the code editor object).
// Supports Monaco (HackerRank, LeetCode...), Ace (GeeksforGeeks...), CodeMirror 5 and 6.
// It can only read the editor text and put text into it. No Run/Submit code.
(() => {
  const VERSION = 5;
  if (window.__gfgAceBridge >= VERSION) return;
  if (window.__gfgAceOff) window.__gfgAceOff(); // an older copy may still be listening: switch it off
  window.__gfgAceBridge = VERSION;

  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0;

  // each adapter: { get() -> { code, mode }, set(code) }
  function findEditor() {
    try {
      const m = window.monaco && window.monaco.editor;
      if (m && m.getEditors) {
        const eds = m.getEditors();
        const ed = eds.find((e) => shown(e.getDomNode && e.getDomNode())) || eds[0];
        if (ed && ed.getModel()) {
          return {
            get: () => ({ code: ed.getValue(), mode: ed.getModel().getLanguageId ? ed.getModel().getLanguageId() : "" }),
            set: (code) => {
              ed.pushUndoStop();
              ed.executeEdits("ai-page-assistant", [{ range: ed.getModel().getFullModelRange(), text: code, forceMoveMarkers: true }]);
              ed.pushUndoStop();
            }
          };
        }
      }
    } catch (e) { /* try the next kind */ }
    try {
      const el = document.querySelector(".ace_editor");
      if (el && window.ace) {
        const ed = window.ace.edit(el);
        return {
          get: () => ({ code: ed.getValue(), mode: ed.session.getMode().$id || "" }),
          set: (code) => { ed.selectAll(); ed.insert(code, true); ed.clearSelection(); ed.moveCursorTo(0, 0); } // true = as pasted: no auto-indent
        };
      }
    } catch (e) { /* next */ }
    try {
      const el = document.querySelector(".CodeMirror");
      const cm = el && el.CodeMirror;
      if (cm) {
        return {
          get: () => { const o = cm.getOption("mode"); return { code: cm.getValue(), mode: typeof o === "string" ? o : (o && (o.name || "")) || "" }; },
          set: (code) => cm.setValue(code)
        };
      }
    } catch (e) { /* next */ }
    try {
      const el = document.querySelector(".cm-content");
      const view = el && ((el.cmView && (el.cmView.view || (el.cmView.rootView && el.cmView.rootView.view))) || (el.cmTile && el.cmTile.view));
      if (view && view.state && view.dispatch) {
        return {
          get: () => ({ code: view.state.doc.toString(), mode: "" }),
          set: (code) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: code } })
        };
      }
    } catch (e) { /* none found */ }
    // Monaco without a global (bundled editors, e.g. HackerRank): work through the editor's own page elements
    try {
      const root = Array.from(document.querySelectorAll(".monaco-editor")).find(shown);
      const input = root && root.querySelector("textarea.inputarea, textarea");
      if (root && input) {
        const lines = () => Array.from(root.querySelectorAll(".view-lines .view-line"))
          .sort((a, b) => parseFloat(a.style.top || 0) - parseFloat(b.style.top || 0))
          .map((l) => (l.textContent || "").replace(/\u00a0/g, " ")).join("\n");
        return {
          get: () => ({ code: lines(), mode: root.getAttribute("data-mode-id") || "" }),
          set: (code) => {
            input.focus();
            const key = (type) => input.dispatchEvent(new KeyboardEvent(type, { key: "a", code: "KeyA", keyCode: 65, which: 65, ctrlKey: true, bubbles: true, cancelable: true }));
            key("keydown"); key("keyup"); // select everything in the editor
            const dt = new DataTransfer();
            dt.setData("text/plain", code);
            input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
          },
          // only the visible lines exist on the page, so check that the start of the new code is showing
          verify: (code) => {
            const first = code.split("\n").map((l) => l.trim()).find(Boolean) || "";
            return !first || lines().replace(/\s+/g, " ").includes(first.replace(/\s+/g, " ").slice(0, 40));
          }
        };
      }
    } catch (e) { /* none found */ }
    return null;
  }

  const same = (a, b) => String(a).replace(/\r\n?/g, "\n").trim() === String(b).replace(/\r\n?/g, "\n").trim();

  const onMessage = (e) => {
    const m = e.data;
    if (e.source !== window || !m || m.src !== "gfg-asst-req") return;
    const reply = (extra) => window.postMessage({ src: "gfg-asst-res", id: m.id, ...extra }, "*");
    try {
      const ed = findEditor();
      if (!ed) return reply({ ok: false, error: "Code editor not found on this page." });
      if (m.type === "get") {
        const g = ed.get();
        reply({ ok: true, code: g.code, mode: g.mode });
      } else if (m.type === "set") {
        const code = String(m.code);
        ed.set(code); // goes through the editor's normal edit path (Ctrl+Z undoes it)
        let tries = 0, ok = 0;
        const check = () => {
          const now = findEditor();
          if (now && (now.verify ? now.verify(code) : same(now.get().code, code))) { if (++ok >= 3) return reply({ ok: true, persisted: true }); return setTimeout(check, 500); }
          if (++tries > 6) return reply({ ok: false, error: "The page keeps resetting the editor. The code was not kept." });
          ok = 0; ed.set(code); setTimeout(check, 500); // the page reverted it: put it back
        };
        setTimeout(check, 400);
      }
    } catch (err) {
      reply({ ok: false, error: "The code editor refused the change: " + (err && err.message ? err.message : err) });
    }
  };
  window.addEventListener("message", onMessage);
  window.__gfgAceOff = () => window.removeEventListener("message", onMessage);
})();
