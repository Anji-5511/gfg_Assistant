# AI Page Assistant (formerly "GFG Practice Quiz Assistant")

A Chrome extension (Manifest V3) that can **read the page you are on, answer questions about it, help with forms, and carry out multi-step tasks**, always with your confirmation. The original GeeksforGeeks practice helper is kept as a separate adapter.

```
ai_buddy/
├── extension/                  <- load this folder in Chrome
│   ├── manifest.json
│   ├── background.js           service worker: routing, per-tab state, confirm/execute loop
│   ├── content.js              tiny message router injected into the page (on demand)
│   ├── popup.html / .css / .js assistant UI
│   └── modules/
│       ├── ai-service.js       AI requests, prompts, response validation (service worker)
│       ├── page-reader.js      privacy-safe page summary + secret redaction     (page)
│       ├── element-detector.js interactive elements, ids, sensitivity, risk      (page)
│       ├── action-controller.js validates + performs ONE approved action         (page)
│       ├── overlay.js          small closed-shadow-DOM box used by GFG watch     (page)
│       ├── gfg-adapter.js      ALL GeeksforGeeks-specific code                   (page)
│       └── ace-bridge.js       reads/writes GFG's code editor (page's own world)
├── backend/                    optional proxy that keeps the Gemini key off your PC
│   ├── server.js  package.json  .env.example
├── *.py, start.bat, setup.bat  the older Python/Playwright tools (unchanged)
```

## 1. Install the extension

1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** and choose the `extension/` folder. Pin the icon.
3. After editing any file, press the reload arrow on the extension card, then reload the tab you are using.

There are **no** automatic content scripts. Nothing runs on a page until you click the icon and send a message.

## 2. Connect an AI (pick one)

Open the popup, click **Settings**. (Simplest: paste your Gemini key. The backend is under *Advanced*.)

### Option A: your own backend (recommended)
The Gemini key lives only on the server.

```bash
cd backend
copy .env.example .env        # (macOS/Linux: cp .env.example .env)
# edit .env:
#   GEMINI_API_KEY=...        from https://aistudio.google.com/apikey
#   EXTENSION_TOKEN=...       node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
node server.js                # needs Node 18+, no npm install required
```

In the extension: choose **Use my backend**, URL `http://localhost:8787`, paste the same token, **Save**, then **Test connection**.

| `.env` value | What it does |
|---|---|
| `GEMINI_API_KEY` | Your key. Never leaves the server. |
| `EXTENSION_TOKEN` | Shared secret the extension must send (min. 16 chars). |
| `ALLOWED_ORIGINS` | Optional. Set to `chrome-extension://<your extension id>` to accept only your extension. |
| `HOST` / `PORT` | Default `127.0.0.1:8787`. Only use `0.0.0.0` behind HTTPS. |
| `RATE_LIMIT_PER_MIN` | Requests per minute per client (default 30). |
| `GEMINI_MODELS` | Models tried in order. |

The backend checks the token, request size and rate, and never logs page text. Remote backends must use `https://`; plain `http://` is accepted only for `localhost`.

### Option B: your own Gemini key, directly
Choose **Call Gemini directly**, paste the key, **Save**. By default the key is kept **in memory only** (`chrome.storage.session`) and forgotten when Chrome closes. "Remember on this computer" stores it in `chrome.storage.local`, which is **not** a secure vault. Anyone with access to your Chrome profile can read it. Use a backend if that matters.

(Keys saved by older versions are moved to the "remembered" slot automatically.)

## 3. Using it

1. Open any normal website and click the extension icon.
2. Type a question or an instruction and press **Enter**. The first message connects to this tab and reads it (nothing is read before that).
3. If I propose to click, type or choose something, a **"Do you want me to do this?"** card appears. Nothing happens until you press **Yes**. Risky things (buy, submit, delete, send, sign out) show a red *Careful* warning.

That is all. Optional extras:

