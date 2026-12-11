(function () {
  const SELECTORS = {
    // Timeline & post containers (new design + legacy fallbacks)
    primaryColumn: ['div[data-testid="primaryColumn"]', "main"],
    postArticleLegacy: 'article[role="article"]',
    postArticle: "article",
    embeddedPost: '[data-slot="embedded-tweet-frame"]',
    cell: 'div[data-testid="cellInnerDiv"], main ul > li',

    // Header action group anchors (new design -> legacy fallbacks)
    grokButtonPrimary: 'button[aria-label="Explain this post"]',
    grokIcon: 'svg[data-icon="icon-logo-grok"]',
    grokButtonLegacy: 'button[aria-label="Grok actions"]',
    moreButton: [
      'button[data-slot="xds-menu-trigger"][aria-label="More"]',
      'button[aria-label="More"]',
      '[data-testid="caret"]',
    ],

    // Author & metadata
    userNameLegacy: '[data-testid="User-Name"]',
    userNameDisplayLegacy: '[data-testid="User-Name"] a div[dir="ltr"] span',
    userNameHandleLegacy:
      '[data-testid="User-Name"] a[href*="/"][role="link"] span',
    profileLink: 'a[href^="/"]',

    // Post body
    tweetText: ['[data-testid="tweetText"]', 'div[lang][dir="auto"]', "div[lang]"],

    // Timestamps & permalinks
    timeLinkLegacy: 'a[role="link"] time, a time[datetime]',
    statusLink: 'a[href*="/status/"]',

    // Engagement stats
    statsGroup: '[role="group"]',
    engagementReply: [
      '[data-engagement-action="reply"] button',
      '[data-testid="reply"]',
    ],
    engagementLike: [
      '[data-engagement-action="like"] button',
      '[data-testid="like"]',
      '[data-testid="unlike"]',
    ],
    engagementViews: ['[data-engagement-action="generic"] button'],
    legacyCount: '[data-testid="app-text-transition-container"] span',
    legacyViews: '[data-testid="app-text-transition-container"]',

    // Hidden / additional reply expanders
    clickable: 'button, div[role="button"], article[role="article"], article',
  };

  const STYLE_ID = "xtract-replies-style";
  const BUTTON_CLASS = "xtract-replies-btn";
  const WRAP_CLASS = "xtract-replies-wrap";
  const TWITTER_EPOCH_MS = 1288834974657n;

  let isLoading = false;
  let extracting = false;
  let dead = false;
  let observer = null;

  function isExtensionAlive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (error) {
      return false;
    }
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .${WRAP_CLASS} {
        display: inline-flex;
        align-items: center;
        flex-shrink: 0;
      }
      .${BUTTON_CLASS} {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        min-width: 32px;
        padding: 0;
        margin: -8px 0;
        border: none;
        border-radius: 9999px;
        background: transparent;
        cursor: pointer;
        flex-shrink: 0;
        transition: background-color 0.2s ease;
      }
      .${BUTTON_CLASS}:hover {
        background-color: rgba(128, 128, 128, 0.16);
      }
      .${BUTTON_CLASS}:active {
        background-color: rgba(128, 128, 128, 0.24);
      }
      .${BUTTON_CLASS} img {
        width: 16px;
        height: 16px;
        display: block;
        transition: transform 0.2s ease;
      }
      .${BUTTON_CLASS}:hover img {
        transform: scale(1.1);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function teardown() {
    if (dead) return;
    dead = true;
    isLoading = false;
    extracting = false;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((btn) => {
      const wrap = btn.closest(`.${WRAP_CLASS}`);
      if (wrap) wrap.remove();
      else btn.remove();
    });
    const style = document.getElementById(STYLE_ID);
    if (style) style.remove();
  }

  function sendRuntimeMessage(payload) {
    if (!isExtensionAlive()) {
      teardown();
      return;
    }
    try {
      chrome.runtime.sendMessage(payload, () => {
        void chrome.runtime.lastError;
      });
    } catch (error) {
      teardown();
    }
  }

  function isInsideEmbeddedPost(el, root) {
    if (!el || el === root) return false;
    let cur = el.parentElement;
    while (cur && cur !== root) {
      if (cur.matches(SELECTORS.embeddedPost) || cur.tagName === "ARTICLE") {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function queryOwn(root, selector) {
    const matches = root.querySelectorAll(selector);
    for (const el of matches) {
      if (!isInsideEmbeddedPost(el, root)) return el;
    }
    return null;
  }

  function queryOwnAll(root, selector) {
    return Array.from(root.querySelectorAll(selector)).filter(
      (el) => !isInsideEmbeddedPost(el, root)
    );
  }

  function queryOwnFirst(root, selectors) {
    for (const selector of selectors) {
      const el = queryOwn(root, selector);
      if (el) return el;
    }
    return null;
  }

  function getPostArticles() {
    const legacy = document.querySelectorAll(SELECTORS.postArticleLegacy);
    const raw = legacy.length
      ? Array.from(legacy)
      : Array.from(document.querySelectorAll(SELECTORS.postArticle));
    return raw.filter((el) => !isInsideEmbeddedPost(el, document.body));
  }

  function getCurrentStatusId() {
    const match = location.pathname.match(/\/status\/(\d+)/);
    return match ? match[1] : null;
  }

  function getStatusIdFromHref(href) {
    if (!href) return null;
    const match = href.match(/^\/([^/]+)\/status\/(\d+)(?:\/?$|\?)/);
    return match ? { handle: match[1], id: match[2] } : null;
  }

  // Find the main (focal) post only, never a reply or quoted tweet
  function getMainPost() {
    const articles = getPostArticles();
    if (!articles.length) return null;
    const currentId = getCurrentStatusId();
    if (currentId) {
      const focal = articles.find((art) =>
        queryOwnAll(art, SELECTORS.statusLink).some((a) => {
          const parsed = getStatusIdFromHref(a.getAttribute("href"));
          return parsed && parsed.id === currentId;
        })
      );
      if (focal) return focal;
    }
    return articles[0];
  }

  function findGrokButton(mainPost) {
    const primary = queryOwn(mainPost, SELECTORS.grokButtonPrimary);
    if (primary) return primary;

    const grokIcons = queryOwnAll(mainPost, SELECTORS.grokIcon);
    for (const svg of grokIcons) {
      const btn = svg.closest("button");
      if (btn && mainPost.contains(btn) && !isInsideEmbeddedPost(btn, mainPost)) {
        return btn;
      }
    }

    return queryOwn(mainPost, SELECTORS.grokButtonLegacy);
  }

  // Locate where to insert the Xtract button in the main post's header action group:
  // right after the Grok button's wrapper <span> (before More), or right before More
  // if Grok is absent. Never inject into replies or the bottom [role="group"] bar.
  function findInjectTarget() {
    const mainPost = getMainPost();
    if (!mainPost) return null;

    const grokBtn = findGrokButton(mainPost);
    if (grokBtn && grokBtn.parentElement) {
      if (
        grokBtn.parentElement.tagName === "SPAN" &&
        grokBtn.parentElement.parentElement
      ) {
        const wrapperSpan = grokBtn.parentElement;
        return {
          host: wrapperSpan.parentElement,
          beforeNode: wrapperSpan.nextSibling,
        };
      }
      return {
        host: grokBtn.parentElement,
        beforeNode: grokBtn.nextSibling,
      };
    }

    const moreBtn = queryOwnFirst(mainPost, SELECTORS.moreButton);
    if (moreBtn && moreBtn.parentElement) {
      return {
        host: moreBtn.parentElement,
        beforeNode: moreBtn,
      };
    }

    return null;
  }

  function removeXtractButton(btn) {
    const wrap = btn.closest(`.${WRAP_CLASS}`);
    if (wrap && wrap !== document.body) {
      wrap.remove();
    } else {
      btn.remove();
    }
  }

  function pruneStrayButtons(keepHost) {
    document.querySelectorAll(`.${BUTTON_CLASS}`).forEach((btn) => {
      if (keepHost && keepHost.contains(btn)) return;
      removeXtractButton(btn);
    });
  }

  // Inject our button next to Grok (or before More if Grok is missing)
  function injectXtractButton() {
    if (dead || !isExtensionAlive()) {
      teardown();
      return;
    }
    const target = findInjectTarget();
    if (!target || !target.host) {
      pruneStrayButtons(null);
      return;
    }
    const { host, beforeNode } = target;
    pruneStrayButtons(host);
    if (host.querySelector(`.${BUTTON_CLASS}`)) return;

    ensureStyles();

    const wrapper = document.createElement("div");
    wrapper.className = WRAP_CLASS;

    const btn = document.createElement("button");
    btn.className = BUTTON_CLASS;
    btn.type = "button";
    btn.setAttribute("aria-label", "Xtract replies");

    const img = document.createElement("img");
    try {
      img.src = chrome.runtime.getURL("assets/48.png");
    } catch (error) {
      teardown();
      return;
    }
    img.alt = "";

    btn.appendChild(img);
    btn.onclick = startExtraction;
    wrapper.appendChild(btn);

    if (beforeNode && beforeNode.parentElement === host) {
      host.insertBefore(wrapper, beforeNode);
    } else {
      host.appendChild(wrapper);
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function getScroller() {
    return document.scrollingElement || document.documentElement;
  }

  function articleCount() {
    return getPostArticles().length;
  }

  // X.com scrolls the window, not primaryColumn. Measuring that column's
  // scrollHeight and calling scrollIntoView never loads the next replies.
  async function scrollToLoadMore(previousCount) {
    const scroller = getScroller();
    const prevHeight = scroller.scrollHeight;
    scroller.scrollTo(0, scroller.scrollHeight);
    window.scrollTo(0, document.body.scrollHeight);
    await sleep(2000);
    return (
      scroller.scrollHeight > prevHeight || articleCount() > previousCount
    );
  }

  function extractTextAndEmojis(node) {
    let text = "";
    if (node.nodeType === Node.TEXT_NODE) {
      text = node.textContent;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.tagName.toLowerCase() === "img") {
        text = node.getAttribute("alt") || "";
      } else {
        node.childNodes.forEach((child) => {
          text += extractTextAndEmojis(child);
        });
      }
    }
    return text;
  }

  function snowflakeToIso(statusId) {
    if (!statusId || !/^\d+$/.test(statusId)) return "N/A";
    try {
      const ms = Number((BigInt(statusId) >> 22n) + TWITTER_EPOCH_MS);
      const date = new Date(ms);
      return isNaN(date.getTime()) ? "N/A" : date.toISOString();
    } catch (error) {
      return "N/A";
    }
  }

  function parseCount(raw) {
    if (!raw) return 0;
    const str = String(raw).trim();
    const compact = str.match(/([\d.,]+)\s*([KMB])\b/i);
    if (compact) {
      const num = parseFloat(compact[1].replace(/,/g, ""));
      if (!isNaN(num)) {
        const unit = compact[2].toUpperCase();
        const mult = unit === "K" ? 1e3 : unit === "M" ? 1e6 : 1e9;
        return Math.round(num * mult);
      }
    }
    const digits = str.match(/[\d,]+/);
    if (!digits) return 0;
    return parseInt(digits[0].replace(/,/g, ""), 10) || 0;
  }

  function extractCountFromElement(el) {
    if (!el) return null;
    const aria = el.getAttribute("aria-label") || "";
    const ariaMatch = aria.match(/([\d,]+)\s*(?:repl|like|view)/i);
    if (ariaMatch) {
      return parseInt(ariaMatch[1].replace(/,/g, ""), 10) || 0;
    }
    const legacyCountEl = el.querySelector(SELECTORS.legacyCount);
    if (legacyCountEl) {
      return parseCount(legacyCountEl.textContent);
    }
    const text = (el.textContent || "").trim();
    if (text) return parseCount(text);
    return 0;
  }

  // Extract main post or reply data (supports both new and legacy X.com DOM)
  function extractReplyData(replyElement, isMainTweet = false) {
    const tweetData = {
      postType: isMainTweet ? "Main Tweet" : "Reply",
      source: "x",
      username: "N/A",
      handle: "N/A",
      timestamp: "N/A",
      tweetUrl: "N/A",
      text: "N/A",
      isRTL: false,
      likes: 0,
      replies: 0,
      views: 0,
    };

    // 1. Timestamp and tweet URL
    let statusId = null;
    const timeEl = queryOwn(replyElement, SELECTORS.timeLinkLegacy);
    if (timeEl) {
      tweetData.timestamp = timeEl.getAttribute("datetime") || "N/A";
      const linkEl = timeEl.closest("a");
      const href = linkEl?.getAttribute("href");
      if (href) {
        tweetData.tweetUrl = href.startsWith("http")
          ? href
          : `https://x.com${href.split("?")[0]}`;
        const parsed = getStatusIdFromHref(href);
        if (parsed) {
          statusId = parsed.id;
          tweetData.handle = parsed.handle;
        }
      }
    } else {
      const statusLinks = queryOwnAll(replyElement, SELECTORS.statusLink)
        .map((a) => ({
          el: a,
          href: a.getAttribute("href") || "",
          parsed: getStatusIdFromHref(a.getAttribute("href") || ""),
        }))
        .filter((item) => item.parsed);

      const bestLink =
        statusLinks.find((item) => (item.el.id || "").endsWith("-time")) ||
        statusLinks.find(
          (item) => !/views/i.test((item.el.textContent || "").trim())
        ) ||
        statusLinks[0];

      if (bestLink) {
        statusId = bestLink.parsed.id;
        tweetData.handle = bestLink.parsed.handle;
        tweetData.tweetUrl = `https://x.com/${bestLink.parsed.handle}/status/${bestLink.parsed.id}`;
        const iso = snowflakeToIso(statusId);
        tweetData.timestamp =
          iso !== "N/A" ? iso : (bestLink.el.textContent || "").trim() || "N/A";
      }
    }

    // 2. Handle fallbacks
    if (!tweetData.handle || tweetData.handle === "N/A") {
      if (tweetData.tweetUrl && tweetData.tweetUrl !== "N/A") {
        try {
          const url = new URL(tweetData.tweetUrl);
          const segments = url.pathname.split("/");
          const handleIdx = segments.indexOf("status") - 1;
          if (handleIdx >= 0 && segments[handleIdx]) {
            tweetData.handle = segments[handleIdx];
          }
        } catch (error) {}
      }
    }

    if (!tweetData.handle || tweetData.handle === "N/A") {
      const legacyHandleEl = queryOwn(
        replyElement,
        SELECTORS.userNameHandleLegacy
      );
      const legacyText = legacyHandleEl?.textContent?.trim() || "";
      if (legacyText.startsWith("@")) {
        tweetData.handle = legacyText.slice(1);
      }
    }

    if (!tweetData.handle || tweetData.handle === "N/A") {
      const profileLinks = queryOwnAll(replyElement, SELECTORS.profileLink);
      const handleLink = profileLinks.find((a) => {
        const href = a.getAttribute("href") || "";
        const text = (a.textContent || "").trim();
        return /^\/[^/]+$/.test(href) && text.startsWith("@");
      });
      if (handleLink) {
        tweetData.handle = handleLink.textContent.trim().slice(1);
      }
    }

    if (!tweetData.handle || tweetData.handle === "N/A") {
      const userNameContainer = queryOwn(
        replyElement,
        SELECTORS.userNameLegacy
      );
      if (userNameContainer) {
        const handleMatch = userNameContainer.textContent.match(/@(\w+)/);
        if (handleMatch && handleMatch[1]) {
          tweetData.handle = handleMatch[1];
        }
      }
    }

    // 3. Username
    const legacyUsernameEl = queryOwn(
      replyElement,
      SELECTORS.userNameDisplayLegacy
    );
    if (legacyUsernameEl) {
      tweetData.username = extractTextAndEmojis(legacyUsernameEl).trim() || "N/A";
    } else {
      const profileLinks = queryOwnAll(replyElement, SELECTORS.profileLink);
      const targetHref =
        tweetData.handle && tweetData.handle !== "N/A"
          ? `/${tweetData.handle.toLowerCase()}`
          : null;
      const displayLink =
        profileLinks.find((a) => {
          const href = (a.getAttribute("href") || "").toLowerCase();
          const text = extractTextAndEmojis(a).trim();
          return (
            text &&
            !text.startsWith("@") &&
            (targetHref ? href === targetHref : /^\/[^/]+$/.test(href))
          );
        }) ||
        profileLinks.find((a) => {
          const href = a.getAttribute("href") || "";
          const text = extractTextAndEmojis(a).trim();
          return /^\/[^/]+$/.test(href) && text && !text.startsWith("@");
        });

      if (displayLink) {
        tweetData.username = extractTextAndEmojis(displayLink).trim() || "N/A";
      }
    }

    // 4. Tweet text & RTL detection
    const tweetTextElement = queryOwnFirst(replyElement, SELECTORS.tweetText);
    if (tweetTextElement) {
      let textContent = "";
      tweetTextElement.childNodes.forEach((node) => {
        textContent += extractTextAndEmojis(node);
      });
      tweetData.text = textContent || "N/A";
      const lang = tweetTextElement.getAttribute("lang") || "";
      const rtlLanguages = ["fa", "ar", "he", "ur"];
      tweetData.isRTL = rtlLanguages.includes(lang);
    }

    // 5. Likes, replies, and views
    // Primary (new + legacy): [role="group"] aria-label carries exact unrounded numbers
    const statsContainer = queryOwn(replyElement, SELECTORS.statsGroup);
    if (statsContainer) {
      const ariaLabel = statsContainer.getAttribute("aria-label") || "";
      const repliesMatch = ariaLabel.match(/([\d,]+)\s*repl(?:y|ies)/i);
      const likesMatch = ariaLabel.match(/([\d,]+)\s*likes?/i);
      const viewsMatch = ariaLabel.match(/([\d,]+)\s*views?/i);
      if (repliesMatch) {
        tweetData.replies =
          parseInt(repliesMatch[1].replace(/,/g, ""), 10) || 0;
      }
      if (likesMatch) {
        tweetData.likes = parseInt(likesMatch[1].replace(/,/g, ""), 10) || 0;
      }
      if (viewsMatch) {
        tweetData.views = parseInt(viewsMatch[1].replace(/,/g, ""), 10) || 0;
      }
    }

    // Per-button engagement fallbacks (new data-engagement-action + legacy data-testid)
    if (!tweetData.replies) {
      const replyBtn = queryOwnFirst(replyElement, SELECTORS.engagementReply);
      const count = extractCountFromElement(replyBtn);
      if (count != null) tweetData.replies = count;
    }

    if (!tweetData.likes) {
      const likeBtn = queryOwnFirst(replyElement, SELECTORS.engagementLike);
      const count = extractCountFromElement(likeBtn);
      if (count != null) tweetData.likes = count;
    }

    if (!tweetData.views) {
      const viewsBtn = queryOwnFirst(replyElement, SELECTORS.engagementViews);
      const count = extractCountFromElement(viewsBtn);
      if (count != null) tweetData.views = count;
    }

    if (!tweetData.views) {
      const viewsLink = queryOwnAll(replyElement, SELECTORS.statusLink).find(
        (a) => /views/i.test(a.textContent || "")
      );
      if (viewsLink) {
        tweetData.views = parseCount(viewsLink.textContent);
      }
    }

    if (!tweetData.views) {
      const viewsElement = queryOwn(replyElement, SELECTORS.legacyViews);
      if (viewsElement) {
        const parentText = viewsElement.parentElement?.textContent || "";
        if (parentText.toLowerCase().includes("views")) {
          tweetData.views = parseCount(viewsElement.textContent);
        }
      }
    }

    return tweetData;
  }

  // X virtualizes the timeline with absolute cells + translateY. Document
  // scrollY comparisons miss "Discover more" and leak recommended tweets in.
  function getCellOffset(el) {
    if (!el) return Number.POSITIVE_INFINITY;
    const cell =
      el.closest?.(SELECTORS.cell) ||
      (el.matches?.(SELECTORS.cell) ? el : null);
    const target = cell || el;
    const style = target.getAttribute?.("style") || "";
    const match = style.match(/translateY\(([-\d.]+)px\)/);
    if (match) return parseFloat(match[1]);
    return target.getBoundingClientRect().top + window.scrollY;
  }

  function findDiscoverMoreCell() {
    return Array.from(document.querySelectorAll(SELECTORS.cell)).find((el) => {
      const text = (el.innerText || el.textContent || "").trim();
      return (
        text.includes("Discover more") ||
        text.includes("Sourced from across X")
      );
    });
  }

  function isPastDiscoverMore(el, discoverOffset) {
    if (discoverOffset == null) return false;
    return getCellOffset(el) >= discoverOffset - 1;
  }

  function dropRepliesPastDiscoverMore(repliesWithElements) {
    const discoverCell = findDiscoverMoreCell();
    if (!discoverCell) return repliesWithElements;
    const discoverOffset = getCellOffset(discoverCell);
    return repliesWithElements.filter(
      (r) => !isPastDiscoverMore(r.element, discoverOffset)
    );
  }

  // Add stop message handler
  try {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.action === "stopLoading") {
        isLoading = false; // Stop the loop
        sendResponse({ status: "stopped" });
        return true;
      }
    });
  } catch (error) {
    teardown();
  }

  async function startExtraction() {
    if (extracting || dead) return;
    if (!isExtensionAlive()) {
      teardown();
      return;
    }
    extracting = true;
    isLoading = true;
    try {
      // Open toolbar popup in the same turn as the click (user gesture).
      sendRuntimeMessage({ action: "openPopup" });

      let repliesWithElements = [];
      let moreReplies = true;
      let scrollAttempts = 0;
      let stagnantRounds = 0;
      let hitDiscoverMore = false;
      const maxAttempts = 50;
      const maxStagnantRounds = 3;
      const seenUrls = new Set();

      // Get main post to exclude it from replies and extract its data
      const mainPost = getMainPost();
      let mainTweetData = {};
      let mainTweetUrl = null;
      if (mainPost) {
        mainTweetData = extractReplyData(mainPost, true);
        mainTweetUrl = mainTweetData.tweetUrl;
        if (mainTweetUrl && mainTweetUrl !== "N/A") {
          seenUrls.add(mainTweetUrl);
        }
      }
      // Send initial loading state with main tweet data
      sendRuntimeMessage({
        action: "sendReplies",
        replies: [],
        mainTweet: mainTweetData,
        status: "loading",
      });

      // Handle "Show additional replies" / "Show more replies" sections
      async function expandHiddenReplies() {
        const label =
          /show (additional )?replies|show more replies|show probable spam/i;
        const clickables = Array.from(
          document.querySelectorAll(SELECTORS.clickable)
        ).filter((el) => {
          if (
            el.tagName === "ARTICLE" &&
            queryOwn(el, SELECTORS.statusLink)
          ) {
            return false;
          }
          const text = (el.innerText || el.textContent || "").trim();
          return text.length < 80 && label.test(text);
        });
        for (const button of clickables) {
          button.scrollIntoView({ block: "center" });
          button.click();
          await sleep(1200);
        }
      }

      while (moreReplies && scrollAttempts < maxAttempts && isLoading && !dead) {
        if (!isExtensionAlive()) {
          teardown();
          break;
        }
        await expandHiddenReplies();
        if (!isLoading) break;
        const previousCount = articleCount();

        const discoverCell = findDiscoverMoreCell();
        const discoverOffset = discoverCell
          ? getCellOffset(discoverCell)
          : null;
        if (discoverCell) hitDiscoverMore = true;

        const replyElements = getPostArticles().filter((el) => {
          if (el === mainPost) return false;
          if (isPastDiscoverMore(el, discoverOffset)) return false;
          const showText = el.textContent.toLowerCase();
          if (showText.includes("show additional replies")) return false;
          if (showText.includes("discover more")) return false;
          const replyData = extractReplyData(el, false);
          if (!replyData.tweetUrl || replyData.tweetUrl === "N/A") return false;
          if (replyData.tweetUrl === mainTweetUrl) return false;
          if (seenUrls.has(replyData.tweetUrl)) return false;
          return true;
        });

        replyElements.forEach((el) => {
          const replyData = extractReplyData(el, false);
          seenUrls.add(replyData.tweetUrl);
          repliesWithElements.push({
            element: el,
            data: replyData,
          });
        });

        // Drop anything that slipped past Discover more (virtualized recycle).
        repliesWithElements = dropRepliesPastDiscoverMore(repliesWithElements);

        const currentReplies = repliesWithElements.map((r) => r.data);
        sendRuntimeMessage({
          action: "sendReplies",
          replies: currentReplies,
          mainTweet: mainTweetData,
          status: "loading",
        });

        if (hitDiscoverMore) {
          moreReplies = false;
          break;
        }

        const grew = await scrollToLoadMore(previousCount);
        scrollAttempts++;
        if (grew) {
          stagnantRounds = 0;
          moreReplies = true;
        } else {
          stagnantRounds++;
          moreReplies = stagnantRounds < maxStagnantRounds;
        }
        if (!isLoading) break;
      }

      if (dead) return;

      repliesWithElements = dropRepliesPastDiscoverMore(repliesWithElements);
      const finalReplies = repliesWithElements
        .map((r) => r.data)
        .filter((reply) => reply.tweetUrl !== mainTweetUrl);

      if (!isLoading) {
        sendRuntimeMessage({
          action: "sendReplies",
          replies: finalReplies,
          mainTweet: mainTweetData,
          status: "stopped",
        });
        return;
      }

      sendRuntimeMessage({
        action: "sendReplies",
        replies: finalReplies,
        mainTweet: mainTweetData,
        status: "complete",
      });
    } catch (error) {
      if (!dead && isExtensionAlive()) {
        sendRuntimeMessage({
          action: "sendReplies",
          replies: [],
          mainTweet: {},
          status: "error",
        });
      } else {
        teardown();
      }
    } finally {
      extracting = false;
    }
  }

  // Observe DOM for SPA navigation and rerenders
  observer = new MutationObserver(() => {
    injectXtractButton();
  });

  observer.observe(document.body, { childList: true, subtree: true });
  injectXtractButton();
})();
