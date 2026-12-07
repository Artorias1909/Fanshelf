"use strict";
/**
 * Reader (/read?id=…): one chapter per view or the whole story, table of contents, series navigation,
 * reading settings (stored in the browser) and reading progress (stored on the server).
 * Chapters are loaded one by one from /api/stories/<id>/chapters/<i> and cached.
 *
 * Address: /read?id=<id>[&ch=<chapter from 1>][&q=<search terms>] – q highlights the terms in the chapter
 * and jumps to the first match (from the library's full-text search).
 *
 * Read before saving: /read?site=ao3|ffnet&sid=<id>[&ch=…] opens a story that is not in the library (a
 * "preview", see core/db_preview.py). Its chapters come from /api/previews/…; a chapter that isn't there yet is
 * loaded by the extension (Ext.call preview – AO3: the whole work at once, FF.net: chapter by chapter, the next
 * one in advance). The reading position is kept with the preview; "Save to Fanshelf" queues the normal
 * download and then switches to the saved story at the same place. No bookmarks or "new chapters" here.
 *
 * "Continue where it's new": when opening, the reader compares the seen chapter count (seen_chapters, the
 * state before this opening) with the current one. New chapters are marked in the table of contents; a notice
 * offers the jump. If you were at the end of what was known, it continues with the first new one automatically.
 *
 * Bookmarks: chapter + scroll position, optionally a note and the selected text as a quote (panel 🔖, key B).
 *
 * Two views (button 📜 in the bar or "Aa" → View, stored in the browser):
 * - Chapters: one chapter per page, ← → to turn pages.
 * - Whole story: all chapters one below the other with visible dividers. Chapters load while scrolling
 *   (appended at the bottom, prepended at the top – the reading position stays put). Which chapter is
 *   "current" is decided by the top edge of the window; progress, bookmarks, table of contents and address
 *   follow it. The position within a chapter is the share 0–1 in both views.
 *
 * Privacy: the reader loads images from other servers only on click (setting reader_remote_images =
 * "click", default) – otherwise the image server would see your IP address and when you read.
 */
