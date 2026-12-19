"""Hands-free mode for GFG PRACTICE quizzes (learning only).

You scroll through the quiz. For each question that stays on screen for a
moment, this program:
    reads it -> asks the AI -> SELECTS the recommended option(s)

It NEVER clicks Submit. Submitting stays a separate step you do yourself
(on the page, or with `python assistant.py`).

The AI can be wrong (especially the local Qwen model). Read what it picked.
Stop with Ctrl+C.

Run:   python watch.py      (add --qwen / --gemini / --claude to force one AI)
"""

import re
import sys
import time

from playwright.sync_api import sync_playwright

from ask_qwen import pick_question
from assistant import choose_provider, find_card_list, get_answer, select_options
from quiz_reader import CDP_URL, find_quiz_page, read_questions

DWELL_SECONDS = 2.0     # question must stay on screen this long before we act
MIN_VISIBLE_PX = 120    # and be at least this visible


AUTO_SCROLL = "--no-scroll" not in sys.argv     # add --no-scroll to scroll yourself


def scroll_to_next(page, q):
    """Scroll so the next question is at the top of the screen. Scrolling only."""
    m = re.search(r"\d+", q["number"])
    nxt = find_card_list(page, {"number": f"Question {int(m.group()) + 1}"}, rescan=False) if m else None
    if nxt is not None:
        nxt.evaluate("el => el.parentElement.scrollIntoView({block: 'start'})")
    else:
        # next question is not built yet (or this was the last one): scroll down a bit
        page.evaluate("window.scrollBy(0, window.innerHeight * 0.8)")


def main():
    provider = choose_provider(sys.argv[1:])
    print(f"Hands-free mode. AI provider: {provider}")
    if AUTO_SCROLL:
        print("It selects the answer, then scrolls to the next question by itself.")
        print("It never submits. (Add --no-scroll to scroll yourself.)")
    else:
        print("Scroll to a question and wait. It will select the answer. It never submits.")
    print("Press Ctrl+C to stop.\n")

    handled = set()          # questions already done this session
    last, since = None, 0.0

    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        while True:
            try:
                page = find_quiz_page(browser)
                if page is None:
                    time.sleep(2)
                    continue

                q = pick_question(read_questions(page), None)
                if q is None or q["visible_px"] < MIN_VISIBLE_PX or q["number"] in handled:
                    last = None
                    time.sleep(1)
                    continue

                # wait until the same question has stayed on screen for a moment
                if q["number"] != last:
                    last, since = q["number"], time.time()
                    time.sleep(0.5)
                    continue
                if time.time() - since < DWELL_SECONDS:
                    time.sleep(0.5)
                    continue

                print(f"--- {q['number']} ---  asking the AI ... (stay on this question)")
                start = time.time()
                result, model, used = get_answer(provider, q)
                valid = [o["letter"] for o in q["options"]]
                letters = [a for a in result["answer"] if a in valid]
                print(f"{model}  ({time.time() - start:.0f}s): {','.join(letters) or '?'}"
                      f"   {result['explanation']}")
                if used == "qwen":
                    print("   (local Qwen is less reliable - please check this one)")

                # did you scroll to another question while the AI was thinking?
                now = pick_question(read_questions(page), None)
                if now is None or now["number"] != q["number"]:
                    print("   You moved on, so nothing was selected. It will retry if you come back.")
                    last = None
                    continue
                if not letters:
                    print("   No usable answer, nothing selected.")
                    handled.add(q["number"])
                    continue

                ul = find_card_list(page, q, rescan=False)
                if ul is None:
                    print("   Could not find the question on the page, nothing selected.")
                    last = None
                    continue

                select_options(ul, q, letters)
                handled.add(q["number"])

                if AUTO_SCROLL:
                    print("   Selected. Scrolling to the next question.\n")
                    time.sleep(1.5)                      # a moment to see the selection
                    scroll_to_next(page, q)
                    last = None
                else:
                    print("   Selected. Scroll to the next question.\n")

            except KeyboardInterrupt:
                print("\nStopped.")
                return
            except Exception as err:        # keep going if the page changes under us
                print("   (problem, will keep watching):", err)
                last = None
                time.sleep(2)


if __name__ == "__main__":
    main()