* **Plan multi-step tasks** (checkbox under the chat): for bigger goals, I first show a numbered plan, you press **Start the plan**, and I ask before every step. If a step fails, the run stops and says so; **Make a new plan** plans again from the page as it is now.
* **Stop** appears while I am working or waiting for you. It cancels the AI request and drops anything waiting for approval. **Clear chat** wipes this tab's conversation.

### GeeksforGeeks
On `geeksforgeeks.org` quiz or problem pages a small **GeeksforGeeks helper** box appears after your first message.

* **Quiz:** *Recommend the answer* shows the answer, explanation and confidence, then asks before selecting. *Suggest answers as I scroll* shows a box on the page with an **Apply** button (needs your real click). **Never submits.**
* **Problem:** *Give me a hint*, or *Write the code*, which shows the formatted code in the popup and inserts it into the editor only after you press **Yes** (Ctrl+Z undoes it). It never presses Compile & Run or Submit.

## 4. Testing checklist

Automated tests (mocked Chrome APIs, a mocked AI, a local test page, and the backend) covered most of this. To check by hand:

| # | Scenario | How |
|---|---|---|
| 1 | Loads | `chrome://extensions` shows no errors; popup opens. |
| 2 | GFG detected | Open a GFG quiz, Start: GFG panel appears. |
| 3 | Question extraction | *Recommend answer*: question with maths shows as `$...$`. |
| 4 | Explanation | Recommendation includes explanation + confidence. |
| 5 | Generic site | Open any article, Start, ask "Summarize this page". |
| 6 | Q&A | Ask a specific question about the page. |
| 7 | Elements | Assist: "What can I click here?" lists real controls. |
| 8 | Confirmation | Assist: "type hello in the search box": nothing happens until **Approve**. A "Buy / Submit / Delete" button shows the red *Sensitive action* warning. |
| 9 | Sensitive fields | On a login page ask "fill in the password": refused; field values are never in the AI request. |
| 10 | Unsupported pages | Press Start on `chrome://extensions` or the Web Store: a clear message appears. |
| 11 | API failure | Wrong key / backend stopped: a readable error, nothing breaks. |
| 12 | Other tabs | Only the tab you pressed Start on is read; check the popup *Access* pill says "this tab only". |
| 13 | Stop | Start a request, press **Stop** while "Thinking": it ends, late answers are discarded. |
| 14 | Navigation | With an action waiting, click a link: the proposal is cancelled and you are told. |

## 5. Security decisions

* **Least privilege.** Permissions: `storage`, `activeTab`, `scripting`, plus host access to `generativelanguage.googleapis.com`. Other hosts (your backend) are *optional* permissions requested only when you save a backend URL. No `<all_urls>`.
* **User activation only.** No manifest content scripts. Scripts are injected into the one tab you started, and only after you press Start. Nothing monitors other tabs or history.
* **Privacy by design.** The page reader skips form-control values, hidden elements, scripts and iframes; strips the URL to `origin + path` (query strings often contain tokens); and redacts keys, JWTs, bearer tokens, private keys and Luhn-valid card numbers. Password / payment / OTP-looking fields are flagged `sensitive`, never described and never touched. Text length is capped.
* **Prompt injection.** Page text is untrusted: it is sent inside marked data blocks with `<` escaped (so it cannot forge our tags), and the system prompt says never to obey it. More importantly, the page **cannot cause actions**: the AI can only *propose*, the service worker validates the schema and ids, you see a description built from the real element, and the page-side controller re-validates just before acting.
* **No AI code execution.** The AI returns JSON with `type` in `click / fill / select / check / scroll_to`. There is no `eval`, no dynamic script, no `innerHTML` anywhere. All UI uses `createElement` + `textContent`.
* **Risk is computed locally** from the real element (submit buttons, buy/delete/send/etc. wording, sign-out/checkout links, cross-site links), not from the AI. High-risk actions get a warning and a "Yes, do it" button. Every action except scrolling needs approval.
* **Message security.** Only the extension's own popup may approve, reject, connect or start anything; content scripts may send exactly one message type (`gfg:ask`, only while you have "watch" on); web pages cannot reach the worker at all. Approvals carry a one-time id.
* **Navigation safety.** A page load or address change cancels queued actions and (on a full load) disconnects. Executing also checks the page address matches what you approved.
* **Keys.** Never in the page or DOM. Direct mode: session memory by default. Backend mode: server only. The popup never receives stored secrets back, only "saved / not saved".

