"""List the buttons on the GFG quiz page (Next, Save, Submit ...).

READ-ONLY: only reads information. Nothing is clicked or changed.
"""

from playwright.sync_api import sync_playwright

from quiz_reader import CDP_URL, find_quiz_page

SCAN_JS = """
() => {
  const out = [];
  document.querySelectorAll('button, a[role=button], input[type=button], input[type=submit], [class*=utton]').forEach(el => {
    const r = el.getBoundingClientRect();
    const text = (el.innerText || el.value || '').trim().replace(/\\s+/g, ' ');
    if (!text || text.length > 40) return;
    if (/^(courses|tutorials|practice|jobs)$/i.test(text)) return;
    const card = el.closest('[class*="QuizQuestionCard_quizCard__"]');
    let where = 'page';
    if (card) {
      const h = card.querySelector('[class*="questionNumber"]');
      where = 'card: ' + (h ? h.textContent.trim() : '?');
    }
    out.push(el.tagName.toLowerCase()
      + ' | text="' + text + '"'
      + ' | in=' + where
      + ' | visible=' + (r.width > 0 && r.height > 0)
      + ' | disabled=' + (el.disabled === true || el.getAttribute('aria-disabled') === 'true')
      + ' | class=' + (el.className && el.className.toString().slice(0, 70)));
  });
  return out;
}
"""


def main():
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        page = find_quiz_page(browser)
        if page is None:
            print("No GeeksforGeeks tab found.")
            return
        print("URL:", page.url)
        for line in page.evaluate(SCAN_JS):
            print(line)


if __name__ == "__main__":
    main()
