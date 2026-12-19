const $ = (id) => document.getElementById(id);

async function showKeyState() {
  const { geminiKey } = await chrome.storage.local.get("geminiKey");
  $("keystate").textContent = geminiKey ? "Key saved on this PC." : "No key saved yet.";
}

$("save").onclick = async () => {
  const value = $("key").value.trim();
  if (!value) { $("keystate").textContent = "Paste your key first."; return; }
  await chrome.storage.local.set({ geminiKey: value });
  $("key").value = "";
  showKeyState();
};

async function sendToTab(message) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    $("msg").textContent = "No active tab found.";
    return null;
  }
  // Only refuse when Chrome shows us the address AND it is not a GFG quiz page.
  if (tab.url && !/^https:\/\/www\.geeksforgeeks\.org\/quizzes\//.test(tab.url)) {
    $("msg").textContent = "Open a GFG quiz page (geeksforgeeks.org/quizzes/...) first.";
    return null;
  }
  try {
    const reply = await chrome.tabs.sendMessage(tab.id, message);
    if (!reply) $("msg").textContent = "The page did not answer. Reload the quiz page (F5) and try again.";
    return reply;
  } catch (e) {
    $("msg").textContent = "Could not reach the page: reload the quiz page (F5), then try again.";
    return null;
  }
}

$("start").onclick = async () => {
  const r = await sendToTab({ type: "start", autoScroll: $("scroll").checked });
  if (r) $("msg").textContent = "Running. Watch the box at the bottom-right of the page.";
};

$("stop").onclick = async () => {
  const r = await sendToTab({ type: "stop" });
  if (r) $("msg").textContent = "Stopped.";
};

showKeyState();

// As soon as the popup opens, check the connection to the page and say what we find.
(async () => {
  const r = await sendToTab({ type: "status" });
  if (r) {
    $("msg").textContent = "Connected to the page. " + r.questions + " question(s) on screen. " +
      (r.running ? "Running." : "Press Start.");
  }
})();
