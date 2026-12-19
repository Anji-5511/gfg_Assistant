// Background worker: talks to Gemini. The API key never leaves this extension
// except in the request to Google.

const MODELS = [
  "gemini-3-flash-preview",
  "gemini-3.1-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-flash-latest",
  "gemini-3.5-flash"
];

const SCHEMA = {
  type: "OBJECT",
  properties: {
    answer: { type: "ARRAY", items: { type: "STRING" } },
    explanation: { type: "STRING" },
    confidence: { type: "INTEGER" }
  },
  required: ["answer", "explanation", "confidence"]
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callModel(model, key, prompt) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 45000); // give up on a hanging model
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: SCHEMA,
            temperature: 0.2
          }
        }),
        signal: ctrl.signal
      }
    );
    if (!res.ok) {
      const err = new Error("HTTP " + res.status);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const parts = data.candidates[0].content.parts;
    const text = parts.filter((p) => !p.thought).map((p) => p.text || "").join("");
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

async function ask(prompt) {
  const { geminiKey } = await chrome.storage.local.get("geminiKey");
  if (!geminiKey) {
    return { ok: false, error: "No Gemini key saved. Open the extension popup and save your key." };
  }
  let lastError = null;
  for (const model of MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = await callModel(model, geminiKey, prompt);
        return { ok: true, result, model };
      } catch (e) {
        lastError = e;
        if ((e.status === 500 || e.status === 503) && attempt === 1) {
          await sleep(4000); // busy: one retry, then the next model
          continue;
        }
        break;
      }
    }
  }
  return { ok: false, error: "All Gemini models failed (" + lastError + ")" };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "ask") {
    ask(msg.prompt).then(sendResponse);
    return true; // keep the channel open for the async answer
  }
});
