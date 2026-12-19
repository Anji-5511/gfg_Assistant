"""Test: connect to the Chrome you already have open and list its tabs.

This script only READS. It does not open, close, click or change anything.
"""

from playwright.sync_api import sync_playwright

CDP_URL = "http://127.0.0.1:9222"


def main():
    with sync_playwright() as p:
        # Attach to the running Chrome (it must have been started with
        # --remote-debugging-port=9222).
        browser = p.chromium.connect_over_cdp(CDP_URL)

        count = 0
        for context in browser.contexts:
            for page in context.pages:
                count += 1
                print(f"Tab {count}")
                print(f"  Title: {page.title()}")
                print(f"  URL  : {page.url}")

        if count == 0:
            print("Connected, but no open tabs were found.")

        # NOTE: we do NOT call browser.close(), because for a connected
        # Chrome that would close your real browser. Leaving the 'with'
        # block just disconnects Playwright; Chrome stays open.


if __name__ == "__main__":
    main()
