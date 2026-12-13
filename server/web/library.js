"use strict";
/**
 * Library (start page): state, filters, cards, settings, loading.
 *
 * Panels in their own files (they get the context `ctx`):
 *   panel-series.js   series overview        panel-author.js  author profile + online work list
 *   queue-popover.js  download queue in the header
 *
 * Performance (tested with 2000 stories):
 *   - Every card is built once and reused (WeakMap story → element); filtering only reorders
 *     existing elements. Cards are rebuilt only for new data.
 *   - The search is debounced (filtering only after a short typing pause).
 *   - The browser doesn't render cards outside the visible area (CSS content-visibility).
 *
 * Full-text search: with "In text" ticked, the search box searches all chapters (GET /api/search) and the
 * list shows matches instead of cards. A click opens the reader at the chapter with the term highlighted.
 * Read-only mode (home network): editing elements carry .needs-write and are hidden.
 */
(() => {
  const { api, h, fmtNum, SITE, READ_STATES, toast, store, save, ago, fmtDay, since } = FS;
  const $ = id => document.getElementById(id);
  const SEARCH_DELAY_MS = 150;

  // ---------------------------------------------------------------- state
  let stories = [], seriesList = [], authors = new Map(), shelves = [];
  let qstate = { jobs: [], queued: 0, running: 0 };
  let cards = new WeakMap();              // story object → finished card element
  let tagFilter = null;                   // {kind: "fandoms"|"pairings"|"genres", value, author} – from the author profile
  /** The tag filter only applies while the same author is filtered. */
  const activeTag = () => (tagFilter && tagFilter.author === $("f-author").value ? tagFilter : null);

  /** Shared context for the panels (always the current state through getters). */
  const ctx = {
    get stories() { return stories; }, get authors() { return authors; },
    get seriesList() { return seriesList; }, get qstate() { return qstate; }, get tagFilter() { return activeTag(); },
    toast, setAuthorFilter, setSeriesFilter, setTagFilter, enqueue,
  };
  const seriesPanel = SeriesPanel(ctx);
  const authorPanel = AuthorPanel(ctx);
  const queuePopover = QueuePopover(ctx);

  // ---------------------------------------------------------------- filter controls
  const controls = ["q", "f-site", "f-fandom", "f-pair", "f-author", "f-series", "f-status", "f-shelf", "f-rating", "f-read", "f-fav", "f-new", "sort"];
  // the logo on the other pages links to /?reset=1: start without filters (the sort order stays)
  if (new URLSearchParams(location.search).has("reset")) {
    save("fs-lib-filters", { sort: store("fs-lib-filters", {}).sort });
    const url = new URL(location.href);
    url.searchParams.delete("reset");
    history.replaceState(null, "", url);
  }
  const savedFilters = store("fs-lib-filters", {});
  let pendingAuthor = new URLSearchParams(location.search).get("author");   // the link /?author=… takes precedence
  let pendingPair = new URLSearchParams(location.search).get("pair");       // the link /?pair=… (statistics) too

  let searchTimer = null;
  for (const id of controls) {
    const el = $(id);
    if (savedFilters[id] !== undefined) el.type === "checkbox" ? (el.checked = savedFilters[id]) : (el.value = savedFilters[id]);
    if (id === "q") el.addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = $("f-fulltext").checked ? setTimeout(fulltext, 450) : setTimeout(render, SEARCH_DELAY_MS);
    });
    else if (id === "f-shelf") el.addEventListener("change", () => (el.value === "__manage" ? openShelves() : render()));
    else if (id === "f-author") el.addEventListener("change", () => setAuthorFilter(el.value));
    else if (id === "f-pair") el.addEventListener("change", () => setPairFilter(el.value, { scroll: false }));
    else el.addEventListener("change", render);
  }

  /** Logo: remove every filter and the search (the sort order stays) and go to the top.
   *  keepSearch: only the filters ("Reset all" in the filter panel). */
  function resetFilters({ keepSearch = false } = {}) {
    for (const id of controls) {
      if (id === "sort" || (keepSearch && id === "q")) continue;
      const el = $(id);
      if (el.type === "checkbox") el.checked = false;
      else el.value = el.tagName === "SELECT" ? (el.options[0] ? el.options[0].value : "") : "";
    }
    tagFilter = null;
    if (!keepSearch) {
      $("f-fulltext").checked = false;
      clearTimeout(searchTimer);
      $("q").dispatchEvent(new Event("input"));          // the web search offer below the field closes too
      clearTimeout(searchTimer);
    }
    const url = new URL(location.href);
    url.searchParams.delete("author");
    url.searchParams.delete("pair");
    history.replaceState(null, "", url);
    render();
    if (!keepSearch) window.scrollTo({ top: 0, behavior: "smooth" });
  }
  $("f-reset").addEventListener("click", () => resetFilters({ keepSearch: true }));

  // ---------------------------------------------------------------- filter panel + chips of the active filters
  const FILTERS = ["f-site", "f-fandom", "f-pair", "f-author", "f-series", "f-status", "f-shelf", "f-rating", "f-read", "f-fav", "f-new"];
  const panel = $("f-panel"), toggle = $("f-toggle");
  function showPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.classList.toggle("on", open);
    save("fs-lib-fpanel", open);
  }
  toggle.addEventListener("click", () => showPanel(panel.hidden));
  showPanel(store("fs-lib-fpanel", false));

  /** Active filters as chips next to the button ("Fandom: Naruto ✕"); the button shows how many. */
  function renderChips() {
    const chips = [];
    for (const id of FILTERS) {
      const el = $(id);
      if (el.type === "checkbox" ? !el.checked : !el.value || el.value === "__manage") continue;
      const label = el.type === "checkbox" ? el.parentElement.textContent.trim() : el.options[el.selectedIndex].textContent.trim();
      chips.push(h("button", { type: "button", class: "chip f-chip", title: t("f.remove"), onclick: () => {
        if (el.type === "checkbox") el.checked = false; else el.value = "";
        id === "f-author" ? setAuthorFilter("") : id === "f-pair" ? setPairFilter("", { scroll: false }) : render();
      } }, label, h("span", { class: "x", "aria-hidden": "true" }, "✕")));
    }
    const tag = activeTag();
    if (tag) chips.push(h("button", { type: "button", class: "chip f-chip", title: t("f.remove"), onclick: () => setTagFilter(null) },
      tag.value, h("span", { class: "x", "aria-hidden": "true" }, "✕")));
    $("f-chips").replaceChildren(...chips);
    $("f-count").hidden = !chips.length;
    $("f-count").textContent = String(chips.length);
  }
  document.querySelector(".topbar .brand").addEventListener("click", e => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;   // a new tab stays a normal link
    e.preventDefault();
    resetFilters();
  });

  $("f-fulltext").addEventListener("change", () => ($("f-fulltext").checked ? fulltext() : render()));
  $("q").addEventListener("keydown", e => { if (e.key === "Enter" && $("f-fulltext").checked) { clearTimeout(searchTimer); fulltext(); } });

  FS.lookPicker($("theme-toggle"));   // design, theme and effects

  const newCount = s => (s.seen_chapters > 0 ? Math.max(0, s.chapter_count - s.seen_chapters) : 0);
  const onlineCount = s => Math.max(0, (s.remote_chapters || 0) - s.chapter_count);
  const partIn = (s, id) => ((s.series.find(x => x.id === id) || {}).part || 9999);
  /** Sort key "Series & part": series first (name, part), then single works by title. */
  const seriesKey = s => s.series.length
    ? `0 ${s.series[0].name.toLowerCase()} ${String(s.series[0].part || 9999).padStart(5, "0")}`
    : `1 ${s.title.toLowerCase()}`;

  /** Search text of a story (computed once per load). */
  function haystack(s) {
    const tags = Object.values(s.tags || {}).flat().join(" ");
    return `${s.title} ${s.author} ${s.fandoms.join(" ")} ${tags} ${s.sid} ${s.series.map(x => x.name).join(" ")} ${s.my_note || ""}`.toLowerCase();
  }

  const SORTERS = {
    added: (a, b) => b.added_at - a.added_at,
    opened: (a, b) => (b.last_opened || 0) - (a.last_opened || 0),
    fetched: (a, b) => b.fetched_at - a.fetched_at,
    title: (a, b) => a.title.localeCompare(b.title, LANG),
    author: (a, b) => (a.author || "").localeCompare(b.author || "", LANG),
    words: (a, b) => b.words - a.words,
    storyUpdated: (a, b) => (b.updated || b.published || "").localeCompare(a.updated || a.published || ""),
    published: (a, b) => (b.published || "").localeCompare(a.published || ""),
    series: (a, b) => seriesKey(a).localeCompare(seriesKey(b), LANG, { numeric: true }),
    rating: (a, b) => (b.my_rating || 0) - (a.my_rating || 0) || (b.last_opened || 0) - (a.last_opened || 0),
  };

  /** Apply the current filters and sort. Stores the filters for the next visit. */
  function filtered() {
    const f = Object.fromEntries(controls.map(id => [id, $(id).type === "checkbox" ? $(id).checked : $(id).value]));
    save("fs-lib-filters", f);
    const terms = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    const author = f["f-author"] && authors.get(f["f-author"]);
    const authorSet = author ? new Set(author.stories) : null;
    const series = f["f-series"];
    const tag = authorSet && activeTag();
    const list = stories.filter(s =>
      (!f["f-site"] || s.site === f["f-site"]) &&
      (!f["f-fandom"] || s.fandoms.includes(f["f-fandom"])) &&
      (!f["f-pair"] || s._pairs.includes(f["f-pair"])) &&
      (!f["f-status"] || (f["f-status"] === "removed" ? !!s.removed_at : s.status === f["f-status"])) &&
      (!f["f-shelf"] || (f["f-shelf"] === "__none" ? !s.shelves.length : s.shelves.includes(Number(f["f-shelf"])))) &&
      (!f["f-rating"] || (f["f-rating"] === "none" ? !s.my_rating : (s.my_rating || 0) >= Number(f["f-rating"]))) &&
      (!f["f-read"] || s.read_state === f["f-read"]) &&
      (!f["f-fav"] || s.favorite) &&
      (!f["f-new"] || newCount(s) > 0 || onlineCount(s) > 0) &&
      (!series || (series === "__any" ? s.series.length > 0 : s.series.some(x => x.id === series))) &&
      (!authorSet || authorSet.has(s)) &&
      (!tag || Authors.workTags(s)[tag.kind].includes(tag.value)) &&
      terms.every(term => s._hay.includes(term)));
    // a specific series chosen → always sort by part
    if (series && series !== "__any") return list.sort((a, b) => partIn(a, series) - partIn(b, series));
    return list.sort(SORTERS[f.sort] || SORTERS.added);
  }

  // ---------------------------------------------------------------- select lists
  /** Refill a select list and keep the previous (or preferred) choice if it still exists. */
  function fillSelect(id, allLabel, entries, preferred) {
    const sel = $(id);
    const cur = preferred ?? (sel.value || store("fs-lib-filters", {})[id] || "");
    sel.replaceChildren(h("option", { value: "" }, allLabel), ...entries.map(([value, label]) => h("option", { value }, label)));
    sel.value = entries.some(([v]) => v === cur) ? cur : "";
  }

  function fillFilters() {
    const fandomCounts = new Map();
    stories.forEach(s => s.fandoms.forEach(f => fandomCounts.set(f, (fandomCounts.get(f) || 0) + 1)));
    fillSelect("f-fandom", t("f.allFandoms"), [...fandomCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([f, n]) => [f, `${f} (${n})`]));
    const pairCounts = new Map();
    stories.forEach(s => s._pairs.forEach(p => pairCounts.set(p, (pairCounts.get(p) || 0) + 1)));
    fillSelect("f-pair", t("f.allPairs"), [...pairCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], LANG))
      .map(([p, n]) => [p, `${p} (${n})`]), pendingPair ?? undefined);
    pendingPair = null;
    const authorList = [...authors.values()].sort((a, b) => b.stories.length - a.stories.length || a.name.localeCompare(b.name, LANG));
    fillSelect("f-author", t("f.allAuthors"), authorList.map(a => [a.key, `${a.name} (${a.stories.length})`]), pendingAuthor ?? undefined);
    pendingAuthor = null;
    const seriesSel = $("f-series"), curSeries = seriesSel.value || store("fs-lib-filters", {})["f-series"] || "";
    seriesSel.replaceChildren(h("option", { value: "" }, t("f.allSeries")), h("option", { value: "__any" }, t("f.anySeries")),
      ...seriesList.map(x => h("option", { value: x.id }, `${x.name} (${x.saved}/${x.total || "?"})`)));
    seriesSel.value = curSeries === "__any" || seriesList.some(x => x.id === curSeries) ? curSeries : "";
    fillShelfSelect();
  }

  /** Shelf select: all shelves with counts, "no shelf" and "Manage shelves …". */
  function fillShelfSelect() {
    const sel = $("f-shelf"), cur = sel.value && sel.value !== "__manage" ? sel.value : (store("fs-lib-filters", {})["f-shelf"] || "");
    sel.replaceChildren(h("option", { value: "" }, t("f.allShelves")),
      ...shelves.map(x => h("option", { value: String(x.id) }, `${x.name} (${x.count})`)),
      h("option", { value: "__none" }, t("f.noShelf")),
      FS.readonly ? null : h("option", { value: "__manage" }, t("f.manageShelves")));
    sel.value = cur === "__none" || shelves.some(x => String(x.id) === cur) ? cur : "";
  }

  function setSeriesFilter(id) {
    $("f-series").value = id;
    window.scrollTo({ top: 0, behavior: "smooth" });
    render();
  }

  /** Set the author filter; the address (/?author=…) follows so it can be shared/reloaded. */
  function setAuthorFilter(key) {
    $("f-author").value = key;
    const url = new URL(location.href);
    key ? url.searchParams.set("author", key) : url.searchParams.delete("author");
    history.replaceState(null, "", url);
    window.scrollTo({ top: 0, behavior: "smooth" });
    render();
  }

  /** Pairing filter; the address (/?pair=…) follows so it can be shared/reloaded. */
  function setPairFilter(pair, { scroll = true } = {}) {
    $("f-pair").value = pair;
    const url = new URL(location.href);
    pair ? url.searchParams.set("pair", pair) : url.searchParams.delete("pair");
    history.replaceState(null, "", url);
    if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
    render();
  }

  /** Use a tag from the author profile as an additional filter (null = remove). */
  function setTagFilter(f) {
    tagFilter = f ? { ...f, author: $("f-author").value } : null;
    render();
  }

  // ---------------------------------------------------------------- cards
  /** Change metadata (favorite, reading state) and rebuild only this card. */
  async function patch(s, data) {
    try {
      await api("PATCH", `/api/stories/${s.id}`, data);
      Object.assign(s, data);
      cards.delete(s);
      render();
    } catch (e) { toast(t("err.generic", { e: e.message })); }
  }

  async function remove(s) {
    if (!confirm(t("card.confirmDelete", { title: s.title }))) return;
    try {
      await api("DELETE", `/api/stories/${s.id}`);
      stories = stories.filter(x => x !== s);
      authors = Authors.build(stories);
      fillFilters();
      render();
      toast(t("card.deleted"));
    } catch (e) { toast(t("err.generic", { e: e.message })); }
  }

  function badges(s) {
    const nNew = newCount(s), nOnline = onlineCount(s);
    const seriesLabel = x => x.part && x.total ? t("card.part", { part: x.part, total: x.total, name: x.name })
      : x.part ? t("card.partNoTotal", { part: x.part, name: x.name }) : x.name;
    return h("div", { class: "badges" },
      h("span", { class: `badge site-${s.site}` }, SITE[s.site]),
      ...(s.aliases || []).map(al => h("a", { class: `badge alias site-${al.site}`, href: al.url || null, target: "_blank",
        rel: "noopener", title: t("card.alsoOn", { site: SITE[al.site] || al.site }) }, "+ " + (SITE[al.site] || al.site))),
      s.rating && h("span", { class: "badge" }, s.rating),
      h("span", { class: "badge" + (s.status === "complete" ? " done" : "") },
        (s.status === "complete" ? "✓ " : "") + t("status." + (s.status || "in_progress"))),
      h("span", { class: "badge" }, t("card.chapters", { n: s.chapter_count, total: s.chapters_total || "?" })),
      h("span", { class: "badge" }, t("card.words", { n: fmtNum(s.words) })),
      s.language && h("span", { class: "badge" }, s.language),
      ...s.series.map(x => h("button", { class: "badge series", title: t("card.partTitle"), onclick: () => setSeriesFilter(x.id) }, "📚 " + seriesLabel(x))),
      nNew > 0 && h("span", { class: "badge new" }, t("card.new", { n: nNew })),
      nOnline > 0 && h("a", { class: "badge online", href: s.url, target: "_blank", rel: "noopener", title: t("card.onlineTitle") },
        "⟳ " + t("card.online", { n: nOnline })),
      s.removed_at ? h("span", { class: "badge removed", title: t("card.removedTitle", { ago: ago(s.removed_at) }) }, t("card.removed"))
        : (s.check_error && h("span", { class: "badge warn", title: t("card.checkError", { e: s.check_error }) }, "⚠")),
      ...s.shelves.map(id => shelves.find(x => x.id === id)).filter(Boolean).map(x => h("span", { class: "badge shelf" }, "🏷 " + x.name)));
  }

  /** Dates on the site: "Veröffentlicht 13.11.2013 · Letztes Update 21.09.2026 (vor 75 Tagen)";
   *  finished stories: "… · beendet am 20.05.2022 (vor 3 Jahren und 6 Monaten)". */
  function dates(s) {
    if (!s.published && !s.updated) return null;
    const upd = s.updated && s.updated !== s.published ? s.updated : null;
    return h("div", { class: "dates" },
      s.published && h("span", { title: since(s.published) }, t("card.published", { date: fmtDay(s.published) })),
      s.published && " · ",
      s.status === "complete"
        ? (upd ? t("card.finished", { date: fmtDay(upd), ago: since(upd) }) : t("card.finishedSameDay", { ago: since(s.published) }))
        : (upd ? t("card.updated", { date: fmtDay(upd), ago: since(upd) }) : t("card.noUpdate", { ago: since(s.published) })));
  }

  function buildCard(s) {
    const pct = s.chapter_count ? Math.round(((s.progress_chapter + s.progress_pos) / s.chapter_count) * 100) : 0;
    const summary = h("div", { class: "summary", title: t("card.expand") });
    summary.innerHTML = s.summary || `<p><i>${t("card.noSummary")}</i></p>`;   // sanitized on the server
    summary.addEventListener("click", () => summary.classList.toggle("open"));
    const tagList = [...(s.tags.characters || []), ...(s.tags.genres || []), ...(s.tags.freeform || [])];
    const parsedAuthors = Authors.parse(s);

    return h("article", { class: "card" + (s.removed_at ? " is-removed" : "") },
      h("div", { class: "card-head" }, h("h3", {}, h("a", { href: `/read?id=${s.id}` }, s.title)),
        FS.stars(s.my_rating, n => patch(s, { my_rating: n || null }))),
      h("div", { class: "by" }, t("card.by") + " ",
        ...parsedAuthors.flatMap((a, i) => [i ? ", " : "",
          h("button", { class: "author-link", title: t("card.authorTitle", { name: a.name }), onclick: () => setAuthorFilter(a.key) },
            a.pseud ? `${a.pseud} (${a.name})` : a.name)]),
        parsedAuthors.length ? "" : (s.author || ""),
        s.fandoms.length ? ` · ${s.fandoms.join(", ")}` : ""),
      badges(s),
      dates(s),
      summary,
      s._pairs.length ? h("div", { class: "pairs" }, ...s._pairs.map(p =>
        h("button", { class: "pair-link", title: t("card.pairTitle", { pair: p }), onclick: () => setPairFilter(p) }, "♥ " + p))) : null,
      s.my_note ? h("div", { class: "my-note", title: t("note.title") }, "✎ " + s.my_note) : null,
      tagList.length ? h("div", { class: "tags" }, tagList.slice(0, 12).join(" · ") + (tagList.length > 12 ? " …" : "")) : null,
      s.read_state !== "unread" ? h("div", { class: "progress", title: `${pct} %` }, h("div", { style: `width:${pct}%` })) : null,
      h("div", { class: "actions" },
        h("a", { class: "btn primary", href: `/read?id=${s.id}` },
          s.read_state === "unread" ? t("card.read") : t("card.continue", { n: s.progress_chapter + 1 })),
        h("a", { class: "btn", href: `/api/stories/${s.id}/epub`, title: t("card.epubTitle") }, "EPUB"),
        h("a", { class: "btn ghost", href: s.url, target: "_blank", rel: "noopener", title: t("card.originalTitle") }, t("card.original")),
        h("span", { class: "spacer" }),
        h("select", { class: "needs-write", title: t("card.readState"), onchange: e => patch(s, { read_state: e.target.value }) },
          READ_STATES.map(k => h("option", { value: k, selected: s.read_state === k }, t("read." + k)))),
        h("button", { class: "btn ghost icon needs-write", title: t("card.shelves"), onclick: e => shelfMenu(s, e.currentTarget) }, "🏷"),
        h("button", { class: "btn ghost icon needs-write", title: t("note.title"), onclick: () => openNote(s) }, "✎"),
        h("button", { class: "fav needs-write" + (s.favorite ? " on" : ""), title: t("card.fav"), onclick: () => patch(s, { favorite: !s.favorite }) },
          s.favorite ? "♥" : "♡"),
        h("button", { class: "btn ghost danger needs-write", title: t("card.delete"), onclick: () => remove(s) }, "✕")));
  }

  // ---------------------------------------------------------------- shelves
  async function loadShelves() {
    shelves = await api("GET", "/api/shelves");
  }

  /** Small menu on the card: tick shelves on/off, create a new shelf. */
  function shelfMenu(s, anchor) {
    document.querySelectorAll(".shelf-menu").forEach(m => m.remove());
    const menu = h("div", { class: "popover shelf-menu" });
    const close = () => { menu.remove(); document.removeEventListener("click", outside, true); };
    const outside = e => { if (!menu.contains(e.target) && e.target !== anchor) close(); };
    const toggle = async (shelf, member) => {
      try {
        await api("POST", `/api/stories/${s.id}/shelves`, { shelf_id: shelf.id, member });
        s.shelves = member ? [...s.shelves, shelf.id] : s.shelves.filter(x => x !== shelf.id);
        await loadShelves(); fillShelfSelect(); cards.delete(s); render();
      } catch (e) { toast(t("err.generic", { e: e.message })); }
    };
    const input = h("input", { type: "text", maxlength: "80", placeholder: t("sh.newPh") });
    const add = async () => {
      const name = input.value.trim();
      if (!name) return;
      try { const shelf = await api("POST", "/api/shelves", { name }); close(); await toggle(shelf, true); }
      catch (e) { toast(t("err.generic", { e: e.message })); }
    };
    input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    menu.append(h("div", { class: "pop-head" }, h("b", {}, t("card.shelves"))),
      shelves.length ? h("ul", { class: "shelf-checks" }, ...shelves.map(x => h("li", {},
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: s.shelves.includes(x.id), onchange: e => toggle(x, e.target.checked) }), " " + x.name))))
        : h("p", { class: "muted small pad" }, t("sh.none")),
      h("div", { class: "shelf-new" }, input, h("button", { type: "button", class: "btn small", onclick: add }, t("sh.add"))));
    anchor.closest(".actions").append(menu);
    setTimeout(() => document.addEventListener("click", outside, true), 0);
    input.focus();
  }

  /** "Manage shelves" dialog: rename, delete, new. */
  async function openShelves() {
    $("f-shelf").value = "";
    const dlg = $("shelves-dlg"), list = $("shelves-list");
    const draw = () => list.replaceChildren(...(shelves.length ? shelves.map(x => {
      const name = h("input", { type: "text", value: x.name, maxlength: "80" });
      return h("li", {}, name, h("span", { class: "muted small" }, t("sh.count", { n: x.count })),
        h("button", { type: "button", class: "btn small", onclick: () => rename(x, name.value) }, t("sh.rename")),
        h("button", { type: "button", class: "btn small ghost danger", onclick: () => del(x) }, "✕"));
    }) : [h("li", { class: "muted small" }, t("sh.none"))]));
    const refresh = async () => { await loadShelves(); draw(); fillShelfSelect(); stories.forEach(st => cards.delete(st)); render(); };
    const rename = async (x, name) => { try { await api("PATCH", `/api/shelves/${x.id}`, { name }); await refresh(); } catch (e) { toast(t("err.generic", { e: e.message })); } };
    const del = async x => {
      if (!confirm(t("sh.confirmDelete", { name: x.name }))) return;
      try { await api("DELETE", `/api/shelves/${x.id}`); stories.forEach(st => (st.shelves = st.shelves.filter(id => id !== x.id))); await refresh(); }
      catch (e) { toast(t("err.generic", { e: e.message })); }
    };
    $("shelf-new-btn").onclick = async () => {
      const name = $("shelf-new-name").value.trim();
      if (!name) return;
      try { await api("POST", "/api/shelves", { name }); $("shelf-new-name").value = ""; await refresh(); } catch (e) { toast(t("err.generic", { e: e.message })); }
    };
    await loadShelves(); draw();
    dlg.showModal();
  }

  // ---------------------------------------------------------------- note
  let noteStory = null;
  function openNote(s) {
    noteStory = s;
    $("note-story").textContent = s.title;
    $("note-text").value = s.my_note || "";
    $("note-dlg").showModal();
    $("note-text").focus();
  }
  $("note-form").addEventListener("submit", e => {
    if (e.submitter && e.submitter.value === "save" && noteStory) patch(noteStory, { my_note: $("note-text").value.trim() || null });
  });

  // ---------------------------------------------------------------- delete all filtered
  let delList = [];
  const delNeedsTyping = () => delList.length >= 20;
  function delReady() {
    $("del-go").disabled = delNeedsTyping() && $("del-type").value.replace(/\D/g, "") !== String(delList.length);
  }
  $("del-type").addEventListener("input", delReady);
  $("del-filtered").addEventListener("click", () => {
    delList = filtered();
    if (!delList.length) return;
    const what = [...$("f-chips").children].map(c => c.firstChild.textContent.trim());
    if ($("q").value.trim()) what.push(`„${$("q").value.trim()}“`);
    $("del-what").textContent = what.join(" · ");
    $("del-count").textContent = t("del.count", { n: fmtNum(delList.length), words: fmtNum(delList.reduce((a, s) => a + s.words, 0)) });
    const shown = delList.slice(0, 8).map(s => h("li", {}, s.title, h("span", { class: "muted" }, ` – ${s.author || "?"}`)));
    if (delList.length > 8) shown.push(h("li", { class: "muted" }, t("del.more", { n: fmtNum(delList.length - 8) })));
    $("del-preview").replaceChildren(...shown);
    const favs = delList.filter(s => s.favorite || (s.my_rating || 0) >= 4).length;
    $("del-warn").hidden = !favs;
    $("del-warn").textContent = t("del.favWarn", { n: favs });
    const fandom = $("f-fandom").value;
    $("del-taste-row").hidden = !fandom;
    $("del-taste").checked = false;
    $("del-taste-label").textContent = t("del.taste", { f: fandom });
    $("del-type-row").hidden = !delNeedsTyping();
    $("del-type").value = "";
    $("del-type-label").textContent = t("del.type", { n: delList.length });
    $("del-go").textContent = t("del.go", { n: fmtNum(delList.length) });
    delReady();
    $("del-dlg").showModal();
    (delNeedsTyping() ? $("del-type") : $("del-go")).focus();
  });
  $("del-form").addEventListener("submit", async e => {
    if (!e.submitter || e.submitter.value !== "delete" || $("del-go").disabled) return;
    const ids = delList.map(s => s.id), fandom = !$("del-taste-row").hidden && $("del-taste").checked ? $("f-fandom").value : "";
    let deleted = 0;
    try {
      for (let i = 0; i < ids.length; i += 2000) {
        deleted += (await api("POST", "/api/stories/delete", { ids: ids.slice(i, i + 2000) })).deleted;
      }
      if (fandom) {                         // keep the fandom out of Discover too (taste profile)
        const { taste } = await api("GET", "/api/taste");
        if (!taste.fandoms.includes(fandom)) await api("PUT", "/api/taste", { fandoms: [...taste.fandoms, fandom] });
      }
      toast(t(fandom ? "del.doneTaste" : "del.done", { n: fmtNum(deleted), f: fandom }));
    } catch (err) {
      toast(t("err.generic", { e: err.message }) + (deleted ? " · " + t("del.done", { n: fmtNum(deleted) }) : ""));
    }
    delList = [];
    await load();
  });

  // ---------------------------------------------------------------- full-text search
  let ftSeq = 0;
  /** Search in all chapters; shows matches grouped by story instead of the cards. */
  async function fulltext() {
    const q = $("q").value.trim(), seq = ++ftSeq;
    authorPanel.render(""); seriesPanel.render("");
    if (q.length < 2) {
      $("count").textContent = "";
      return $("list").replaceChildren(h("p", { class: "muted ft-hint" }, t("ft.hint")));
    }
    $("list").replaceChildren(h("p", { class: "muted ft-hint" }, h("span", { class: "spin" }), " ", t("ft.searching")));
    let res;
    try { res = await api("GET", `/api/search?q=${encodeURIComponent(q)}&limit=120`); }
    catch (e) { return $("list").replaceChildren(h("p", { class: "err ft-hint" }, t("err.generic", { e: e.message }))); }
    if (seq !== ftSeq) return;     // typed on meanwhile
    const groups = new Map();
    res.results.forEach(r => (groups.get(r.story_id) || groups.set(r.story_id, []).get(r.story_id)).push(r));
    $("count").textContent = t("ft.count", { hits: res.results.length, stories: groups.size }) +
      (res.mode === "like" ? " · " + t(res.building ? "ft.building" : "ft.simple", res.building || {}) : "");
    if (!groups.size) return $("list").replaceChildren(h("p", { class: "muted ft-hint" }, t("ft.none")));
    const qParam = encodeURIComponent(res.terms.join(" "));
    $("list").replaceChildren(h("div", { class: "ft-results" }, ...[...groups.values()].map(hits => h("section", { class: "ft-story" },
      h("h3", {}, h("a", { href: `/read?id=${hits[0].story_id}` }, hits[0].title), h("span", { class: "muted small" }, " · " + (hits[0].author || ""))),
      h("ol", {}, ...hits.map(r => h("li", {},
        h("a", { class: "ft-hit", href: `/read?id=${r.story_id}&ch=${r.chapter + 1}&q=${qParam}` },
          h("span", { class: "ft-ch" }, r.chapter_title || t("ft.chapter", { n: r.chapter + 1 })),
          h("span", { class: "ft-snip" }, r.snippet.before, h("mark", {}, r.snippet.match), r.snippet.after)))))))));
  }

  /** Card from the cache – or build it once. */
  function card(s) {
    let el = cards.get(s);
    if (!el) cards.set(s, el = buildCard(s));
    return el;
  }

  // ---------------------------------------------------------------- display
  function render() {
    renderChips();
    $("del-filtered").hidden = true;
    if ($("f-fulltext").checked) return fulltext();
    const list = filtered();
    // "delete all filtered" – only while a filter or search narrows the list (never the whole library at once)
    const narrowed = $("f-chips").children.length > 0 || $("q").value.trim() !== "";
    $("del-filtered").hidden = FS.readonly || !narrowed || !list.length;
    $("del-filtered").textContent = t("del.button", { n: fmtNum(list.length) });
    authorPanel.render($("f-author").value);
    seriesPanel.render($("f-series").value);
    $("count").textContent = t("lib.count", { n: list.length, total: stories.length, words: fmtNum(list.reduce((a, s) => a + s.words, 0)) });
    if (!stories.length) {
      const empty = $("empty-tpl").content.cloneNode(true);
      applyI18n(empty);
      return $("list").replaceChildren(empty);
    }
    if (!list.length) {                                  // filters/search leave nothing → say so, offer the way back
      return $("list").replaceChildren(h("div", { class: "no-match" }, h("p", {}, t("lib.noMatch"),
        $("q").value.trim() ? h("br") : null, $("q").value.trim() ? t("lib.noMatchWeb") : null),
        h("button", { type: "button", class: "btn", onclick: () => resetFilters() }, t("lib.noMatchReset"))));
    }
    $("list").replaceChildren(...list.map(card));
  }

  // ---------------------------------------------------------------- queue (extension)
  async function enqueue(items) {
    try {
      const res = await Ext.call({ type: "enqueue", source: "bulk", bulk: false, items: items.map(Ext.item) });
      qstate = res.state;
      if (items.length > 1) toast(t("au.queued", { n: res.added }));
      queuePopover.render();
      authorPanel.render(authorPanel.key);
    } catch (e) { toast(t("err.generic", { e: e.message })); }
  }

  let doneSeen = null, statusSig = "", reloadTimer = null;
  /** New queue state (arrives several times per second during downloads). */
  function onQueue(state) {
    qstate = state;
    // finished downloads → reload the library so new stories appear right away
    const done = new Set(qstate.jobs.filter(j => j.status === "done").map(j => j.id));
    if (doneSeen && [...done].some(id => !doneSeen.has(id))) {
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => load().catch(() => {}), 800);
    }
    doneSeen = done;
    queuePopover.render();
    // redraw the author profile only when states/positions change – not on every progress step
    const sig = qstate.jobs.map(j => `${j.id}:${j.status}:${j.position || ""}`).join("|");
    if (sig !== statusSig) { statusSig = sig; if (authorPanel.key) authorPanel.render(authorPanel.key); }
  }
  Ext.on("queue", d => onQueue(d.state));
  Ext.on("scanProgress", d => authorPanel.onScanProgress(d));
  Ext.on("ready", async () => {
    try { onQueue(await Ext.call({ type: "queueState" })); } catch { /* the extension doesn't answer – fine */ }
    authorPanel.render(authorPanel.key);
  });

  // ---------------------------------------------------------------- crawler status
  async function loadCrawlState() {
    try {
      const [st, cfg] = await Promise.all([api("GET", "/api/crawl/status"), api("GET", "/api/settings")]);
      const connected = document.documentElement.dataset.fsExtension ||
        (st.extension_seen && Date.now() / 1000 - st.extension_seen < 15 * 60);
      $("ext-state").className = "dot brand-dot " + (connected ? "ok" : "off");
      const parts = [connected ? t("crawl.extOk") : t("crawl.noExt")];
      if (!cfg.crawl_enabled) parts.push(t("crawl.off"));
      else if (st.report && st.report.finished) {
        parts.push(t("crawl.last", { ago: ago(st.report.finished), checked: st.report.checked || 0, updated: st.report.updated || 0 }));
        if (st.report.paused && st.report.paused.length) parts.push(t("crawl.paused", { sites: st.report.paused.map(x => SITE[x] || x).join(", ") }));
      } else parts.push(t("crawl.never"));
      if (cfg.crawl_enabled && st.due) parts.push(t("crawl.due", { n: st.due }));
      // the dot next to the logo tells it on hover; a line below only when something needs doing
      $("ext-state").title = parts.join(" · ");
      $("crawl-state").textContent = parts.join(" · ");
      $("crawlbar").hidden = !!connected;
    } catch { /* the status line is not critical */ }
  }
  document.addEventListener("fanshelf-extension", loadCrawlState);

  // ---------------------------------------------------------------- settings
  const dlg = $("settings"), form = $("settings-form");
  let openedCfg = {};             // settings when opening (to detect changes)
  $("settings-btn").addEventListener("click", async () => {
    const cfg = await api("GET", "/api/settings");
    openedCfg = cfg;
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.type === "checkbox") el.checked = !!cfg[el.name];
      else el.value = String(cfg[el.name]);
    }
    dlg.showModal();
    showBackups();
    showLan();
  });

  /** Show the last backup in the settings dialog. */
  async function showBackups() {
    try {
      const b = await api("GET", "/api/backups");
      $("backup-info").textContent = b.backups.length
        ? t("set.backupLast", { date: b.backups[0].date, n: b.backups.length, dir: b.dir }) : t("set.backupNone");
      $("backup-info").title = b.dir;
    } catch { $("backup-info").textContent = ""; }
  }
  $("backup-now").addEventListener("click", async () => {
    try { await api("POST", "/api/backup", {}); toast(t("set.backupDone")); showBackups(); }
    catch (e) { toast(t("err.generic", { e: e.message })); }
  });

  /** Home network access: addresses, user, password and the OPDS address for the e-reader. */
  async function showLan() {
    const box = $("lan-info");
    try {
      const info = await api("GET", "/api/lan");
      if (info.error) return box.replaceChildren(h("p", { class: "err" }, t("set.lanError", { e: info.error })));
      if (!info.running) return box.replaceChildren(h("p", {}, t("set.lanOff")));
      const row = (label, value) => h("div", { class: "kv-row" }, h("span", {}, label), h("code", {}, value));
      box.replaceChildren(
        ...info.urls.map(u => row(t("set.lanUrl"), u + "/")), ...info.opds.map(u => row("OPDS", u)),
        row(t("set.lanUser"), info.user), row(t("set.lanPass"), info.password),
        info.fingerprint ? row(t("set.lanFp"), info.fingerprint) : null,
        h("p", {}, info.https ? t("set.lanHintSecure", { port: info.port }) + " " + t("set.lanHttpsHint")
                              : t("set.lanHint", { port: info.port })),
        ...(info.sync_enabled ? [
          h("h4", {}, t("set.syncTitle")),
          ...info.sync.map(u => row(t("set.syncServer"), u)),
          h("p", {}, t("set.syncHint")),
          info.devices && info.devices.length
            ? h("p", {}, t("set.syncDevices", { list: info.devices.map(d => `${d.device} (${FS.ago(d.last)})`).join(", ") }))
            : h("p", {}, t("set.syncNone")),
        ] : []));
    } catch (e) { box.replaceChildren(h("p", { class: "err" }, t("err.generic", { e: e.message }))); }
  }
  form.addEventListener("submit", async e => {
    if (e.submitter && e.submitter.value !== "save") return;
    e.preventDefault();
    const data = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      // numbers as numbers, selects with text values (language, images) as text
      data[el.name] = el.type === "checkbox" ? el.checked : (/^\d+$/.test(el.value) ? parseInt(el.value, 10) : el.value);
    }
    try {
      await api("PATCH", "/api/settings", data);
      if (data.language !== LANG) return location.reload();      // texts come from the server with the page
      toast(t("set.saved")); loadCrawlState();
      // home network just switched on or changed → stay open so address and password are visible
      if (data.lan_enabled && (!openedCfg.lan_enabled || data.lan_https !== openedCfg.lan_https || data.lan_port !== openedCfg.lan_port
                               || data.lan_sync !== openedCfg.lan_sync)) {
        openedCfg = data; showLan();
      }
      else dlg.close();
    } catch (err) { toast(t("err.generic", { e: err.message })); }
  });

  // ---------------------------------------------------------------- loading
  async function load() {
    [stories, seriesList, shelves] = await Promise.all([api("GET", "/api/stories"), api("GET", "/api/series"), api("GET", "/api/shelves")]);
    cards = new WeakMap();                 // new objects → rebuild the cards
    stories.forEach(s => (s._hay = haystack(s)));
    const pairs = Authors.pairingsOf(stories);       // FF.net short names expanded ("Harry P." → "Harry Potter")
    stories.forEach(s => { s._pairs = pairs.get(s); s._hay += " " + s._pairs.join(" ").toLowerCase(); });
    authors = Authors.build(stories);
    fillFilters();
    render();
    loadCrawlState();
  }

  // reload when the tab becomes visible again (e.g. after a download in another tab)
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load().catch(() => {}); });
  setInterval(() => { if (!document.hidden) load().catch(() => {}); }, 120000);
  load().catch(e => toast(t("err.load", { e: e.message })));
})();
