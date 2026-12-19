"""Inspect how each question card is built on the GFG quiz page.

READ-ONLY: only reads the page structure. Nothing is clicked or changed.
Output is printed and saved to cards_dump.txt.
"""

from playwright.sync_api import sync_playwright

CDP_URL = "http://127.0.0.1:9222"
OUT_FILE = "cards_dump.txt"

# Runs inside the page (read-only). For every options list it finds the
# card that contains it, then reports the card's structure.
SCAN_JS = """
() => {
  const out = [];
  const lists = document.querySelectorAll('ul[class*="optionsList"]');
  out.push('Number of options lists found: ' + lists.length);

  lists.forEach((ul, i) => {
    // climb up until the ancestor also contains the question heading text
    let card = ul.parentElement;
    for (let k = 0; k < 6 && card && !/Question\\s*\\d+/.test(card.innerText || ''); k++) {
      card = card.parentElement;
    }
    if (!card) { out.push('Card ' + (i + 1) + ': (card not found)'); return; }

    out.push('\\n=== Card ' + (i + 1) + ' ===');
    out.push('card tag/class: ' + card.tagName.toLowerCase() + ' | ' + card.className);
    out.push('options in list: ' + ul.querySelectorAll('li').length);
    out.push('has checkbox/radio input: ' + !!card.querySelector('input[type=checkbox],input[type=radio]'));

    // direct children of the card: tag, class, short text
    Array.from(card.children).forEach(ch => {
      const t = (ch.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
      out.push('  child: ' + ch.tagName.toLowerCase() + ' | ' + ch.className + ' | ' + t);
    });

    // Only for the first two cards: cleaned HTML so we can see the structure
    if (i < 2) {
      const clone = card.cloneNode(true);
      clone.querySelectorAll('svg, math, script, style, img').forEach(n => n.remove());
      out.push('--- cleaned HTML (first 3500 chars) ---');
      out.push(clone.outerHTML.slice(0, 3500));
    }
  });
  return out;
}
"""


def main():
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        page = None
        for context in browser.contexts:
            for pg in context.pages:
                if "geeksforgeeks.org" in pg.url:
                    page = pg
        if page is None:
            print("No GeeksforGeeks tab found.")
            return
        lines = page.evaluate(SCAN_JS)

    text = "\n".join(lines)
    print(text)
    with open(OUT_FILE, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"\n[Saved to {OUT_FILE}]")


if __name__ == "__main__":
    main()