### Limitations
* The backend token is stored in `chrome.storage.local` (revocable, less valuable than the Gemini key). Treat the token like a password; rotate it by changing `.env`.
* `activeTab` access ends when the tab navigates; press Start again (reopen the popup if Chrome asks).
* Custom (non-`<select>`) drop-downs, canvas/iframe content, shadow-DOM-closed widgets and PDFs cannot be read or driven.
* The assistant cannot verify the AI's accuracy; recommendations can be wrong.
* The Ace bridge for GFG runs in the page's world, so a malicious page could feed it fake data. GFG's own page is the trust boundary there.
* `localhost` backends use plain HTTP; fine on your own machine, not across a network.

## 6. What changed from the original GFG assistant

| Before | Now |
|---|---|
| Content scripts injected on every GFG quiz/problem page | Nothing injected until you press Start; works on any http(s) page |
| GFG selectors inside `content.js` | Isolated in `modules/gfg-adapter.js`; generic modules have no site selectors |
| Watch loop **auto-selected** answers | Recommendation first; selecting needs your approval (Approve card or on-page **Apply**) |
| Key in `chrome.storage.local` | Session memory by default, optional backend proxy |
| Worker answered any message | Sender checks; content scripts restricted to one message type |
| Popup: key box + Start/Stop | Chat UI, three modes, plan view, confirmations, status, access/API indicators |
| Gemini only, one schema | Provider abstraction (backend / Gemini), structured JSON, validated actions, graceful 429/network/auth errors |
| (new) | Page reading with redaction, element detection, risk classification, task plans, stop/clear, navigation handling |

Preserved: GFG quiz detection, question/option extraction (incl. LaTeX), AI recommendations with explanation and confidence, optional scrolling, the multi-model Gemini fallback, and the GFG coding helper (now approval-based).

## 7. Older Python tools (optional)

These predate the approval design: modes 1-3 select answers on their own (they never submit).

* **First time:** double-click `setup.bat` (creates `venv`, installs `requirements.txt`).
* **Run:** double-click `start.bat`. It opens Chrome with remote debugging (port 9222, profile in `chrome-profile/`); open your quiz and sign in there. It uses `GEMINI_API_KEY` if set, otherwise the slower offline Qwen model (needs Ollama). Modes: `1` one question on screen (`assistant.py`), `2` whole quiz (`quiz_all.py`), `3` hands-free as you scroll (`watch.py`).

## 8. Troubleshooting

| What you see | Meaning / fix |
|---|---|
| "Chrome did not give this extension access to the page" | Close and reopen the popup on that tab (this grants access), then press Start. Some pages can never be read (PDFs, other extensions, the web store). |
| "Chrome does not allow extensions on chrome: pages" | Open a normal http(s) website. |
| "No Gemini API key is saved" | Settings: paste a key (direct mode is forgotten when Chrome closes unless you tick Remember) or set up the backend. |
| "The backend rejected the access token" | The token in Settings must equal `EXTENSION_TOKEN` in `backend/.env`. |
| "Cannot reach the backend" | Start `node server.js`; check the URL and port. |
| "rate-limiting requests" | Wait a minute; for the backend, raise `RATE_LIMIT_PER_MIN` or check your Gemini quota. |
| "All Gemini models failed" | 401/403 bad key, 404 model unavailable to your key, or the network blocks `generativelanguage.googleapis.com`. |
| GFG panel missing | You must press Start on a `/quizzes/` or `/problems/` page; reload the page after updating the extension. |
| Popup says it cannot reach the page | Reload the tab (F5), reopen the popup, press Start. |

## Notes
* For learning on practice material only. Do not use it on graded or proctored tests.
* The AI can be wrong. Read every answer, plan and piece of code before approving.
