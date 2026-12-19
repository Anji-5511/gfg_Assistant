"""Inspect the open GFG quiz tab so we can learn how the page is built.

READ-ONLY: it only reads text and element info. No clicks, no typing,
no navigation. Output is printed and also saved to page_dump.txt.
"""

from playwright.sync_api import sync_playwright

CDP_URL = "http://127.0.0.1:9222"
OUT_FILE = "page_dump.txt"

# Small read-only JavaScript snippet run inside the page. It looks for
# elements that probably are answer options and reports how they are built.
SCAN_JS = """
() => {
  const rows = [];
  const sel = 'input[type=radio], input[type=checkbox], [role=radio], [role=option], label, li, [class*=ption], [class*=nswer]';
  document.querySelectorAll(sel).forEach(el => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;       // skip hidden
    const text = (el.innerText || '').trim().replace(/\\s+/g, ' ');
    if (!text || text.length > 200) return;
    rows.push(el.tagName.toLowerCase()
      + ' | class="' + (el.className && el.className.toString().slice(0, 80)) + '"'
      + ' | role=' + (el.getAttribute('role') || '')
      + ' | text=' + text.slice(0, 100));
  });
  return rows.slice(0, 60);
}
"""


def find_quiz_page(browser):
    for context in browser.contexts:
        for page in context.pages:
            if "geeksforgeeks.org" in page.url:
                return page
    return None


def main():
    lines = []
    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        page = find_quiz_page(browser)
        if page is None:
            print("No GeeksforGeeks tab found.")
            return

        lines.append("URL: " + page.url)
        lines.append("TITLE: " + page.title())
        lines.append("\n===== VISIBLE PAGE TEXT (first 3000 chars) =====")
        lines.append(page.inner_text("body")[:3000])
        lines.append("\n===== CANDIDATE OPTION ELEMENTS =====")
        lines.extend(page.evaluate(SCAN_JS))

    text = "\n".join(lines)
    print(text)
    with open(OUT_FILE, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"\n[Saved to {OUT_FILE}]")


if __name__ == "__main__":
    main()
