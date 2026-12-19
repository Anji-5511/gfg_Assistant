"""Read the GFG quiz questions and options from your open Chrome tab.

READ-ONLY: this never clicks, scrolls, types or submits anything.

Use it two ways:
  1. Run it directly:   python quiz_reader.py
  2. Import it later:   from quiz_reader import read_questions
"""

from playwright.sync_api import sync_playwright

CDP_URL = "http://127.0.0.1:9222"

# JavaScript that runs INSIDE the page and only reads text.
# - Maths (KaTeX) is replaced by its clean LaTeX source, so we avoid the
#   garbled "one symbol per line" text.
READ_JS = """
() => {
  // Turn an element into clean text (math -> LaTeX between $ signs).
  function cleanText(el) {
    if (!el) return '';
    const c = el.cloneNode(true);
    c.querySelectorAll('.katex').forEach(k => {
      const ann = k.querySelector('annotation[encoding="application/x-tex"]');
      const tex = ann ? ann.textContent : k.textContent;
      k.replaceWith(document.createTextNode(' $' + tex.trim() + '$ '));
    });
    c.querySelectorAll('br').forEach(b => b.replaceWith(document.createTextNode('\\n')));
    c.querySelectorAll('p, div, li').forEach(b => b.append(document.createTextNode('\\n')));
    return c.textContent
      .replace(/\\u00a0/g, ' ')
      .replace(/[ \\t]+/g, ' ')
      .replace(/ ?\\n ?/g, '\\n')
      .replace(/\\n{3,}/g, '\\n\\n')
      .trim();
  }

  const results = [];
  document.querySelectorAll('ul[class*="optionsList"]').forEach(ul => {
    const card = ul.parentElement;               // the whole question card
    const header = card.querySelector('[class*="questionNumber"]');
    const number = header ? header.textContent.trim() : '?';
    const qBox = card.querySelector('[class*="quizQuestionTextContainer"]');

    const options = [];
    ul.querySelectorAll(':scope > li').forEach((li, idx) => {
      // MSQ questions show a checkbox with no letter, so fall back to position
      let letter = ((li.querySelector('[class*="innerCircle"]') || {}).textContent || '').trim();
      if (!/^[A-Z]$/.test(letter)) letter = String.fromCharCode(65 + idx);
      options.push({
        letter: letter,
        text: cleanText(li.querySelector('[class*="optionLabel"]'))
      });
    });

    // how many pixels of this card are inside the visible window
    const r = card.getBoundingClientRect();
    const visible = Math.max(0, Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0));

    results.push({ number: number, question: cleanText(qBox), options: options, visible_px: Math.round(visible) });
  });
  return results;
}
"""


def find_quiz_page(browser):
    """Return the open GeeksforGeeks tab, or None."""
    fallback = None
    for context in browser.contexts:
        for page in context.pages:
            if "geeksforgeeks.org/quizzes/" in page.url:
                return page                 # best match: an actual quiz page
            if fallback is None and "geeksforgeeks.org" in page.url:
                fallback = page
    return fallback


def read_questions(page):
    """Return a list of questions currently shown on the page.

    Each item looks like:
      {"number": "Question 2", "question": "...", "multiple": False,
       "options": [{"letter": "A", "text": "..."}, ...]}
    """
    questions = page.evaluate(READ_JS)
    for q in questions:
        low = q["question"].lower()
        # Only a HINT: wording such as "is/are" or "MSQ" often means
        # more than one answer may be correct.
        q["multiple"] = any(w in low for w in ("is/are", "msq", "one or more"))
    return questions


def main():
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        page = find_quiz_page(browser)
        if page is None:
            print("No GeeksforGeeks tab found.")
            return
        questions = read_questions(page)

    print(f"Found {len(questions)} question(s) on screen.\n")
    for q in questions:
        print("=" * 60)
        print(q["number"] + ("   (may allow MORE than one answer)" if q["multiple"] else ""))
        print(q["question"])
        print()
        for opt in q["options"]:
            print(f"  {opt['letter']}) {opt['text']}")
        print()


if __name__ == "__main__":
    main()
