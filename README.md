# GFG Practice Quiz Assistant

A learning aid for **GeeksforGeeks practice quizzes**. It reads the question on screen, asks an AI model for the answer, **selects** the recommended option and can scroll to the next question.
It **never clicks Submit**. The AI can be wrong, so check every answer yourself.

There are two ways to use it:

| | Chrome extension (recommended) | Python scripts |
|---|---|---|
| Where | `extension/` folder | `start.bat` + `*.py` |
| AI | Gemini (API key) | Gemini, or offline Qwen via Ollama |
| Needs | Google Chrome | Python 3.10+, Chrome, `playwright`, `requests` |

---

## 1. Chrome extension

### Install (on every PC)
1. Extract `gfg-quiz-extension.zip` to a folder (Chrome cannot load the zip directly). Or use the `extension/` folder as is.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the extracted folder.
4. Pin the extension from the puzzle-piece menu.

> Updating: remove the old copy first, then load the new folder. Reload any open quiz tab (F5).

### Get a Gemini API key
Create a key at https://aistudio.google.com/apikey.

### Use
1. Open a quiz page: `https://www.geeksforgeeks.org/quizzes/...`
2. Click the extension icon, paste your key, press **Save key**.
   The key is stored only in that Chrome profile, so **each PC or profile needs its own key**.
3. Press **Start**. A small box appears at the bottom-right of the page showing the status.
4. Scroll through the quiz. When a question stays on screen for about 2 seconds, the assistant asks Gemini, selects the answer and shows a short explanation.
5. Press **Stop** to pause. Untick "Scroll to the next question automatically" if you want to scroll yourself.

### How fast is it?
About 4 to 8 seconds per question: 2 s dwell + 1 to 5 s for Gemini + clicking + 2.5 s pause before scrolling.
Each question is asked **independently**; nothing carries over from one question to the next.

### Files
| File | Purpose |
|---|---|
| `manifest.json` | Extension definition (runs on `geeksforgeeks.org/quizzes/*`, talks to `generativelanguage.googleapis.com`) |
| `content.js` | Reads questions on the page, selects options, scrolls, shows the status box |
| `background.js` | Calls Gemini; tries several models in order and retries once on 500/503 |
| `popup.html` / `popup.js` | Key entry, Start / Stop |

---

## 2. Python scripts (optional)

### First-time setup
Double-click `setup.bat`. It creates `venv` and installs `requirements.txt`.

### Run
Double-click `start.bat`. It:
1. Opens Chrome with remote debugging (port 9222, profile in `chrome-profile/`). Open your quiz and sign in there.
2. Uses `GEMINI_API_KEY` if set (you can save it when asked). Without it, it falls back to the slower offline Qwen model (needs Ollama).
3. Asks for a mode:
   - `1`: help with the one question on screen (`assistant.py`)
   - `2`: analyse the whole quiz (`quiz_all.py`)
   - `3`: hands-free, selects answers as you scroll (`watch.py`)

---

## Troubleshooting

Look at the status box at the bottom-right of the quiz page.

| What you see | Meaning / fix |
|---|---|
| No box at all | Extension not loaded, or the page was open before install. Reload with F5; check `chrome://extensions`. |
| "loaded. Found 0 question(s)" | GFG is showing a different page layout than the extension expects. Make sure you are on a `/quizzes/` page with the window not too narrow. |
| "No Gemini key saved" | Open the popup and save your key (per PC / Chrome profile). |
| "All Gemini models failed (HTTP 4xx/5xx)" | 401/403: bad key. 429: quota limit, wait or use another key. 404: model not available to your key. Network errors: a firewall/proxy may block `generativelanguage.googleapis.com`, or Gemini is not available in your region. |
| Popup says "Could not reach the page" | Reload the quiz tab (F5), then reopen the popup. |
| Works on one PC, not another | Check, in order: extension is the latest build, loaded unpacked, key saved on that PC, network allows Google APIs, page reloaded. |
| Chrome blocks the extension | A company policy may disallow unpacked extensions; ask IT. |

## Notes
- For learning on practice quizzes only. Do not use it on graded or proctored tests.
- Your API key stays in the extension's storage and is sent only to Google.
