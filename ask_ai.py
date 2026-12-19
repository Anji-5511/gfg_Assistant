"""Ask an AI about the question that is on screen: Claude first, Qwen as backup.

SAFE: this only READS the page and prints a recommendation.
It does NOT click, select or submit anything.

Run:
    python ask_ai.py              -> Gemini if a key is set, else Claude, else Qwen
    python ask_ai.py 4            -> use "Question 4" (must be loaded)
    python ask_ai.py --gemini     -> force Gemini (stops if no key)
    python ask_ai.py --claude     -> force Claude (stops if no key)
    python ask_ai.py --qwen       -> force the local Qwen model

Keys come from environment variables: GEMINI_API_KEY or ANTHROPIC_API_KEY.
They are never written to any file by this program.
"""

import json
import os
import sys

import requests
from playwright.sync_api import sync_playwright

from ask_qwen import ANSWER_SCHEMA, ask_qwen, build_prompt, pick_question
from quiz_reader import CDP_URL, find_quiz_page, read_questions

# You can change the Claude model without editing code:
#   $env:CLAUDE_MODEL = "claude-opus-5-5"   (stronger, slower, costs more)
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")


# Gemini: "-latest" names always point to Google's newest model of that kind.
# Change them without editing code:  $env:GEMINI_MODEL = "gemini-3.5-flash"
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-3-flash-preview")
GEMINI_FALLBACK = "gemini-flash-latest"   # used if the first model is busy/limited
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent"

# Same shape as ANSWER_SCHEMA, written in the style Gemini expects.
GEMINI_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "answer": {"type": "ARRAY", "items": {"type": "STRING"}},
        "explanation": {"type": "STRING"},
        "confidence": {"type": "INTEGER"},
    },
    "required": ["answer", "explanation", "confidence"],
}


def _gemini_call(model, q):
    body = {
        "contents": [{"role": "user", "parts": [{"text": build_prompt(q)}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "responseSchema": GEMINI_SCHEMA,
            "temperature": 0.2,
        },
    }
    reply = requests.post(
        GEMINI_URL.format(model),
        headers={"x-goog-api-key": os.environ["GEMINI_API_KEY"]},
        json=body,
        timeout=45,     # a busy model can hang for minutes; give up and try the next one
    )
    reply.raise_for_status()
    parts = reply.json()["candidates"][0]["content"]["parts"]
    text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
    return json.loads(text)


def ask_gemini(q):
    """Try the main Gemini model; if it is rate-limited or busy, try the fallback."""
    global GEMINI_MODEL
    import time

    # models to try, in order (duplicates removed)
    chain = []
    for m in (GEMINI_MODEL, "gemini-3.1-flash-lite", "gemini-flash-lite-latest",
              GEMINI_FALLBACK, "gemini-3.5-flash"):
        if m not in chain:
            chain.append(m)

    last_error = None
    for model in chain:
        for attempt in (1, 2):
            try:
                result = _gemini_call(model, q)
                GEMINI_MODEL = model          # remember which one worked
                return result
            except requests.HTTPError as err:
                last_error = err
                code = err.response.status_code
                if code in (500, 503) and attempt == 1:
                    print(f"(Gemini {model} is busy, HTTP {code}; retrying in 4 seconds)")
                    time.sleep(4)
                    continue
                print(f"(Gemini {model} gave HTTP {code}; trying the next model)")
                break
            except requests.RequestException as err:   # network problem, timeout
                last_error = err
                print(f"(Gemini {model} network error; trying the next model)")
                break
    raise last_error


def ask_claude(q):
    """Send the question to Claude and get the answer as structured data."""
    import anthropic  # imported here so Qwen-only use works without it

    client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY automatically
    reply = client.messages.create(
        model=CLAUDE_MODEL,
        max_tokens=2000,
        messages=[{"role": "user", "content": build_prompt(q)}],
        # Force Claude to answer through this "tool" so we always get clean fields.
        tools=[{
            "name": "give_answer",
            "description": "Report the recommended answer for the quiz question.",
            "input_schema": ANSWER_SCHEMA,
        }],
        tool_choice={"type": "tool", "name": "give_answer"},
    )
    for block in reply.content:
        if block.type == "tool_use":
            return block.input
    raise RuntimeError("Claude did not return an answer.")


def main():
    args = sys.argv[1:]
    numbers = [a for a in args if a.isdigit()]
    wanted = numbers[0] if numbers else None

    has_gemini = bool(os.environ.get("GEMINI_API_KEY"))
    has_claude = bool(os.environ.get("ANTHROPIC_API_KEY"))
    if "--qwen" in args:
        provider = "qwen"
    elif "--gemini" in args or "--claude" in args:
        provider = "gemini" if "--gemini" in args else "claude"
        if not (has_gemini if provider == "gemini" else has_claude):
            print(f"The key for {provider} is not set in this terminal. Stopping.")
            return
    else:
        # automatic order: Gemini, then Claude, then local Qwen
        provider = "gemini" if has_gemini else "claude" if has_claude else "qwen"

    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        page = find_quiz_page(browser)
        if page is None:
            print("No GeeksforGeeks tab found.")
            return
        questions = read_questions(page)

    q = pick_question(questions, wanted)
    if q is None:
        print("No matching question is loaded on the page. Scroll to one and retry.")
        return

    name = {"gemini": GEMINI_MODEL, "claude": CLAUDE_MODEL}.get(provider, "qwen3.5:4b (local)")
    print(f"Analysing {q['number']} with {name} ... please wait\n")
    print(q["question"], "\n")
    for o in q["options"]:
        print(f"  {o['letter']}) {o['text']}")

    if provider == "gemini":
        result = ask_gemini(q)
        name = GEMINI_MODEL  # may have switched to the fallback
    elif provider == "claude":
        result = ask_claude(q)
    else:
        result = ask_qwen(q, think=False)

    print("\n" + "-" * 60)
    print("MODEL              :", name)
    print("RECOMMENDED ANSWER :", ", ".join(result["answer"]) or "(none)")
    print("CONFIDENCE         :", f"{result['confidence']}%")
    print("EXPLANATION        :", result["explanation"])
    print("-" * 60)
    if provider == "qwen":
        print("WARNING: small local model - it can be confidently wrong. Verify it.")
    print("Nothing was clicked. This is only a suggestion - check it yourself.")


if __name__ == "__main__":
    main()
