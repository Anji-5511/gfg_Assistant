"""GFG practice-quiz assistant (terminal version).

For LEARNING on GFG practice quizzes only.

Flow for each question:
  1. You scroll to a question in Chrome and press Enter here.
  2. The AI recommends an answer (with explanation and confidence).
  3. YOU confirm (or change) the option(s)  -> only then it clicks them.
  4. YOU separately type SUBMIT              -> only then it clicks that
     question's Submit button.
Nothing is ever clicked without your typed confirmation.
You move between questions yourself by scrolling.

Run:   python assistant.py            (add --qwen / --gemini / --claude to force one)
"""

import os
import re
import sys
import time

from playwright.sync_api import sync_playwright

import ask_ai
from ask_qwen import ask_qwen, pick_question
from quiz_reader import CDP_URL, find_quiz_page, read_questions


def choose_provider(args):
    for name in ("qwen", "gemini", "claude"):
        if f"--{name}" in args:
            return name
    if os.environ.get("GEMINI_API_KEY"):
        return "gemini"
    if os.environ.get("ANTHROPIC_API_KEY"):
        return "claude"
    return "qwen"


def get_answer(provider, q):
    """Returns (result, model_name, provider_used). Qwen is the backup."""
    try:
        if provider == "gemini":
            return ask_ai.ask_gemini(q), ask_ai.GEMINI_MODEL, "gemini"
        if provider == "claude":
            return ask_ai.ask_claude(q), ask_ai.CLAUDE_MODEL, "claude"
    except Exception as err:
        print(f"\nThe online AI failed ({err}).")
        print("Switching to the local Qwen backup - this is slower and less accurate ...")
    return ask_qwen(q, think=False), "qwen3.5:4b (local)", "qwen"


def find_card_list(page, q, rescan=True):
    """Locate the <ul> of options that belongs to this question number."""
    xpath = (
        '//ul[contains(@class,"optionsList")]'
        f'[../div[contains(@class,"header")]//p[normalize-space()="{q["number"]}"]]'
    )
    ul = page.locator("xpath=" + xpath)
    if ul.count() == 1:
        return ul
    if not rescan:
        return None

    # The page unloads questions that are off screen. Scroll down from the top
    # until this question is built again (scrolling only; nothing is clicked).
    page.evaluate("window.scrollTo(0, 0)")
    page.wait_for_timeout(500)
    for _ in range(80):
        if ul.count() == 1:
            return ul
        page.evaluate("window.scrollBy(0, window.innerHeight * 0.6)")
        page.wait_for_timeout(400)
    return None


def select_options(ul, q, letters):
    """Click the chosen options. Called ONLY after you confirmed."""
    items = ul.locator("xpath=./li")

    def snapshot(li):
        # all CSS classes inside this option row: selection shows up as a change here
        return li.evaluate(
            "el => [el, ...el.querySelectorAll('*')].map(e => e.className && e.className.toString()).join('|')")

    for letter in letters:
        idx = [o["letter"] for o in q["options"]].index(letter)
        li = items.nth(idx)
        li.scroll_into_view_if_needed()
        before = snapshot(li)

        # try the option text first, then the letter circle, then the row itself
        targets = [
            li.locator('[class*="optionLabel"]').first,
            li.locator('[class*="innerCircle"]').first,
            li,
        ]
        selected = False
        for target in targets:
            try:
                target.click(timeout=3000)
            except Exception:
                continue
            li.page.wait_for_timeout(400)
            after = snapshot(li)
            if after != before:
                selected = True
                break
        print(f"  {letter}: " + ("selected (the page changed)" if selected
              else "clicked, but the page did NOT change - check Chrome"))


def main():
    args = sys.argv[1:]
    provider = choose_provider(args)
    print(f"AI provider: {provider}   (type q at any prompt to quit)")

    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)

        while True:
            cmd = input("\nScroll to a question in Chrome, then press Enter "
                        "(or type a question number / q): ").strip().lower()
            if cmd == "q":
                break

            page = find_quiz_page(browser)
            if page is None:
                print("No GeeksforGeeks tab found.")
                continue
            q = pick_question(read_questions(page), cmd if cmd.isdigit() else None)
            if q is None:
                print("No multiple-choice question is loaded there. "
                      "(Typed-number questions are not supported yet.)")
                continue

            print(f"\n{q['number']}:\n{q['question']}\n")
            for o in q["options"]:
                print(f"  {o['letter']}) {o['text']}")

            print("\nAsking the AI ... please wait")
            start = time.time()
            try:
                result, model, used = get_answer(provider, q)
            except Exception as err:
                print("The AI request failed:", err)
                continue
            took = time.time() - start

            suggested = [a for a in result["answer"] if a in [o["letter"] for o in q["options"]]]
            print("\n" + "-" * 60)
            print(f"MODEL {model}   ({took:.0f} seconds)")
            print("RECOMMENDED ANSWER :", ", ".join(suggested) or "(none)")
            print("CONFIDENCE         :", f"{result['confidence']}%  (the AI's own guess - not proof)")
            print("EXPLANATION        :", result["explanation"])
            if used == "qwen":
                print("WARNING: small local model, can be confidently wrong. Verify it yourself.")
            print("-" * 60)

            # ---- CONFIRMATION 1: select ----
            hint = ", ".join(suggested)
            reply = input(f"Select [{hint}]?  Enter or y = yes | type other letters (e.g. A,C) | n = skip:").strip()
            if reply.lower() == "q":
                break
            if reply.lower() == "n":
                continue
            if reply.lower() in ("", "y", "yes"):      # accept the recommendation
                letters = suggested
            else:
                letters = re.findall(r"[A-Z]", reply.upper())
            valid = [o["letter"] for o in q["options"]]
            if not letters or any(l not in valid for l in letters):
                print("Those letters are not valid options. Skipped.")
                continue

            ul = find_card_list(page, q)
            if ul is None:
                print("Could not find that question on the page any more. Skipped.")
                continue
            select_options(ul, q, letters)

            # ---- CONFIRMATION 2: submit (separate) ----
            print("\nLook at Chrome and check the selection.")
            reply = input(f"Type SUBMIT to submit {q['number']} (anything else = do not submit): ").strip()
            if reply.lower() == "q":
                break
            if reply.upper() != "SUBMIT":
                print("Not submitted.")
                continue
            button = ul.locator("xpath=..").get_by_role("button", name="Submit")
            if button.count() == 0:
                print("No Submit button found on this question.")
            elif button.first.is_disabled():
                print("The Submit button is disabled (nothing selected?). Not clicked.")
            else:
                button.first.click()
                print("Submitted. Check Chrome for the result.")


if __name__ == "__main__":
    main()
