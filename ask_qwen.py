"""Ask Qwen (through Ollama) about the question that is on screen.

SAFE: this only READS the page and prints a recommendation.
It does NOT click, select or submit anything.

Run:
    python ask_qwen.py            -> uses the most visible question
    python ask_qwen.py 4          -> uses "Question 4" (must be loaded)
    python ask_qwen.py --think    -> let Qwen think first (slower, often better)
"""

import json
import sys

import requests
from playwright.sync_api import sync_playwright

from quiz_reader import CDP_URL, find_quiz_page, read_questions

OLLAMA_URL = "http://localhost:11434/api/chat"
MODEL = "qwen3.5:4b"

# We force Qwen to answer in this exact shape, so the result is easy to use.
ANSWER_SCHEMA = {
    "type": "object",
    "properties": {
        "answer": {
            "type": "array",
            "items": {"type": "string", "enum": ["A", "B", "C", "D", "E", "F"]},
        },
        "explanation": {"type": "string"},
        "confidence": {"type": "integer", "minimum": 0, "maximum": 100},
    },
    "required": ["answer", "explanation", "confidence"],
}


def pick_question(questions, wanted_number):
    """Choose which question to analyse."""
    if wanted_number:
        for q in questions:
            if q["number"].replace("Question", "").strip() == wanted_number:
                return q
        return None
    # otherwise: the card with the most pixels visible on screen
    best = max(questions, key=lambda q: q["visible_px"], default=None)
    return best if best and best["visible_px"] > 0 else None


def build_prompt(q):
    options = "\n".join(f"{o['letter']}) {o['text']}" for o in q["options"])
    if q["multiple"]:
        rule = ("This may be a multiple-select question: MORE THAN ONE option can be "
                "correct. List every correct letter.")
    else:
        rule = "Exactly ONE option is correct. List just that letter."
    return (
        "You are helping a student learn from a practice quiz.\n"
        "Work out the correct answer carefully. Maths is written in LaTeX.\n"
        f"{rule}\n\n"
        f"QUESTION:\n{q['question']}\n\nOPTIONS:\n{options}\n\n"
        "Reply in JSON with: answer (list of letters), explanation (short, simple "
        "English), confidence (0-100, how sure you are)."
    )


def ask_qwen(q, think):
    body = {
        "model": MODEL,
        "messages": [{"role": "user", "content": build_prompt(q)}],
        "stream": False,
        "think": think,
        "format": ANSWER_SCHEMA,
        "options": {"temperature": 0.2},
    }
    reply = requests.post(OLLAMA_URL, json=body, timeout=900)
    reply.raise_for_status()
    return json.loads(reply.json()["message"]["content"])


def main():
    args = sys.argv[1:]
    think = "--think" in args
    numbers = [a for a in args if a.isdigit()]
    wanted = numbers[0] if numbers else None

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

    print(f"Analysing {q['number']} with {MODEL} (think={think}) ... please wait\n")
    print(q["question"], "\n")
    for o in q["options"]:
        print(f"  {o['letter']}) {o['text']}")

    result = ask_qwen(q, think)

    print("\n" + "-" * 60)
    print("RECOMMENDED ANSWER :", ", ".join(result["answer"]) or "(none)")
    print("CONFIDENCE         :", f"{result['confidence']}%")
    print("EXPLANATION        :", result["explanation"])
    print("-" * 60)
    print("Nothing was clicked. This is only a suggestion - check it yourself.")


if __name__ == "__main__":
    main()
