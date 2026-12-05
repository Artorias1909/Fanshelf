"use strict";
/**
 * Statistics page (/stats).
 *
 * Data: GET /api/stories (all stories), GET /api/series, GET /api/stats (disk usage and exact words
 * read), GET /api/crawl/status. Everything else is computed here.
 *
 * Display: key numbers as tiles, distributions and rankings as horizontal bars in the accent color
 * (one series → one color, the value is always shown as text next to it), the timeline as columns.
 * Tooltips (title) show details. All texts from AO3/FF.net are inserted as text nodes.
 *
 * "Favorites" are weighted, not just counted (Authors.weight): every story counts 1, read +2,
 * reading +1, favorite +3, dropped −0.5, own rating 5★ +3 … 1★ −3. So a pairing you often finish,
 * rate well and favorite beats one that was merely saved often.
 */
(() => {
  const { api, h, fmtNum, SITE, READ_STATES, RATING_LEVELS, ratingLevel, toast } = FS;
  const root = document.getElementById("stats");
  const WPM = 250;                      // reading speed for reading-time estimates (words per minute)
  const HP_WORDS = 1084170;             // all seven Harry Potter books together, for comparison
  const TOP = 10;
  const DAY = 86400;

  FS.lookPicker($id("theme-toggle"));   // design, theme and effects
  function $id(id) { return document.getElementById(id); }

  // ---------------------------------------------------------------- formatting
  const locale = LANG === "en" ? "en-US" : "de-DE";
  /** Bytes → "12.3 MB" */
  function fmtBytes(b) {
    const units = ["B", "KB", "MB", "GB"];
    let i = 0;
    while (b >= 1024 && i < units.length - 1) { b /= 1024; i++; }
    return `${b.toLocaleString(locale, { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
  }
  /** Words → reading time "3 days 4 h" or "5 h 20 min" at WPM words per minute */
  function fmtTime(words) {
    const min = Math.round(words / WPM);
    if (min < 60) return t("st.min", { n: min });
    const hours = Math.floor(min / 60);
    if (hours < 48) return t("st.hm", { h: hours, m: min % 60 });
    return t("st.dh", { d: Math.floor(hours / 24), h: hours % 24 });
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const fmtDec = (n, digits = 1) => n.toLocaleString(locale, { maximumFractionDigits: digits });

  // ---------------------------------------------------------------- building blocks
  /** Key-number tile. */
  const tile = (label, value, sub) => h("div", { class: "stat" },
    h("div", { class: "stat-val" }, value), h("div", { class: "stat-label" }, label), sub ? h("div", { class: "stat-sub" }, sub) : null);

  /** Section with heading (and optional explanation). */
  const section = (title, hint, ...kids) => h("section", { class: "st-section" },
    h("h2", {}, title), hint ? h("p", { class: "muted small st-hint" }, hint) : null, ...kids);

  /** Card within a section. */
  const card = (title, ...kids) => h("div", { class: "st-card" }, title ? h("h3", {}, title) : null, ...kids);

  /**
   * Horizontal bars. rows: [{label, value, display?, title?, href?}].
   * The bar length is relative to the largest value; the value is shown as text on the right.
   */
  function bars(rows, { empty = t("st.none") } = {}) {
    if (!rows.length) return h("p", { class: "muted small" }, empty);
    const max = Math.max(...rows.map(r => r.value), 1);
    return h("ol", { class: "bars" }, ...rows.map(r => h("li", { title: r.title || `${r.label}: ${r.display ?? fmtNum(r.value)}` },
      r.href ? h("a", { class: "bar-label", href: r.href }, r.label) : h("span", { class: "bar-label" }, r.label),
      h("span", { class: "bar-track" }, h("span", { class: "bar-fill", style: `width:${Math.max(r.value > 0 ? 1.5 : 0, (r.value / max) * 100)}%` })),
      h("span", { class: "bar-val" }, r.display ?? fmtNum(r.value)))));
  }

  /** Vertical columns for a timeline. cols: [{label, value, title}] */
  function columns(cols) {
    const max = Math.max(...cols.map(c => c.value), 1);
    return h("div", { class: "cols", role: "list" }, ...cols.map(c => h("div", { class: "col", role: "listitem", title: c.title },
      h("span", { class: "col-val" }, c.value ? fmtNum(c.value) : ""),
      h("span", { class: "col-bar" }, h("span", { class: "col-fill", style: `height:${(c.value / max) * 100}%` })),
      h("span", { class: "col-label" }, c.label))));
  }

  /** Story list (title links to the reader) with extra info. */
  const storyList = (list, extra) => list.length
    ? h("ol", { class: "st-list" }, ...list.map(s => h("li", {},
        h("a", { href: `/read?id=${s.id}` }, s.title), h("span", { class: "muted small" }, " · " + extra(s)))))
    : h("p", { class: "muted small" }, t("st.none"));

  // ---------------------------------------------------------------- computation
  /**
   * FF.net abbreviates names ("Harry P."), AO3 doesn't ("Harry Potter"). So the same character or
   * pairing isn't counted twice, short names are mapped to the full AO3 name – but only if exactly
   * one full name fits (first name + initial of the last name).
   * → function that normalizes character lists and pairings.
   */
  function nameExpander(stories, tags) {
    const short = full => { const w = full.split(/\s+/); return w.length > 1 ? `${w[0]} ${w[w.length - 1][0]}.` : null; };
    const candidates = new Map();
    for (const s of stories) {
      if (s.site !== "ao3") continue;
      const t = tags.get(s);
      for (const name of [...t.characters, ...t.pairings.flatMap(p => p.split(/\/| & /))]) {
        const k = short(name.trim());
        if (k) (candidates.get(k) || candidates.set(k, new Set()).get(k)).add(name.trim());
      }
    }
    const full = n => { const c = candidates.get(n.trim()); return c && c.size === 1 ? [...c][0] : n.trim(); };
    return {
      character: full,
      pairing: p => Authors.pairing(p.includes(" & ") ? p.split(" & ").map(full).join(" & ") : p.split("/").map(full).join("/")),
    };
  }

  /** Weight of a story for "favorites" (Authors.weight, takes the own rating into account too). */
  const weight = Authors.weight;

  /**
   * Count values across all stories. pick(s) → list of values.
   * → [{value, count, words, score}] by score or count, descending.
   */
  function tally(stories, pick, by = "count") {
    const m = new Map();
    for (const s of stories) {
      for (const v of new Set(pick(s))) {
        const e = m.get(v) || { value: v, count: 0, words: 0, score: 0 };
        e.count++; e.words += s.words || 0; e.score += weight(s);
        m.set(v, e);
      }
    }
    return [...m.values()].sort((a, b) => b[by] - a[by] || b.count - a.count || a.value.localeCompare(b.value));
  }

  /** Length classes in words. */
  const LENGTHS = [[0, 10000], [10000, 50000], [50000, 100000], [100000, 250000], [250000, Infinity]];
  const lengthLabel = ([a, b]) => b === Infinity ? t("st.lenOver", { n: fmtNum(a / 1000) }) : t("st.lenRange", { a: fmtNum(a / 1000), b: fmtNum(b / 1000) });

  /** Last 12 months (incl. the current one) as [{key: "2026-11", label}] */
  function lastMonths(n = 12) {
    const now = new Date(), out = [];
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      out.push({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`,
                 label: d.toLocaleDateString(locale, { month: "short" }), long: d.toLocaleDateString(locale, { month: "long", year: "numeric" }) });
    }
    return out;
  }
  const monthKey = ts => { const d = new Date(ts * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

  // ---------------------------------------------------------------- display
  function render(stories, series, srv, crawl, extra = { shelves: [], marks: [] }) {
    if (!stories.length) return root.replaceChildren(h("p", { class: "muted st-empty" }, t("st.empty")));
    const words = stories.reduce((a, s) => a + (s.words || 0), 0);
    const authors = Authors.build(stories);
    const named = [...authors.values()].filter(a => !a.anonymous);
    const tags = new Map(stories.map(s => [s, Authors.workTags(s)]));
    const names = nameExpander(stories, tags);
    for (const [s, tg] of tags) {
      if (s.site === "ao3") continue;
      tags.set(s, { ...tg, characters: [...new Set(tg.characters.map(names.character))], pairings: [...new Set(tg.pairings.map(names.pairing))] });
    }
    const by = key => s => tags.get(s)[key];
    const favs = stories.filter(s => s.favorite);
    const crossposts = stories.reduce((a, s) => a + (s.aliases || []).length, 0);
    const rated = stories.filter(s => s.my_rating);
    const removed = stories.filter(s => s.removed_at);
    const now = Date.now() / 1000;

    // ---- key numbers
    const head = section(t("st.overview"), null, h("div", { class: "stats st-tiles" },
      tile(t("st.stories"), fmtNum(stories.length), t("st.storiesSub", { ao3: stories.filter(s => s.site === "ao3").length, ffn: stories.filter(s => s.site === "ffnet").length })),
      tile(t("st.chapters"), fmtNum(srv.chapters), t("st.perStory", { n: fmtDec(srv.chapters / stories.length) })),
      tile(t("st.words"), fmtNum(words), t("st.hp", { n: fmtDec(words / HP_WORDS) })),
      tile(t("st.readTime"), fmtTime(words), t("st.wpm", { n: WPM })),
      tile(t("st.wordsRead"), fmtNum(srv.words_read), t("st.ofAll", { p: pct(srv.words_read, words) })),
      tile(t("st.timeRead"), fmtTime(srv.words_read), t("st.left", { time: fmtTime(Math.max(0, words - srv.words_read)) })),
      tile(t("st.disk"), fmtBytes(srv.db_bytes), t("st.diskSub", { text: fmtBytes(srv.text_bytes) })),
      tile(t("st.avg"), fmtNum(Math.round(words / stories.length)), t("st.median", { n: fmtNum(median(stories.map(s => s.words || 0))) })),
      tile(t("st.authors"), fmtNum(named.length)),
      tile(t("st.fandoms"), fmtNum(tally(stories, by("fandoms")).length)),
      tile(t("st.series"), fmtNum(series.length), t("st.seriesSub", { n: stories.filter(s => s.series.length).length })),
      tile(t("st.favorites"), fmtNum(favs.length), crossposts ? t("st.crossposts", { n: crossposts }) : null),
      tile(t("st.rated"), rated.length ? fmtDec(rated.reduce((a, s) => a + s.my_rating, 0) / rated.length) + " ★" : "–",
        t("st.ratedSub", { n: rated.length })),
      tile(t("st.shelvesMarks"), `${fmtNum(extra.shelves.length)} · ${fmtNum(extra.marks.length)}`, t("st.shelvesMarksSub")),
      tile(t("st.removed"), fmtNum(removed.length), t("st.removedSub"))));

    // ---- favorites
    const favOf = (list, kind) => {
      const top = list[0];
      if (!top) return null;
      return h("div", { class: "fav-card" },
        h("div", { class: "stat-label" }, t("st.fav." + kind)),
        h("div", { class: "fav-name" }, top.href ? h("a", { href: top.href }, top.value) : top.value),
        h("div", { class: "muted small" }, t("st.favSub", { n: top.count, words: fmtNum(top.words) })),
        list.length > 1 ? h("div", { class: "muted small fav-next" }, t("st.then", { list: list.slice(1, 3).map(x => x.value).join(", ") })) : null);
    };
    const pairScore = tally(stories, by("pairings"), "score");
    const fandomScore = tally(stories, by("fandoms"), "score");
    const genreScore = tally(stories, by("genres"), "score");
    const charScore = tally(stories, by("characters"), "score");
    const authorScore = named.map(a => ({ value: a.name, href: `/?author=${encodeURIComponent(a.key)}`, count: a.stories.length,
      words: a.stories.reduce((x, s) => x + (s.words || 0), 0), score: a.stories.reduce((x, s) => x + weight(s), 0) }))
      .sort((a, b) => b.score - a.score || b.count - a.count);
    const favorites = section(t("st.favs"), t("st.favsHint"), h("div", { class: "fav-grid" },
      favOf(pairScore, "pairing"), favOf(authorScore, "author"), favOf(fandomScore, "fandom"),
      favOf(genreScore, "genre"), favOf(charScore, "character")));

    // ---- reading
    const stateRows = READ_STATES.map(k => {
      const list = stories.filter(s => s.read_state === k);
      const w = list.reduce((a, s) => a + (s.words || 0), 0);
      return { label: t("read." + k), value: list.length, display: `${fmtNum(list.length)} · ${pct(list.length, stories.length)} %`,
               title: `${t("read." + k)}: ${fmtNum(list.length)} · ${fmtNum(w)} ${t("st.wordsUnit")}` };
    });
    const unread = stories.filter(s => s.read_state === "unread");
    const unreadWords = unread.reduce((a, s) => a + (s.words || 0), 0);
    const stale = stories.filter(s => s.read_state === "reading" && s.last_opened && now - s.last_opened > 30 * DAY)
      .sort((a, b) => a.last_opened - b.last_opened).slice(0, 5);
    const recent = stories.filter(s => s.last_opened).sort((a, b) => b.last_opened - a.last_opened).slice(0, 5);
    const newWaiting = stories.filter(s => s.seen_chapters > 0 && s.chapter_count > s.seen_chapters);
    const reading = section(t("st.reading"), null, h("div", { class: "st-grid" },
      card(t("st.readState"), bars(stateRows),
        h("p", { class: "muted small" }, t("st.pile", { n: fmtNum(unread.length), words: fmtNum(unreadWords), time: fmtTime(unreadWords) }))),
      card(t("st.recent"), storyList(recent, s => FS.ago(s.last_opened))),
      card(t("st.stale"), storyList(stale, s => t("st.staleSub", { ago: FS.ago(s.last_opened), n: s.progress_chapter + 1, total: s.chapter_count }))),
      card(t("st.newWaiting"), newWaiting.length
        ? storyList(newWaiting.slice(0, 5), s => t("card.new", { n: s.chapter_count - s.seen_chapters }))
        : h("p", { class: "muted small" }, t("st.newNone")))));

    // ---- composition
    const lengthRows = LENGTHS.map(r => ({ label: lengthLabel(r), value: stories.filter(s => (s.words || 0) >= r[0] && (s.words || 0) < r[1]).length }));
    // show "not specified" only if there are such stories
    const ratingRows = RATING_LEVELS.map(l => ({ level: l, label: t("st.rating." + l), value: stories.filter(s => ratingLevel(s.rating) === l).length }))
      .filter(r => r.value || r.level !== "n");
    const mix = section(t("st.mix"), null, h("div", { class: "st-grid" },
      card(t("st.bySite"), bars(["ao3", "ffnet"].map(k => ({ label: SITE[k], value: stories.filter(s => s.site === k).length })))),
      card(t("st.byStatus"), bars(["complete", "in_progress"].map(k => ({ label: t("status." + k), value: stories.filter(s => (s.status || "in_progress") === k).length })))),
      card(t("st.byRating"), bars(ratingRows), h("p", { class: "muted small" }, t("st.ratingHint"))),
      card(t("st.byLength"), bars(lengthRows))));

    // ---- top lists
    const topRows = list => list.slice(0, TOP).map(e => ({ label: e.value, value: e.count, href: e.href,
      title: `${e.value}: ${fmtNum(e.count)} · ${fmtNum(e.words)} ${t("st.wordsUnit")}` }));
    const authorCount = [...authorScore].sort((a, b) => b.count - a.count || b.words - a.words);
    const tops = section(t("st.tops"), t("st.topsHint"), h("div", { class: "st-grid" },
      card(t("au.tag.pairings"), bars(topRows(tally(stories, by("pairings"))))),
      card(t("st.authors"), bars(topRows(authorCount))),
      card(t("au.tag.fandoms"), bars(topRows(tally(stories, by("fandoms"))))),
      card(t("au.tag.genres"), bars(topRows(tally(stories, by("genres"))))),
      card(t("prev.characters"), bars(topRows(tally(stories, by("characters")))))));

    // ---- timeline
    const months = lastMonths();
    const added = new Map(months.map(m => [m.key, { n: 0, w: 0 }]));
    stories.forEach(s => { const e = added.get(monthKey(s.added_at)); if (e) { e.n++; e.w += s.words || 0; } });
    const years = new Map();
    stories.forEach(s => { const y = (s.published || "").slice(0, 4); if (/^\d{4}$/.test(y)) years.set(y, (years.get(y) || 0) + 1); });
    const yearKeys = [...years.keys()].sort();
    // ongoing stories by the age of their last update on the site
    const ongoing = stories.filter(s => s.status !== "complete" && !s.removed_at && (s.updated || s.published));
    const quietDays = s => FS.daysSince(s.updated || s.published);
    const BUCKETS = [["st.b1m", 30], ["st.b6m", 182], ["st.b1y", 365], ["st.b2y", 730], ["st.b5y", 1826], ["st.b5p", Infinity]];
    const bucketCount = BUCKETS.map(() => 0);
    ongoing.forEach(s => { bucketCount[BUCKETS.findIndex(([, max]) => quietDays(s) < max)]++; });
    const quietest = [...ongoing].sort((a, b) => quietDays(b) - quietDays(a)).slice(0, 5);
    const timeline = section(t("st.time"), null, h("div", { class: "st-grid wide" },
      card(t("st.addedPerMonth"), columns(months.map(m => ({ label: m.label, value: added.get(m.key).n,
        title: `${m.long}: ${fmtNum(added.get(m.key).n)} · ${fmtNum(added.get(m.key).w)} ${t("st.wordsUnit")}` })))),
      yearKeys.length ? card(t("st.publishedPerYear"), columns(yearKeys.map(y => ({ label: yearKeys.length > 12 ? "’" + y.slice(2) : y, value: years.get(y), title: `${y}: ${fmtNum(years.get(y))}` })))) : null),
      h("div", { class: "st-grid" },
        card(t("st.lastUpdate"), bars(BUCKETS.map(([key], i) => ({ label: t(key), value: bucketCount[i] })))),
        card(t("st.longestQuiet"), storyList(quietest, s => `${FS.fmtDay(s.updated || s.published)} · ${FS.since(s.updated || s.published)}`))));

    // ---- records
    const longest = [...stories].sort((a, b) => b.words - a.words).slice(0, 5);
    const pile = [...unread].sort((a, b) => b.words - a.words).slice(0, 5);
    const best = [...rated].sort((a, b) => b.my_rating - a.my_rating || (b.last_opened || 0) - (a.last_opened || 0)).slice(0, 5);
    const oldest = [...stories].filter(s => s.published).sort((a, b) => a.published.localeCompare(b.published)).slice(0, 5);
    const records = section(t("st.records"), null, h("div", { class: "st-grid" },
      card(t("st.longest"), storyList(longest, s => `${fmtNum(s.words)} ${t("st.wordsUnit")} · ${s.chapter_count} ${t("st.chUnit")}`)),
      card(t("st.pileTop"), storyList(pile, s => `${fmtNum(s.words)} ${t("st.wordsUnit")} · ${fmtTime(s.words)}`)),
      card(t("st.oldest"), storyList(oldest, s => `${FS.fmtDay(s.published)} · ${FS.since(s.published)}`)),
      card(t("st.best"), storyList(best, s => "★".repeat(s.my_rating))),
      card(t("st.removedList"), storyList([...removed].sort((a, b) => b.removed_at - a.removed_at).slice(0, 5), s => FS.ago(s.removed_at)))));

    // ---- storage & crawler
    const report = crawl && crawl.report;
    const waitingOnline = stories.filter(s => (s.remote_chapters || 0) > s.chapter_count).length;
    const storage = section(t("st.storage"), null, h("div", { class: "st-grid" },
      card(t("st.disk"), h("dl", { class: "kv" },
        h("dt", {}, t("st.dbFile")), h("dd", {}, fmtBytes(srv.db_bytes)),
        h("dt", {}, t("st.textOnly")), h("dd", {}, `${fmtBytes(srv.text_bytes)} (${pct(srv.text_bytes, srv.db_bytes)} %)`),
        h("dt", {}, t("st.perStoryBytes")), h("dd", {}, fmtBytes(srv.db_bytes / stories.length)),
        h("dt", {}, t("st.backups")), h("dd", {}, srv.backups ? `${srv.backups} · ${fmtBytes(srv.backup_bytes)}` : "–"),
        h("dt", {}, t("st.folder")), h("dd", { class: "mono" }, srv.data_dir))),
      card(t("st.biggest"), storyList(srv.largest, s => `${fmtBytes(s.bytes)} · ${s.chapters} ${t("st.chUnit")}`)),
      card(t("st.crawler"), h("dl", { class: "kv" },
        h("dt", {}, t("st.lastRun")), h("dd", {}, report && report.finished ? FS.ago(report.finished) : "–"),
        h("dt", {}, t("st.checked")), h("dd", {}, report ? `${fmtNum(report.checked || 0)} · ${t("st.updated", { n: report.updated || 0 })}` : "–"),
        h("dt", {}, t("st.due")), h("dd", {}, fmtNum((crawl && crawl.due) || 0)),
        h("dt", {}, t("st.onlineNewer")), h("dd", {}, fmtNum(waitingOnline))))));

    root.replaceChildren(head, favorites, reading, mix, tops, timeline, records, storage);
  }

  function median(xs) {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? Math.round(s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
  }

  async function load() {
    try {
      const [stories, series, srv, crawl, shelves, marks] = await Promise.all([api("GET", "/api/stories"), api("GET", "/api/series"),
        api("GET", "/api/stats"), api("GET", "/api/crawl/status").catch(() => null),
        api("GET", "/api/shelves").catch(() => []), api("GET", "/api/bookmarks").catch(() => [])]);
      render(stories, series, srv, crawl, { shelves, marks });
    } catch (e) {
      toast(t("err.load", { e: e.message }));
    }
  }

  load();
})();
