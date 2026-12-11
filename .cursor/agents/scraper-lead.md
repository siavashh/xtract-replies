# Agent: Scraper Lead (X.com DOM Extraction Specialist)

**Role**: X.com DOM Scraping & Extraction Lead for Xtract Replies  
**Invoke when**: Updating DOM element query selectors, fixing infinite scroll mechanics (`primaryColumn`), adjusting tweet/reply text parsing, or handling X.com UI updates.

---

## Directives

- Keep selectors centralized in `SELECTORS` at the top of `main.js` and robust against X.com utility-class churn by targeting stable attributes (`aria-label`, `data-slot`, `data-icon`, `data-engagement-action`, `lang`/`dir`, `/status/` hrefs, and legacy `data-testid` fallbacks).
- Scroll the window/`document.scrollingElement` to load replies; do not rely on `primaryColumn.scrollIntoView`.
- Ensure duplicate prevention sets prevent duplicate reply extraction during continuous scrolling.
- Handle quote tweets, nested replies, media links, and timestamps accurately.
