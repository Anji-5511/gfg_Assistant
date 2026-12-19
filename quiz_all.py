"""Whole-quiz mode for GFG PRACTICE quizzes (learning only).

Steps:
  1. READ   : scrolls the page top to bottom and reads every multiple-choice question.
  2. ANALYSE: asks the AI about each one and prints a summary table.
  3. YOU REVIEW the table. You can look at explanations or change any answer.
  4. CONFIRMATION 1: you type APPLY  -> only then the recommended options are clicked.
  5. CONFIRMATION 2: you type SUBMIT ALL -> only then each Submit button is clicked.

Nothing is clicked before you type those words.

Run:
    python quiz_all.py                  (full flow)
    python quiz_all.py --analyse-only   (read + analyse + table, never clicks anything)
    add --qwen / --gemini / --claude to force one AI
"""

import re
import sys
import time

from playwright.sync_api import sync_playwright

from assistant import choose_provider, find_card_list, get_answer, select_options
from quiz_reader import CDP_URL, find_quiz_page, read_questions

AT_BOTTOM_JS = "window.innerHeight + window.scrollY >= document.body.scrollHeight - 5"


def sweep(page, handle, max_steps=300):
    """Scroll top -> bottom. Call handle(q) once for each question as it appears.

    The page only builds questions near the screen, so we scroll in steps.
    Scrolling is the only thing this does to the page.
    """
    handled = set()
    page.evaluate("window.scrollTo(0, 0)")
    page.wait_for_timeout(600)
    bottom_checks = 0
    for _ in range(max_steps):
        for q in read_questions(page):
            if q["number"] not in handled:
                handled.add(q["number"])
                handle(q)
        if page.evaluate(AT_BOTTOM_JS):
            bottom_checks += 1
            if bottom_checks >= 2:      # bottom reached and nothing new appeared
                break
            page.wait_for_timeout(900)
        else:
            bottom_checks = 0
            page.evaluate("window.scrollBy(0, window.innerHeight * 0.6)")
            page.wait_for_timeout(500)
    return handled


def num(q_number):
    m = re.search(r"\d+", q_number)
    return int(m.group()) if m else 0


def short(text, n=60):
    text = " ".join(text.split())
    return text if len(text) <= n else text[: n - 3] + "..."


def print_table(plan):
    print("\n" + "=" * 78)
    print(f"{'Q':>3}  {'ANSWER':<8} {'CONF':>5}  {'AI':<10} QUESTION")
    print("-" * 78)
    for n in sorted(plan):
        item = plan[n]
        ans = ",".join(item["letters"]) or "?"
        print(f"{n:>3}  {ans:<8} {item['conf']:>4}%  {item['used']:<10} {short(item['q']['question'])}")
    print("=" * 78)


def main():
    args = sys.argv[1:]
    provider = choose_provider(args)
    analyse_only = "--analyse-only" in args
    print(f"AI provider: {provider}")

    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        page = find_quiz_page(browser)
        if page is None:
            print("No GeeksforGeeks tab found.")
            return

        # ---------- 1. READ ----------
        print("Reading the quiz (scrolling down the page) ...")
        found = {}
        sweep(page, lambda q: found.__setitem__(num(q["number"]), q))
        print(f"Found {len(found)} multiple-choice question(s): "
              + ", ".join(str(n) for n in sorted(found)))
        print("(Questions with a typed-number answer box are not supported and are skipped.)")
        if not found:
            return

        # ---------- 2. ANALYSE ----------
        plan = {}
        for i, n in enumerate(sorted(found), 1):
            q = found[n]
            valid = [o["letter"] for o in q["options"]]
            print(f"[{i}/{len(found)}] Asking the AI about Question {n} ...", flush=True)
            start = time.time()
            try:
                result, model, used = get_answer(provider, q)
            except Exception as err:
                print(f"   failed: {err}")
                continue
            letters = [a for a in result["answer"] if a in valid]
            plan[n] = {"q": q, "letters": letters, "conf": result["confidence"],
                       "explanation": result["explanation"], "used": used, "model": model}
            print(f"   -> {','.join(letters) or '?'}  ({time.time() - start:.0f}s, {model})")
            time.sleep(1.5)     # be gentle with free-tier limits

        print_table(plan)
        print("The AI can be wrong, especially the local Qwen model. Check anything that matters.")
        if analyse_only or not plan:
            print("Analyse-only: nothing was clicked.")
            return

        # ---------- 3. REVIEW ----------
        while True:
            cmd = input("\nType a question number to see its explanation, 3=A,C to change an answer,\n"
                        "APPLY to select all, or n to stop: ").strip()
            if cmd.lower() in ("n", "q"):
                print("Stopped. Nothing was clicked.")
                return
            if cmd.upper() == "APPLY":
                break
            m = re.fullmatch(r"(\d+)\s*=\s*([A-Za-z, ]+)", cmd)
            if m and int(m.group(1)) in plan:
                item = plan[int(m.group(1))]
                letters = re.findall(r"[A-Z]", m.group(2).upper())
                valid = [o["letter"] for o in item["q"]["options"]]
                if letters and all(l in valid for l in letters):
                    item["letters"] = letters
                    print(f"Question {m.group(1)} changed to {','.join(letters)}.")
                else:
                    print("Invalid letters.")
            elif cmd.isdigit() and int(cmd) in plan:
                item = plan[int(cmd)]
                print(f"\nQuestion {cmd}: {item['explanation']}")
            else:
                print("Not understood.")

        # ---------- 4. SELECT (confirmed by APPLY) ----------
        applied = set()

        def do_select(q):
            n = num(q["number"])
            item = plan.get(n)
            if item and item["letters"]:
                ul = find_card_list(page, q)
                if ul is not None:
                    print(f"Question {n}:")
                    select_options(ul, q, item["letters"])
                    applied.add(n)

        sweep(page, do_select)
        missed = sorted(set(plan) - applied)
        print(f"\nSelected answers on {len(applied)} question(s)."
              + (f" Could not select: {missed}" if missed else ""))
        print("Scroll through Chrome and check the selections.")

        # ---------- 5. SUBMIT (separate confirmation) ----------
        reply = input("Type SUBMIT ALL to click Submit on those questions (anything else = do not submit): ").strip()
        if reply.upper() != "SUBMIT ALL":
            print("Not submitted.")
            return

        def do_submit(q):
            n = num(q["number"])
            if n in applied:
                ul = find_card_list(page, q)
                if ul is None:
                    return
                button = ul.locator("xpath=..").get_by_role("button", name="Submit")
                if button.count() and not button.first.is_disabled():
                    button.first.click()
                    print(f"Question {n}: submitted")
                else:
                    print(f"Question {n}: Submit not available, skipped")

        sweep(page, do_submit)
        print("Done. Check Chrome for the results.")


if __name__ == "__main__":
    main()