(() => {
  const { api, h, fmtNum, SITE, toast, store, save } = FS;
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const storyId = parseInt(params.get("id"), 10);
  /** Read before saving: {site, sid} – or null for a saved story. */
  const pv = !storyId && /^(ao3|ffnet)$/.test(params.get("site") || "") && /^\d+$/.test(params.get("sid") || "")
    ? { site: params.get("site"), sid: params.get("sid") } : null;
  const base = pv ? `/api/previews/${pv.site}/${pv.sid}` : `/api/stories/${storyId}`;
  const readerUrl = ch => (pv ? `/read?site=${pv.site}&sid=${pv.sid}&ch=${ch}` : `/read?id=${storyId}&ch=${ch}`);
  let story, cur = 0, cache = new Map(), saveTimer, restoring = false;
  let newFrom = null;                     // index of the first new chapter (since the last opening) or null
  let bookmarks = [];
  let remoteImages = "click";             // from the settings: "click" | "allow"

  /**
   * Replace images from other servers with a button; a click loads exactly that image.
   * The image only gets its address after being inserted into the document – before that the browser
   * loads nothing, because the chapter text is parsed in a <template> (template content loads no resources).
   */
  function guardImages(root) {
    if (remoteImages === "allow") return;
    for (const img of root.querySelectorAll("img[src]")) {
      let url;
      try { url = new URL(img.getAttribute("src"), location.href); } catch { continue; }
      if (url.origin === location.origin || url.protocol === "data:") continue;
      img.dataset.src = url.href;
      img.removeAttribute("src");
      const btn = h("button", { type: "button", class: "img-blocked", title: url.href,
        onclick: () => { img.src = img.dataset.src; btn.replaceWith(img); } }, t("img.load", { host: url.hostname }));
      img.replaceWith(btn);
    }
  }
  const searchTerms = parseTerms(params.get("q") || "");

  /** Search terms like on the server: words, "quoted text" as a phrase. */
  function parseTerms(q) {
    q = q.replace(/[„“”]/g, '"');
    return [...q.matchAll(/"([^"]+)"|(\S+)/g)].map(m => (m[1] || m[2]).trim()).filter(x => x.length >= 2);
  }

  /** Highlight search terms in the chapter text with <mark> (text nodes only, no HTML). → first mark */
  function highlight(root, terms) {
    if (!terms.length) return null;
    const re = new RegExp(terms.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) { re.lastIndex = 0; if (re.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode); }
    let first = null;
    for (const node of nodes) {
      const frag = document.createDocumentFragment(), text = node.nodeValue;
      let last = 0;
      for (const m of text.matchAll(re)) {
        frag.append(text.slice(last, m.index));
        const mark = h("mark", {}, m[0]);
        first = first || mark;
        frag.append(mark);
        last = m.index + m[0].length;
      }
      frag.append(text.slice(last));
      node.replaceWith(frag);
    }
    return first;
  }

  // ---------- display ----------
  const prefs = Object.assign({ font: "serif", size: 19, width: "normal", lh: "1.7", mode: "chapter", gestures: "on" }, store("fs-reader", {}));
  const scrollMode = () => prefs.mode === "scroll";
  /** Apply and store the reading settings (font, size, width, line spacing, view). */
  function applyPrefs() {
    const b = document.body;
    b.style.setProperty("--fs", prefs.size + "px");
    b.style.setProperty("--lh", prefs.lh);
    b.classList.toggle("font-sans", prefs.font === "sans");
    b.classList.remove("w-narrow", "w-wide", "w-xwide");
    if (prefs.width !== "normal") b.classList.add("w-" + prefs.width);
    $("s-size").textContent = prefs.size + " px";
    const mark = (id, v) => $(id).querySelectorAll("button").forEach(x => x.classList.toggle("on", x.dataset.v === String(v)));
    mark("s-theme", FS.getTheme()); mark("s-design", FS.getDesign()); mark("s-fx", FS.getEffects() ? "on" : "off"); mark("s-font", prefs.font); mark("s-width", prefs.width); mark("s-lh", prefs.lh);
    mark("s-mode", prefs.mode); mark("s-gest", prefs.gestures);
    b.classList.toggle("gestures", prefs.gestures !== "off");
    b.classList.toggle("mode-scroll", scrollMode());
    const mb = $("r-mode-btn");
    mb.classList.toggle("on", scrollMode());
    mb.setAttribute("aria-pressed", String(scrollMode()));
    mb.title = t(scrollMode() ? "r.modeToChapters" : "r.modeToScroll");
    save("fs-reader", prefs);
  }
  const seg = (id, fn) => $(id).addEventListener("click", e => { if (e.target.dataset.v) { fn(e.target.dataset.v); applyPrefs(); } });
  seg("s-theme", v => FS.setTheme(v));
  seg("s-design", v => FS.setDesign(v));
  seg("s-fx", v => FS.setEffects(v === "on"));
  seg("s-font", v => (prefs.font = v));
  seg("s-width", v => (prefs.width = v));
  seg("s-lh", v => (prefs.lh = v));
  seg("s-mode", v => setMode(v));
  seg("s-gest", v => (prefs.gestures = v));
  $("r-mode-btn").onclick = () => { setMode(scrollMode() ? "chapter" : "scroll"); applyPrefs(); };
  $("s-smaller").onclick = () => { prefs.size = Math.max(13, prefs.size - 1); applyPrefs(); };
  $("s-bigger").onclick = () => { prefs.size = Math.min(30, prefs.size + 1); applyPrefs(); };
  $("r-settings-btn").onclick = () => ($("r-settings").hidden = !$("r-settings").hidden);
  document.addEventListener("click", e => {
    if (!$("r-settings").hidden && !e.target.closest("#r-settings, #r-settings-btn")) $("r-settings").hidden = true;
  });
  applyPrefs();

  // ---------- chapters ----------
  async function fetchChapter(i) {
    if (!cache.has(i)) {
      const p = pv ? previewChapter(i) : api("GET", `${base}/chapters/${i}`);
      cache.set(i, p);
      p.catch(() => cache.delete(i));            // a failed load may be tried again
    }
    return cache.get(i);
  }

  // ---------- read before saving ----------
  /** Let the extension load chapter i (0-based) of the preview from AO3/FF.net. */
  const PREVIEW_EXT = "4.6.0";              // first extension version that knows "preview"
  /** Is the extension new enough? (an older one would silently ignore the request) */
  const extensionNewEnough = async () => Ext.atLeast(await Ext.version(), PREVIEW_EXT);
  async function loadFromSite(i) {
    if (!(await Ext.whenReady())) throw new Error(t("pv.noExt"));
    if (!(await extensionNewEnough())) throw new Error(t("pv.oldExt", { v: PREVIEW_EXT }));
    try {
      return await Ext.call({ type: "preview", site: pv.site, sid: pv.sid, index: i }, 240000);
    } catch (e) {
      const key = "pv.err." + e.message;
      throw new Error(t(key) !== key ? t(key) : t("pv.err.other", { e: e.message }));
    }
  }
  /** A preview chapter: from the server, otherwise loaded through the extension first. */
  async function previewChapter(i) {
    try {
      return await api("GET", `${base}/chapters/${i}`);
    } catch (e) {
      if (e.code !== "chapter_missing") throw e;
    }
    await loadFromSite(i);
    if (story && story.chapters[i]) story.chapters[i].cached = true;
    return api("GET", `${base}/chapters/${i}`);
  }
  /** A chapter couldn't be loaded: in a preview the message replaces the text (with "try again"), otherwise a toast. */
  function chapterFailed(i, pos, e) {
    if (!pv) return toast(t("r.chapterError", { e: e.message }));
    $("r-content").replaceChildren(h("p", { class: "pv-loading" }, e.message, " ",
      h("button", { class: "btn small", onclick: () => show(i, pos) }, t("pv.retry"))));
  }
  /** Placeholder while a chapter comes from the site (FF.net takes a moment per chapter). */
  function showLoading(i) {
    if (!pv || (cache.has(i) && story.chapters[i] && story.chapters[i].cached)) return;
    $("r-content").replaceChildren(h("p", { class: "muted pv-loading" },
      t("pv.loading", { site: SITE[pv.site], n: i + 1 })));
  }

  /** "Save to Fanshelf": queue the normal download, then continue in the saved story at the same place. */
  async function savePreview() {
    const btn = $("r-save");
    btn.disabled = true;
    btn.textContent = t("pv.saving");
    const here = currentPos();
    await api("POST", `${base}/progress`, { chapter: here.ch, pos: Math.round(here.pos * 1000) / 1000 }).catch(() => {});
    try {
      await Ext.call({ type: "enqueue", source: "button",
                       items: [{ site: pv.site, sid: pv.sid, title: story.title, author: story.author, fandoms: story.fandoms }] });
    } catch (e) {
      btn.disabled = false; btn.textContent = t("pv.save"); toast(t("pv.err.other", { e: e.message })); return;
    }
    const key = `${pv.site}:${pv.sid}`;
    const onQueue = d => {
      const job = ((d && d.state && d.state.jobs) || []).filter(j => `${j.site}:${j.sid}` === key).pop();
      if (!job) return;
      if (job.status === "running" && job.progress && job.progress.step === "chapter") {
        btn.textContent = t("pv.savingN", { n: job.progress.n, total: job.progress.total });
      } else if (job.status === "done" || job.status === "skipped") {
        const id = job.result && job.result.id;
        const now = currentPos();
        if (id) location.replace(`/read?id=${id}&ch=${now.ch + 1}`);
      } else if (job.status === "error") {
        btn.disabled = false; btn.textContent = t("pv.save");
        toast(t("pv.saveFailed", { e: job.errorMsg || job.error }));
      }
    };
    Ext.on("queue", onQueue);
    Ext.call({ type: "queueState" }).then(state => onQueue({ state })).catch(() => {});
  }

  /** Header notice "not saved yet" with the save button and "forget". */
  function renderPreviewBanner() {
    const box = $("r-new");
    box.hidden = false;
    box.classList.add("pv-banner");
    box.replaceChildren(h("span", {}, t("pv.banner")),
      h("button", { class: "btn small ghost needs-write", onclick: async () => {
        await api("DELETE", base).catch(() => {});
        location.href = "/";
      } }, t("pv.forget")));
  }

  /** Open a preview: from the server, or loaded through the extension first. → false if it can't be read. */
  async function loadPreviewStory(want) {
    let res;
    try {
      res = await api("GET", base);
    } catch (e) {
      if (e.code !== "preview_missing") throw e;
      $("r-content").replaceChildren(h("p", { class: "muted pv-loading" }, t("pv.loading", { site: SITE[pv.site], n: want + 1 })));
      await loadFromSite(want);
      res = await api("GET", base);
    }
    if (res.saved_id) {                     // saved meanwhile (or from the start) → the real story
      location.replace(`/read?id=${res.saved_id}` + (params.get("ch") ? `&ch=${params.get("ch")}` : ""));
      return null;
    }
    return res;
  }

  /** Header with title, author, series (previous/next) and metadata. */
  function renderInfo() {
    const s = story, info = $("r-info");
    const rows = [[t("i.source"), h("a", { href: s.url, target: "_blank", rel: "noopener" }, SITE[s.site] + " ↗")],
      [t("i.fandom"), s.fandoms.join(", ")], [t("i.rating"), s.rating], [t("i.language"), s.language],
      [t("i.status"), t("status." + (s.status || "in_progress"))],
      [t("i.size"), t("i.sizeVal", { words: fmtNum(s.words), n: s.chapter_count, total: s.chapters_total || "?" })],
      [t("i.published"), s.published && `${FS.fmtDay(s.published)} (${FS.since(s.published)})`],
      [t(s.status === "complete" ? "i.finished" : "i.updated"), s.updated && `${FS.fmtDay(s.updated)} (${FS.since(s.updated)})`]];
    for (const x of s.series || []) rows.push([t("i.series"), t("i.seriesVal", { name: x.name, part: x.part || "?", total: x.total || "?" })]);
    for (const [k, v] of Object.entries(s.tags || {})) if (v && v.length && k !== "series" && k !== "fandom_tags") rows.push([t("i." + k), v.join(", ")]);
    const summary = h("div", { class: "prose", style: "font-size:1rem" });
    summary.innerHTML = s.summary || ""; // sanitized on the server
    info.replaceChildren(
      h("h1", {}, s.title),
      h("div", { class: "muted" }, t("card.by") + " ",
        ...Authors.parse(s).flatMap((a, i) => [i ? ", " : "", h("a", { href: `/?author=${encodeURIComponent(a.key)}`,
          title: t("card.authorTitle", { name: a.name }) }, a.pseud ? `${a.pseud} (${a.name})` : a.name)]),
        Authors.parse(s).length ? "" : (s.author || "")),
      summary,
      details(s, rows),
      s.id && typeof Reception !== "undefined" ? Reception.box(s) : null);
  }

  /** Key facts in one line; the full table folds out under "Details" (open/closed is remembered). */
  function details(s, rows) {
    const facts = [s.fandoms.join(", "), s.rating,
      t("i.sizeVal", { words: fmtNum(s.words), n: s.chapter_count, total: s.chapters_total || "?" }),
      t("status." + (s.status || "in_progress"))].filter(Boolean).join(" · ");
    const box = h("details", { class: "r-details", open: store("fs-reader-details", false) },
      h("summary", {}, h("span", { class: "muted" }, facts), h("span", { class: "r-more" }, t("r.details"))),
      h("dl", {}, rows.filter(r => r[1]).flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])));
    box.addEventListener("toggle", () => save("fs-reader-details", box.open));
    return box;
  }

  /** Chapter text as a fragment (images intercepted) – via a <template>, where the browser loads nothing yet. */
  function chapterFragment(ch) {
    const tpl = document.createElement("template");
    tpl.innerHTML = ch.html;                 // sanitized on the server, the CSP blocks scripts
    guardImages(tpl.content);
    markOpening(tpl.content);
    return tpl.content;
  }
  /** Tag the first real paragraph so designs can give it an initial (drop cap). */
  function markOpening(root) {
    for (const p of root.querySelectorAll("p")) {
      const text = p.textContent.trim();
      if (text.length < 60) continue;            // skip "A/N", short headers, dividers
      if (/^[\p{L}"„“‚'«»(]/u.test(text)) p.classList.add("opening");
      return;
    }
  }
  const chapTitle = (ch, i) => h("h2", { class: "chaptitle" }, ch.title,
    newFrom !== null && i >= newFrom ? h("span", { class: "badge new" }, t("rn.newBadge")) : null);

  /** Point the bar, address and title to chapter i (both views). */
  function setCurrent(i, words) {
    cur = i;
    $("r-chapter").value = String(i);
    $("r-pos").textContent = t("r.pos", { n: i + 1, total: story.chapter_count, words: fmtNum(words || 0) });
    const c = story.chapters[i];
    document.title = `${c ? c.title : i + 1} – ${story.title}`;
    history.replaceState(null, "", readerUrl(i + 1));
    renderMarks();
  }

  /** Show chapter i at position pos (0–1) – in the view currently chosen. */
  function show(i, pos = 0) {
    i = Math.max(0, Math.min(story.chapter_count - 1, i));
    return scrollMode() ? showScroll(i, pos) : showChapter(i, pos);
  }

  /** Chapter view: show chapter i alone and scroll to the position. */
  async function showChapter(i, pos = 0) {
    showLoading(i);
    let ch;
    try { ch = await fetchChapter(i); } catch (e) { return chapterFailed(i, pos, e); }
    loaded = null;
    $("r-info").hidden = i !== 0;
    const art = $("r-content");
    art.replaceChildren(chapterFragment(ch));
    art.prepend(chapTitle(ch, i));
    const hit = highlight(art, searchTerms);
    setCurrent(i, ch.words);
    renderSeriesNav(i);
    $("r-prev").disabled = i === 0;
    $("r-next").disabled = i >= story.chapter_count - 1;
    restoring = true;
    requestAnimationFrame(() => {
      const max = document.documentElement.scrollHeight - innerHeight;
      if (hit && pos === 0) hit.scrollIntoView({ block: "center" });            // a search hit takes precedence
      else scrollTo(0, pos > 0 ? pos * max : (i === 0 ? 0 : $("r-content").offsetTop - 60));
      restoring = false; onScroll();
    });
    if (i + 1 < story.chapter_count) fetchChapter(i + 1); // preload
    persist();
  }

  // ---------- whole story (endless scroll) ----------
  /** Loaded range in the endless view: {first, last}, or null (chapter view). */
  let loaded = null, growing = false;
  const sectionOf = i => $("r-content").querySelector(`section.chap[data-idx="${i}"]`);

  /** Section for chapter i: divider, chapter number, title, text. */
  function buildSection(i, ch) {
    const sec = h("section", { class: "chap", "data-idx": String(i) },
      i > 0 ? h("div", { class: "chap-sep", "aria-hidden": "true" }, h("span", {}, "❦")) : null,
      h("div", { class: "chap-no muted" }, t("r.chapOf", { n: i + 1, total: story.chapter_count })),
      chapTitle(ch, i));
    sec.append(chapterFragment(ch));
    return sec;
  }

  /** Build the endless view from chapter i (or scroll there if it is already loaded). */
  async function showScroll(i, pos = 0) {
    if (loaded && i >= loaded.first && i <= loaded.last) return scrollToChapter(i, pos);
    showLoading(i);
    let ch;
    try { ch = await fetchChapter(i); } catch (e) { return chapterFailed(i, pos, e); }
    const art = $("r-content");
    const sec = buildSection(i, ch);
    art.replaceChildren(sec);
    loaded = { first: i, last: i };
    $("r-info").hidden = i !== 0;
    const hit = highlight(sec, searchTerms);
    setCurrent(i, ch.words);
    updateScrollEnd();
    restoring = true;
    requestAnimationFrame(() => {
      if (hit && pos === 0) hit.scrollIntoView({ block: "center" });
      else placeIn(sec, pos, i === 0 && pos === 0);
      restoring = false;
      onScroll();
    });
    persist();
  }

  /** Scroll to position pos (0–1) in the section; at the very top for chapter 1 with the header. */
  function placeIn(sec, pos, top) {
    if (top) return scrollTo(0, 0);
    // pos 0 = chapter start below the divider; otherwise exactly the inverse of scrollPos()
    const sep = sec.firstElementChild && sec.firstElementChild.classList.contains("chap-sep") ? sec.firstElementChild.offsetHeight : 0;
    scrollTo(0, Math.max(0, sec.offsetTop + (pos > 0 ? pos * sec.offsetHeight : sep) - 70));
  }
  function scrollToChapter(i, pos) {
    const sec = sectionOf(i);
    if (!sec) return;
    restoring = true;
    placeIn(sec, pos, i === 0 && pos === 0);
    requestAnimationFrame(() => { restoring = false; onScroll(); });
  }

  /** Show the series links at the bottom only once the last chapter is loaded. */
  function updateScrollEnd() {
    const atEnd = loaded && loaded.last === story.chapter_count - 1;
    if (atEnd) renderSeriesNav(story.chapter_count - 1);
    else $("r-series-nav").hidden = true;
  }

  /** Load more: append a chapter at the bottom, prepend one at the top (the reading position stays). */
  async function grow() {
    if (!loaded || growing || restoring) return;
    const doc = document.documentElement;
    const nearBottom = scrollY + innerHeight > doc.scrollHeight - innerHeight * 1.5;
    const nearTop = scrollY < innerHeight * 1.2;
    let i;
    if (nearBottom && loaded.last < story.chapter_count - 1) i = loaded.last + 1;
    else if (nearTop && loaded.first > 0) i = loaded.first - 1;
    else return;
    growing = true;
    try {
      const ch = await fetchChapter(i);
      if (!loaded) return;                               // the view was switched meanwhile
      const sec = buildSection(i, ch);
      highlight(sec, searchTerms);
      if (i > loaded.last) {
        $("r-content").append(sec);
        loaded.last = i;
        updateScrollEnd();
      } else {
        const before = doc.scrollHeight;
        $("r-content").prepend(sec);
        if (i === 0) $("r-info").hidden = false;
        loaded.first = i;
        scrollBy(0, doc.scrollHeight - before);           // text inserted above → keep the reading position
      }
      const next = i > cur ? i + 1 : i - 1;
      if (next >= 0 && next < story.chapter_count) fetchChapter(next);   // preload
    } catch (e) {
      toast(t("r.chapterError", { e: e.message }));
    } finally {
      growing = false;
    }
    requestAnimationFrame(grow);                         // in case there isn't enough text yet
  }

  /** Current chapter + share within it (top edge of the window below the bar). */
  function scrollPos() {
    const secs = $("r-content").querySelectorAll("section.chap");
    if (!secs.length) return { ch: cur, pos: 0 };
    const doc = document.documentElement;
    if (loaded.last === story.chapter_count - 1 && scrollY >= doc.scrollHeight - innerHeight - 4) {
      return { ch: loaded.last, pos: 1 };               // at the very bottom = read to the end
    }
    const line = scrollY + 70;
    let sec = secs[0];
    for (const x of secs) { if (x.offsetTop <= line) sec = x; else break; }
    const pos = sec.offsetHeight ? (line - sec.offsetTop) / sec.offsetHeight : 0;
    return { ch: parseInt(sec.dataset.idx, 10), pos: Math.min(1, Math.max(0, pos)) };
  }

  /** Switch the view and keep reading at the same place. */
  function setMode(mode) {
    if (mode === prefs.mode || !story) { prefs.mode = mode; return; }
    const here = currentPos();
    prefs.mode = mode;
    loaded = null;
    applyPrefs();
    show(here.ch, here.pos);
  }

  // ---------- series: previous / next part ----------
  function renderSeriesNav(i) {
    const nav = $("r-series-nav");
    const last = i === story.chapter_count - 1, first = i === 0;
    const links = [];
    for (const x of story.series || []) {
      if (last && x.next) {
        const n = x.next;
        links.push(n.story_id
          ? h("a", { class: "btn primary", href: `/read?id=${n.story_id}` }, t("r.nextPart", { n: n.part, title: n.title || "" }))
          : h("a", { class: "btn", href: `https://archiveofourown.org/works/${n.sid}`, target: "_blank", rel: "noopener" },
              t("r.nextPartAo3", { n: n.part, title: n.title || "" })));
      }
      if (first && x.prev && x.prev.story_id) {
        links.push(h("a", { class: "btn ghost", href: `/read?id=${x.prev.story_id}` }, t("r.prevPart", { n: x.prev.part, title: x.prev.title || "" })));
      }
    }
    nav.hidden = !links.length;
    nav.replaceChildren(...links);
  }

  // ---------- progress ----------
  function scrollFraction() {
    const max = document.documentElement.scrollHeight - innerHeight;
    return max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 1;
  }
  /** Reading position {ch, pos} – in the chapter view the chapter and the scroll share of the page. */
  function currentPos() {
    return loaded ? scrollPos() : { ch: cur, pos: scrollFraction() };
  }
  /** May this reader save the progress? (locally always, on the home network only with sync) */
  const canSave = () => !FS.readonly || FS.sync;
  const POS_KEY = () => "fs-pos-" + (pv ? `${pv.site}-${pv.sid}` : storyId);
  /** Remember the position last saved here – that's how the reader notices another device read on. */
  function rememberLocal(ch, pos) {
    try { localStorage.setItem(POS_KEY(), JSON.stringify({ ch, pos })); } catch { /* private/full */ }
  }
  /** Progress to the server: locally via PATCH, on the home network via its own progress route. */
  function sendProgress(ch, pos, read, keepalive) {
    rememberLocal(ch, pos);
    if (pv) return api("POST", `${base}/progress`, { chapter: ch, pos }, { keepalive }).catch(() => {});
    const body = FS.readonly ? { chapter: ch, pos, ...(read ? { read: true } : {}) }
                             : { progress_chapter: ch, progress_pos: pos, ...(read ? { read_state: "read" } : {}) };
    return api(FS.readonly ? "POST" : "PATCH", FS.readonly ? `/api/stories/${storyId}/progress` : `/api/stories/${storyId}`,
               body, { keepalive }).catch(() => {});
  }
  /** Send the reading progress (chapter + position) to the server 700 ms after the last scroll.
   *  At the end of a complete story it is marked as "read" automatically. */
  function persist() {
    if (!canSave()) return;                 // home network without sync: read only
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const here = currentPos();
      const pos = Math.round(here.pos * 1000) / 1000;
      let read = false;
      if (!pv && here.ch === story.chapter_count - 1 && pos > 0.97 && story.status === "complete" && story.read_state !== "read") {
        read = true; story.read_state = "read"; toast(t("r.markedRead"));
      }
      sendProgress(here.ch, pos, read);
    }, 700);
  }
  let lastY = 0;
  /** Update the progress bar and remember the position. */
  function onScroll() {
    if (loaded && story) {
      // endless view: bar = whole story; follow chapter changes while scrolling
      const here = scrollPos();
      if (here.ch !== cur) {
        const c = cache.get(here.ch);
        setCurrent(here.ch, 0);
        if (c) c.then(x => { if (cur === here.ch) setCurrent(here.ch, x.words); }).catch(() => {});
      }
      $("progressbar").firstElementChild.style.width = ((here.ch + here.pos) / story.chapter_count * 100) + "%";
      if (!restoring) grow();
    } else {
      $("progressbar").firstElementChild.style.width = (scrollFraction() * 100) + "%";
    }
    const bar = document.querySelector(".readbar");
    if (scrollY > lastY + 8 && scrollY > 120) bar.classList.add("hide");
    else if (scrollY < lastY - 8) bar.classList.remove("hide");
    lastY = scrollY;
    if (!restoring && story) persist();
  }
  addEventListener("scroll", onScroll, { passive: true });
  addEventListener("pagehide", () => {
    if (!story || !canSave()) return;
    clearTimeout(saveTimer);
    const here = currentPos();
    sendProgress(here.ch, here.pos, false, true);
  });

  // ---------- another device ----------
  /** Notice when someone read on on another device since the last reading here – with a way back. */
  function renderElsewhere() {
    const box = $("r-sync");
    let local = null;
    try { local = JSON.parse(localStorage.getItem(POS_KEY()) || "null"); } catch { /* ignore */ }
    const ch = story.progress_chapter || 0, pos = story.progress_pos || 0;
    const moved = local && (local.ch !== ch || Math.abs((local.pos || 0) - pos) > 0.03);
    const device = story.progress_device || "";
    if (!story.progress_at || (!moved && (local || device.startsWith("Fanshelf")))) return (box.hidden = true);
    box.hidden = false;
    const close = h("button", { class: "btn small ghost", onclick: () => (box.hidden = true) }, t("rn.dismiss"));
    if (moved) {
      box.replaceChildren(
        h("span", {}, t("rs.moved", { device: device || "?", ago: FS.ago(story.progress_at), n: ch + 1 })),
        h("button", { class: "btn small", onclick: () => { box.hidden = true; show(local.ch, local.pos); } },
          t("rs.back", { n: local.ch + 1 })), close);
    } else {
      box.replaceChildren(h("span", {}, t("rs.elsewhere", { device, ago: FS.ago(story.progress_at) })), close);
    }
  }

  // ---------- new chapters ----------
  /** Notice "N new chapters" with a jump to the first new one. */
  function renderNewBanner() {
    const box = $("r-new");
    if (newFrom === null) return (box.hidden = true);
    box.hidden = false;
    box.replaceChildren(h("span", {}, t("rn.banner", { n: story.chapter_count - newFrom })),
      h("button", { class: "btn small primary", onclick: () => show(newFrom) }, t("rn.jump", { n: newFrom + 1 })),
      h("button", { class: "btn small ghost", "aria-label": t("rn.dismiss"), onclick: () => (box.hidden = true) }, "✕"));
  }

  // ---------- bookmarks ----------
  async function loadMarks() {
    if (pv) { bookmarks = []; return renderMarks(); }
    try { bookmarks = await api("GET", `/api/stories/${storyId}/bookmarks`); } catch { bookmarks = []; }
    renderMarks();
  }

  /** List in the panel; bookmarks in the current chapter are highlighted. */
  function renderMarks() {
    const list = $("bm-list");
    $("r-marks-btn").classList.toggle("has", bookmarks.length > 0);
    $("r-marks-btn").title = t("bm.title") + (bookmarks.length ? ` (${bookmarks.length})` : "");
    if (!bookmarks.length) return list.replaceChildren(h("li", { class: "muted small" }, t("bm.none")));
    list.replaceChildren(...bookmarks.map(b => {
      const chap = story.chapters.find(c => c.idx === b.chapter);
      return h("li", { class: b.chapter === cur ? "here" : "" },
        h("button", { class: "bm-jump", onclick: () => { $("r-marks").hidden = true; show(b.chapter, b.pos); } },
          h("b", {}, chap ? chap.title : t("ft.chapter", { n: b.chapter + 1 })), h("span", { class: "muted small" }, ` · ${Math.round(b.pos * 100)} %`),
          b.quote ? h("q", {}, b.quote) : null,
          b.note ? h("span", { class: "bm-note" }, b.note) : null),
        h("span", { class: "bm-actions needs-write" },
          h("button", { class: "btn ghost small", title: t("bm.editNote"), onclick: () => editMark(b) }, "✎"),
          h("button", { class: "btn ghost small", title: t("bm.delete"), onclick: () => deleteMark(b) }, "✕")));
    }));
  }

  /** Text selected in the chapter (for the quote) – or "". */
  function selectedQuote() {
    const sel = getSelection();
    return sel && sel.rangeCount && $("r-content").contains(sel.anchorNode) ? sel.toString().trim().slice(0, 1000) : "";
  }
  /** Remembered when the panel opens – otherwise a click into the note field clears the selection. */
  let pendingQuote = "";

  /** Bookmark at the current position; text selected in the chapter becomes the quote. */
  async function addMark() {
    const quote = selectedQuote() || pendingQuote;
    try {
      const here = currentPos();
      const b = await api("POST", `/api/stories/${storyId}/bookmarks`, { chapter: here.ch, pos: here.pos, note: $("bm-note").value.trim(), quote });
      bookmarks = [...bookmarks, b].sort((x, y) => x.chapter - y.chapter || x.pos - y.pos);
      $("bm-note").value = "";
      pendingQuote = ""; $("bm-quote").hidden = true;
      renderMarks();
      toast(t("bm.added"));
    } catch (e) { toast(t("err.generic", { e: e.message })); }
  }
  async function editMark(b) {
    const note = prompt(t("bm.editNote"), b.note || "");
    if (note === null) return;
    try { await api("PATCH", `/api/bookmarks/${b.id}`, { note }); b.note = note.trim() || null; renderMarks(); }
    catch (e) { toast(t("err.generic", { e: e.message })); }
  }
  async function deleteMark(b) {
    try { await api("DELETE", `/api/bookmarks/${b.id}`); bookmarks = bookmarks.filter(x => x !== b); renderMarks(); }
    catch (e) { toast(t("err.generic", { e: e.message })); }
  }
  $("bm-add").onclick = addMark;
  $("r-marks-btn").onclick = () => {
    const opening = $("r-marks").hidden;
    if (opening) {
      pendingQuote = selectedQuote();
      $("bm-quote").textContent = pendingQuote;
      $("bm-quote").hidden = !pendingQuote;
    }
    $("r-marks").hidden = !opening;
    $("r-settings").hidden = true;
  };
  document.addEventListener("click", e => {
    if (!$("r-marks").hidden && !e.target.closest("#r-marks, #r-marks-btn")) $("r-marks").hidden = true;
  });

  // ---------- navigation ----------
  $("r-prev").onclick = () => show(cur - 1);
  $("r-next").onclick = () => show(cur + 1);
  $("r-chapter").onchange = e => show(parseInt(e.target.value, 10));
  addEventListener("keydown", e => {
    if (e.target.closest("input, select, textarea") || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "b" && !FS.readonly && !pv) addMark();                // bookmark at this position
    else if (e.key === "ArrowRight" && cur < story.chapter_count - 1) show(cur + 1);
    else if (e.key === "ArrowLeft" && cur > 0) show(cur - 1);
  });

  // ---------- touch: swipe for the next/previous chapter, tap the edge to turn a page ----------
  // Only for fingers (not mouse or pen), and never on links, buttons, open panels or while selecting text.
  let touch = null;
  const gesturesOn = () => prefs.gestures !== "off";
  const ignoreTouch = el => el.closest("a, button, input, select, textarea, summary, .panel, .readbar, .chapnav, details");
  addEventListener("touchstart", e => {
    touch = null;
    if (!gesturesOn() || e.touches.length !== 1 || ignoreTouch(e.target)) return;
    const p = e.touches[0];
    touch = { x: p.clientX, y: p.clientY, t: Date.now(), sy: scrollY };
  }, { passive: true });
  addEventListener("touchend", e => {
    const s = touch; touch = null;
    if (!s || !story || e.changedTouches.length !== 1) return;
    const p = e.changedTouches[0], dx = p.clientX - s.x, dy = p.clientY - s.y, dt = Date.now() - s.t;
    if (String(getSelection() || "").trim()) return;                       // selecting text
    if (Math.abs(dx) > 70 && Math.abs(dy) < Math.abs(dx) * 0.5 && dt < 700) {
      if (dx < 0 && cur < story.chapter_count - 1) show(cur + 1);
      else if (dx > 0 && cur > 0) show(cur - 1);
      return;
    }
    // a short tap without moving: the outer fifth of the screen turns one page
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && dt < 350 && Math.abs(scrollY - s.sy) < 5) {
      const edge = innerWidth * 0.2, page = innerHeight - 80;
      if (p.clientX > innerWidth - edge) { e.preventDefault(); scrollBy({ top: page, behavior: "smooth" }); }
      else if (p.clientX < edge) { e.preventDefault(); scrollBy({ top: -page, behavior: "smooth" }); }
    }
  });

  /** Load the story, build the table of contents and continue at the last reading position. */
  async function init() {
    if (!storyId && !pv) { location.href = "/"; return; }
    try { remoteImages = (await api("GET", "/api/settings")).reader_remote_images || "click"; } catch { /* default */ }
    const fail = msg => document.body.replaceChildren(h("p", { style: "padding:2rem" }, msg + " ", h("a", { href: "/" }, t("r.backTitle"))));
    if (pv) {
      document.body.classList.add("previewing");
      $("r-marks-btn").hidden = true;
      $("r-save").hidden = FS.readonly;
      $("r-save").onclick = savePreview;
      try { story = await loadPreviewStory(Math.max(0, (parseInt(params.get("ch"), 10) || 1) - 1)); }
      catch (e) {
        fail(e.message);
        if (!Ext.available() && !FS.readonly) {           // e.g. on the phone: let a PC/Mac fetch it later
          const url = pv.site === "ao3" ? `https://archiveofourown.org/works/${pv.sid}` : `https://www.fanfiction.net/s/${pv.sid}/1/`;
          document.body.append(h("p", { style: "padding:0 2rem" }, h("button", { class: "btn primary", onclick: async ev => {
            ev.target.disabled = true;
            try { const r = await api("POST", "/api/wishlist", { url, source: "reader" }); ev.target.textContent = r.saved_id ? t("add.have") : t("add.ok"); }
            catch (err) { ev.target.disabled = false; toast(err.message); }
          } }, t("pv.wish"))));
        }
        return;
      }
      if (!story) return;
    } else {
      try { story = await api("GET", `/api/stories/${storyId}`); }
      catch (e) { fail(t("r.notFound")); return; }
    }
    $("r-title").textContent = story.title;
    $("r-author").textContent = story.author ? "· " + story.author : "";
    // new chapters since the last opening (seen_chapters is still the old state)
    const seen = story.seen_chapters || 0;
    newFrom = seen > 0 && story.chapter_count > seen ? seen : null;
    $("r-chapter").replaceChildren(...story.chapters.map(c => h("option", { value: String(c.idx) },
      c.title + (newFrom !== null && c.idx >= newFrom ? " · " + t("rn.newBadge") : ""))));
    renderInfo();
    if (pv) renderPreviewBanner();
    else { renderNewBanner(); renderElsewhere(); }
    rememberLocal(story.progress_chapter || 0, story.progress_pos || 0);   // state when opening = "here"
    loadMarks();
    if (!FS.readonly && !pv) api("PATCH", `/api/stories/${storyId}`, { opened: true }).catch(() => {});
    const want = parseInt(params.get("ch"), 10);
    if (want > 0) show(want - 1, want - 1 === story.progress_chapter && !searchTerms.length ? story.progress_pos : 0);
    else if (newFrom !== null && (story.progress_chapter > newFrom - 1 || (story.progress_chapter === newFrom - 1 && story.progress_pos > 0.9))) {
      show(newFrom);                       // at the end of what was known → continue with the first new chapter
      toast(t("rn.continued"));
    } else show(story.progress_chapter, story.progress_pos);
  }
  init();
})();
