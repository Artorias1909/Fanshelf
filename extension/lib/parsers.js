"use strict";
// Parsers + downloaders for AO3 and FanFiction.net.
// Shared by the button (content.js) and the crawler/queue (background.js).
(function (global) {
  const AO3_ORIGIN = "https://archiveofourown.org";
  const FFN_ORIGIN = "https://www.fanfiction.net";

  class FetchError extends Error {
    constructor(kind, message) { super(message); this.kind = kind; } // kind: rate_limit | cloudflare | not_found | http
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const txt = el => (el ? el.textContent.replace(/\s+/g, " ").trim() : "");
  const num = s => parseInt(String(s || "").replace(/[^\d]/g, ""), 10) || 0;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const isoDate = epoch => (epoch ? new Date(epoch * 1000).toISOString().slice(0, 10) : "");

  /** Rewrite relative links/images in the fragment to absolute URLs (otherwise they point nowhere in the reader/EPUB). */
  function absolutize(root, base) {
    root.querySelectorAll("[href]").forEach(a => { try { a.setAttribute("href", new URL(a.getAttribute("href"), base).href); } catch (e) {} });
    root.querySelectorAll("[src]").forEach(i => { try { i.setAttribute("src", new URL(i.getAttribute("src"), base).href); } catch (e) {} });
    return root;
  }

  /** Wrap author notes in a labeled block of their own (shown set apart in the reader). */
  function notesBlock(label, html) {
    return html && html.trim() ? `<div class="fs-notes"><p class="fs-notes-title">${esc(label)}</p>${html}</div>` : "";
  }

  /** Recognizes the Cloudflare challenge (403/429/503 + challenge page) – then only an open tab helps. */
  const SITE_NAMES = { ao3: "AO3", ffnet: "FanFiction.net" };

  function isCloudflare(status, body) {
    return (status === 403 || status === 503 || status === 429) &&
      /challenge-platform|cf-chl|<title>(Just a moment|Nur einen Moment)/i.test(body || "");
  }

  /**
   * Load a page as a Document.
   * opts.retries: how often to wait and retry on 429/503 (crawler: 0 → error right away)
   * opts.fetchImpl: e.g. content.fetch in the content script (request as the page)
   */
  async function fetchDoc(url, opts = {}) {
    const { retries = 4, fetchImpl = fetch } = opts;
    for (let attempt = 0; ; attempt++) {
      const r = await fetchImpl(url, { credentials: "include" });
      const body = await r.text();
      if (r.ok) return new DOMParser().parseFromString(body, "text/html");
      if (isCloudflare(r.status, body)) throw new FetchError("cloudflare", `Cloudflare (${r.status})`);
      if (r.status === 404) throw new FetchError("not_found", "404");
      if ((r.status === 429 || r.status === 503 || r.status === 525) && attempt < retries) {
        const wait = (parseInt(r.headers.get("Retry-After"), 10) || 0) * 1000 || 5000 * (attempt + 1);
        await sleep(Math.min(wait, 60000));
        continue;
      }
      if (r.status === 429 || r.status === 503) throw new FetchError("rate_limit", `HTTP ${r.status}`);
      throw new FetchError("http", `HTTP ${r.status}`);
    }
  }

  /** What kind of page is this? → {site, sid} (story), {kind:"author"|"series", …} or null. */
  function detect(loc) {
    let m = /(^|\.)archiveofourown\.org$/.test(loc.hostname) && loc.pathname.match(/\/works\/(\d+)/);
    if (m) return { site: "ao3", sid: m[1] };
    m = /(^|\.)fanfiction\.net$/.test(loc.hostname) && loc.pathname.match(/^\/s\/(\d+)/);
    if (m) return { site: "ffnet", sid: m[1] };
    return null;
  }

  // ============================== AO3 ==============================
  function ao3ChapterCountOnPage(doc) {
    const c = txt(doc.querySelector("dl.stats dd.chapters"));
    return num(c.split("/")[0]) || 1;
  }

  /** Public numbers of an AO3 work page (reception) → {kudos, hits, comments, bookmarks}; missing ones are 0. */
  function ao3Stats(doc) {
    const v = cls => num(txt(doc.querySelector(`dl.stats dd.${cls}`)));
    return { kudos: v("kudos"), hits: v("hits"), comments: v("comments"), bookmarks: v("bookmarks") };
  }

  /** AO3 shows some works to logged-in users only – instead of the text a login form appears. */
  function ao3NeedsLogin(doc) {
    return !doc.querySelector("#workskin") && !!doc.querySelector("#signin, form#new_user_session_small, .restricted, #loginform");
  }

  /** AO3 work (view_full_work) → story object for POST /api/stories. L = labels for notes (default: German). */
  function parseAo3(doc, sid, origin = AO3_ORIGIN, L = {}) {
    const lbl = k => L[k] || ({ summary: "Kapitelzusammenfassung", notes: "Anmerkungen", endNotes: "Anmerkungen am Kapitelende",
      workNotes: "Anmerkungen zum Werk", workEndNotes: "Anmerkungen zum Werk (Ende)", chapter: "Kapitel" }[k]);
    const skin = doc.querySelector("#workskin");
    if (!skin) {
      if (ao3NeedsLogin(doc)) throw new FetchError("login", "login_required");
      throw new FetchError("unreadable", "unreadable");
    }
    const tags = cls => [...doc.querySelectorAll(`dl.work.meta dd.${cls}.tags a.tag`)].map(txt);
    const workPreface = skin.querySelector(":scope > .preface");
    const authorLinks = [...(workPreface || skin).querySelectorAll(".byline a[rel='author']")];
    const author = authorLinks.length ? authorLinks.map(txt).join(", ") : txt((workPreface || skin).querySelector(".byline")) || "Anonymous";
    const summaryEl = workPreface && workPreface.querySelector(".summary blockquote.userstuff");
    const workNotesEl = workPreface && workPreface.querySelector(".notes blockquote.userstuff");
    const endNotesEl = skin.querySelector("#work_endnotes blockquote.userstuff");
    const chaptersStat = txt(doc.querySelector("dl.stats dd.chapters")) || "1/1";
    const [posted, totalRaw] = chaptersStat.split("/");
    const total = /^\d+$/.test((totalRaw || "").trim()) ? num(totalRaw) : null;
    const statusLabel = txt(doc.querySelector("dl.stats dt.status"));
    const series = [...doc.querySelectorAll("dl.work.meta dd.series .position")].map(txt);

    const html = el => (el ? absolutize(el.cloneNode(true), origin).innerHTML : "");
    const chapters = [];
    const chapEls = skin.querySelectorAll("#chapters > div.chapter");
    if (chapEls.length) {
      chapEls.forEach((c, i) => {
        const pre = c.querySelector(":scope > .preface");
        const body = c.querySelector(":scope > div.userstuff[role='article'], :scope > div.userstuff");
        if (!body) return;
        const clone = absolutize(body.cloneNode(true), origin);
        clone.querySelectorAll(".landmark").forEach(x => x.remove());
        const title = txt(pre && pre.querySelector("h3.title")) || `${lbl("chapter")} ${i + 1}`;
        const chSummary = pre && pre.querySelector(".summary blockquote.userstuff");
        const chNotes = pre && pre.querySelector(".notes:not(.end) blockquote.userstuff");
        const chEnd = c.querySelector(".end.notes blockquote.userstuff");
        chapters.push({ title, html: notesBlock(lbl("summary"), html(chSummary)) + notesBlock(lbl("notes"), html(chNotes)) +
          clone.innerHTML + notesBlock(lbl("endNotes"), html(chEnd)) });
      });
    } else {
      const body = skin.querySelector("#chapters > div.userstuff, #chapters .userstuff");
      if (!body) throw new FetchError("unreadable", "no_text");
      const clone = absolutize(body.cloneNode(true), origin);
      clone.querySelectorAll(".landmark").forEach(x => x.remove());
      chapters.push({ title: txt(workPreface && workPreface.querySelector("h2.title")) || `${lbl("chapter")} 1`, html: clone.innerHTML });
    }
    if (!chapters.length) throw new FetchError("unreadable", "no_chapters");
    chapters[0].html = notesBlock(lbl("workNotes"), html(workNotesEl)) + chapters[0].html;
    chapters[chapters.length - 1].html += notesBlock(lbl("workEndNotes"), html(endNotesEl));

    return {
      site: "ao3", sid, url: `${origin}/works/${sid}`,
      title: txt(workPreface && workPreface.querySelector("h2.title")),
      author, author_url: authorLinks[0] ? new URL(authorLinks[0].getAttribute("href"), origin).href : "",
      summary: html(summaryEl),
      fandoms: tags("fandom"),
      rating: tags("rating")[0] || "",
      language: txt(doc.querySelector("dl.work.meta dd.language")),
      status: total !== null && num(posted) >= total ? "complete" : "in_progress",
      words: num(txt(doc.querySelector("dl.stats dd.words"))),
      chapters_total: total,
      published: txt(doc.querySelector("dl.stats dd.published")),
      updated: statusLabel ? txt(doc.querySelector("dl.stats dd.status")) : txt(doc.querySelector("dl.stats dd.published")),
      tags: { warnings: tags("warning"), categories: tags("category"), relationships: tags("relationship"),
              characters: tags("character"), freeform: tags("freeform"), series },
      series: parseAo3Series(doc),
      stats: ao3Stats(doc),
      chapters,
    };
  }

  /** Load an AO3 work completely (one page with all chapters). opts: fetchImpl, retries, progress. */
  async function downloadAo3(sid, opts = {}) {
    const { origin = AO3_ORIGIN, progress = () => {}, labels } = opts;
    progress({ step: "work" });
    const doc = await fetchDoc(`${origin}/works/${sid}?view_full_work=true&view_adult=true`, opts);
    return parseAo3(doc, sid, origin, labels);
  }

  // ============================== FanFiction.net ==============================
  const FFN_GENRES = ["Adventure", "Angst", "Crime", "Drama", "Family", "Fantasy", "Friendship", "General",
    "Horror", "Humor", "Hurt/Comfort", "Mystery", "Parody", "Poetry", "Romance", "Sci-Fi", "Spiritual",
    "Supernatural", "Suspense", "Tragedy", "Western"];
  const FFN_KEYS = /^(Rated|Chapters|Words|Reviews|Favs|Follows|Updated|Published|Status|id):/;

  /** Chapter names from FF.net's chapter select (missing for oneshots). */
  function ffnChapterTitles(doc) {
    const sel = doc.querySelector("#chap_select");
    if (!sel) return null;
    return [...sel.options].map(o => o.textContent.replace(/^\s*\d+\.\s*/, "").trim());
  }
  /** Number of chapters according to the select (1 for oneshots). */
  function ffnChapterCountOnPage(doc) {
    const t = ffnChapterTitles(doc);
    return t ? t.length : 1;
  }
  /** FF.net answers deleted stories with HTTP 200 and an error text – we recognize it here. */
  function ffnNotFound(doc) {
    return !doc.querySelector("#profile_top") && /Story Not Found|Story is unavailable/i.test(txt(doc.body));
  }

  /** Metadata from chapter 1 on FF.net (title, author, fandom, status, words …). _count = chapters online. */
  function parseFfnMeta(doc, sid, origin = FFN_ORIGIN) {
    const top = doc.querySelector("#profile_top");
    if (!top) {
      if (ffnNotFound(doc)) throw new FetchError("not_found", "not_found");
      throw new FetchError("cloudflare", "no_profile");
    }
    const metaEl = top.querySelector("span.xgray");
    const meta = txt(metaEl);
    const parts = meta.split(" - ").map(s => s.trim()).filter(Boolean);
    const rating = (meta.match(/Rated:\s*(?:Fiction\s+)?([KTM]\+?)/) || [])[1] || "";
    const language = parts[1] && !FFN_KEYS.test(parts[1]) ? parts[1] : "";
    let genres = [];
    const characters = [];
    for (const p of parts.slice(2)) {
      if (FFN_KEYS.test(p)) break;
      const g = p.replace("Hurt/Comfort", "Hurt-Comfort").split("/").map(x => x.replace("Hurt-Comfort", "Hurt/Comfort"));
      if (!genres.length && !characters.length && g.every(x => FFN_GENRES.includes(x))) genres = g;
      else characters.push(p);
    }
    const times = [...(metaEl ? metaEl.querySelectorAll("span[data-xutime]") : [])].map(s => num(s.getAttribute("data-xutime")));
    const hasUpdated = /Updated:/.test(meta);
    const links = [...doc.querySelectorAll("#pre_story_links a")];
    const fandomText = links.length ? txt(links[links.length - 1]) : "";
    const fandoms = /Crossover$/.test(fandomText)
      ? fandomText.replace(/\s*Crossover$/, "").split(/\s+\+\s+/).map(s => s.trim())
      : (fandomText ? [fandomText] : []);
    const authorA = top.querySelector("a.xcontrast_txt[href^='/u/']");
    const titles = ffnChapterTitles(doc);
    const chapCount = num((meta.match(/Chapters:\s*([\d,]+)/) || [])[1]) || 1;
    return {
      site: "ffnet", sid, url: `${origin}/s/${sid}/1/`,
      title: txt(top.querySelector("b.xcontrast_txt")),
      author: txt(authorA), author_url: authorA ? new URL(authorA.getAttribute("href"), origin).href : "",
      summary: `<p>${esc(txt(top.querySelector("div.xcontrast_txt")))}</p>`,
      fandoms, rating: rating ? `Fiction ${rating}` : "", language,
      status: /Status:\s*Complete/.test(meta) ? "complete" : "in_progress",
      words: num((meta.match(/Words:\s*([\d,]+)/) || [])[1]),
      chapters_total: chapCount,
      published: isoDate(hasUpdated ? times[1] : times[0]),
      updated: isoDate(times[0]),
      tags: { genres, characters },
      stats: ffnStats(meta),
      _titles: titles || [txt(top.querySelector("b.xcontrast_txt"))],
      _count: chapCount,
    };
  }

  /** Public numbers from FF.net's meta line (reception) → {reviews, favs, follows}. */
  function ffnStats(meta) {
    const n = key => num((meta.match(new RegExp(`${key}:\\s*([\\d,]+)`)) || [])[1]);
    return { reviews: n("Reviews"), favs: n("Favs"), follows: n("Follows") };
  }

  /** Chapter text (#storytext) of an FF.net page as a cleaned HTML fragment. */
  function ffnChapterHtml(doc, origin = FFN_ORIGIN) {
    const st = doc.querySelector("#storytext");
    if (!st) throw new FetchError("cloudflare", "no_storytext");
    return absolutize(st.cloneNode(true), origin).innerHTML;
  }

  /**
   * Load an FF.net story chapter by chapter.
   * opts.firstDoc: an already loaded Document of a chapter page (saves a request)
   * opts.currentCh: chapter number of firstDoc (1-based)
   * opts.state: `{chapters: []}` – filled while loading. If the download breaks off (e.g. Cloudflare),
   *   calling again with the same `state` continues at the next missing chapter.
   *   The metadata is on every chapter page, so the first missing chapter is loaded for it.
   */
  async function downloadFfn(sid, opts = {}) {
    const { origin = FFN_ORIGIN, progress = () => {}, delayMs = 1300, labels = {}, state = { chapters: [] } } = opts;
    const chapters = state.chapters;
    const start = chapters.length + 1;
    let firstDoc = opts.firstDoc, currentCh = opts.currentCh || 1;
    if (!firstDoc || currentCh < start) { firstDoc = await fetchDoc(`${origin}/s/${sid}/${start}/`, opts); currentCh = start; }
    const meta = parseFfnMeta(firstDoc, sid, origin);
    for (let n = start; n <= meta._count; n++) {
      progress({ step: "chapter", n, total: meta._count });
      let doc;
      if (n === currentCh) doc = firstDoc;
      else { doc = await fetchDoc(`${origin}/s/${sid}/${n}/`, opts); await sleep(delayMs + Math.random() * 500); }
      chapters.push({ title: meta._titles[n - 1] || `${labels.chapter || "Kapitel"} ${n}`, html: ffnChapterHtml(doc, origin) });
    }
    // chapters that no longer exist online (the author shortened the story) are dropped
    meta.chapters = chapters.slice(0, meta._count);
    delete meta._titles; delete meta._count;
    return meta;
  }

  // ============================== AO3 series ==============================
  /** Series of a work from the work page: [{id, name, part}] */
  function parseAo3Series(doc) {
    return [...doc.querySelectorAll("dl.work.meta dd.series span.position")].map(pos => {
      const a = pos.querySelector("a[href*='/series/']");
      const id = a && (a.getAttribute("href").match(/\/series\/(\d+)/) || [])[1];
      const part = num((pos.textContent.match(/Part\s+([\d,]+)/i) || [])[1]);
      return id ? { id, name: txt(a), part: part || null } : null;
    }).filter(Boolean);
  }

  /** Series page: {id, name, complete, total, works: [{sid, title, author, part}]} (one page) */
  function parseSeriesPage(doc, id) {
    const statDd = label => {
      const dt = [...doc.querySelectorAll("dl.series.meta dl.stats dt")].find(d => txt(d).toLowerCase().startsWith(label));
      return dt ? txt(dt.nextElementSibling) : "";
    };
    const list = doc.querySelector("ul.series.work.index");
    const works = (list ? parseAo3Blurbs(list) : []).map(({ sid, title, author, chapters, fandoms }) => ({ sid, title, author, chapters, fandoms }));
    const nextA = doc.querySelector("ol.pagination li.next a[href]");
    return { id: String(id), name: txt(doc.querySelector("h2.heading")),
             complete: /^yes/i.test(statDd("complete")), total: num(statDd("works")) || null, works,
             next: nextA ? nextA.getAttribute("href") : null };
  }

  /** Load all pages of a series (max. 10 pages of 20 works) */
  async function fetchSeries(id, opts = {}) {
    const { origin = AO3_ORIGIN } = opts;
    let url = `${origin}/series/${id}`, out = null;
    for (let page = 0; url && page < 10; page++) {
      const info = parseSeriesPage(await fetchDoc(url, opts), id);
      if (!out) out = info; else out.works.push(...info.works);
      url = info.next ? new URL(info.next, origin).href : null;
      if (url) await sleep(1000);
    }
    delete out.next;
    out.works.forEach((w, i) => (w.part = i + 1));
    return out;
  }

  // ============================== lists (author, series) ==============================
  /**
   * Preview of a work from a list (for the app's author profile). Plain text only – the app inserts
   * everything as text nodes, so summaries are paragraphs as strings.
   * @typedef {object} Preview
   * @property {string} rating        rating as on the site (AO3: "Teen And Up Audiences", FF.net: "T")
   * @property {string[]} warnings    AO3 only
   * @property {string[]} relationships  pairings (AO3: relationship tags, FF.net: groups in [square brackets])
   * @property {string[]} characters
   * @property {string[]} genres      FF.net genres or AO3 freeform tags
   * @property {string[]} summary     paragraphs of the summary
   * @property {number} words
   * @property {boolean|null} complete
   * @property {string} updated       YYYY-MM-DD
   * @property {string} language
   */

  /** Paragraphs of an element as plain text (for summaries). */
  function paragraphs(el) {
    if (!el) return [];
    el = el.cloneNode(true);
    el.querySelectorAll("script, style, noscript, template").forEach(x => x.remove());   // their content is no text
    const blocks = [...el.querySelectorAll("p")];
    return (blocks.length ? blocks : [el]).map(txt).filter(Boolean).slice(0, 12);
  }

  /** AO3 date "20 Nov 2026" → "2026-11-20" */
  function ao3Date(s) {
    const m = String(s || "").match(/(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})/);
    const mon = m && ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].toLowerCase());
    return m && mon >= 0 ? `${m[3]}-${String(mon + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}` : "";
  }

  /** Preview from an AO3 blurb (li.work.blurb). */
  function ao3BlurbPreview(li) {
    const tags = cls => [...li.querySelectorAll(`ul.tags li.${cls} a.tag`)].map(txt);
    const req = cls => { const el = li.querySelector(`ul.required-tags span.${cls}`); return el ? (el.getAttribute("title") || txt(el)) : ""; };
    const chapters = txt(li.querySelector("dd.chapters")).split("/");
    const cat = req("category");
    return {
      rating: req("rating"),
      categories: cat && !/^No category$/i.test(cat) ? cat.split(/,\s*/).map(x => x.trim()).filter(Boolean) : [],
      kudos: li.querySelector("dd.kudos") ? num(txt(li.querySelector("dd.kudos"))) : null,
      hits: li.querySelector("dd.hits") ? num(txt(li.querySelector("dd.hits"))) : null,
      warnings: tags("warnings"),
      relationships: tags("relationships"),
      characters: tags("characters"),
      genres: tags("freeforms"),
      summary: paragraphs(li.querySelector("blockquote.summary")),
      words: num(txt(li.querySelector("dd.words"))),
      complete: chapters.length === 2 ? chapters[1].trim() !== "?" && num(chapters[0]) === num(chapters[1]) : null,
      updated: ao3Date(txt(li.querySelector("p.datetime"))),
      language: txt(li.querySelector("dd.language")),
    };
  }

  /** AO3 work lists (author, series, tag): [{site, sid, title, author, fandoms, chapters, preview}] */
  function parseAo3Blurbs(doc) {
    return [...doc.querySelectorAll("li.work.blurb, li.work")].map(li => {
      const a = li.querySelector("h4.heading a[href*='/works/']");
      const sid = (li.id.match(/work_(\d+)/) || (a && a.getAttribute("href").match(/\/works\/(\d+)/)) || [])[1];
      if (!sid) return null;
      return { site: "ao3", sid, title: txt(a), author: [...li.querySelectorAll("h4.heading a[rel='author']")].map(txt).join(", "),
               fandoms: [...li.querySelectorAll("h5.fandoms a.tag")].map(txt),
               chapters: num(txt(li.querySelector("dd.chapters")).split("/")[0]) || null,
               preview: ao3BlurbPreview(li) };
    }).filter(Boolean).filter((w, i, all) => all.findIndex(x => x.sid === w.sid) === i);
  }

  /**
   * Split FF.net's character info: "[Harry P., Hermione G.] Ron W."
   * → { relationships: ["Harry P./Hermione G."], characters: ["Harry P.", "Hermione G.", "Ron W."] }
   */
  function ffnCharacters(s) {
    const relationships = [...String(s || "").matchAll(/\[([^\]]+)\]/g)]
      .map(m => m[1].split(/,\s*/).map(x => x.trim()).filter(Boolean)).filter(g => g.length > 1).map(g => g.join("/"));
    const characters = String(s || "").replace(/[[\]]/g, ",").split(/,\s*/).map(x => x.trim()).filter(Boolean);
    return { relationships, characters: [...new Set(characters)] };
  }

  /**
   * Preview from an entry of an FF.net author page (div.z-list).
   * Gray line: "[Crossover - ]Fandom - Rated: T - English - Romance/Drama - Chapters: 10 - Words: 25,000 - …
   *             - Updated: … - Published: … - [Harry P., Hermione G.] Ron W. - Complete"
   */
  function ffnListPreview(z) {
    const gray = z.querySelector(".z-padtop2.xgray, .xgray");
    const meta = txt(gray);
    const parts = meta.split(" - ").map(x => x.trim()).filter(Boolean);
    const ri = parts.findIndex(p => /^Rated:/.test(p));
    let genres = [], chars = "";
    if (ri >= 0) {
      const g = (parts[ri + 2] || "").replace("Hurt/Comfort", "Hurt-Comfort").split("/").map(x => x.replace("Hurt-Comfort", "Hurt/Comfort"));
      if (parts[ri + 2] && g.every(x => FFN_GENRES.includes(x))) genres = g;
      // characters come after the last "key: value" part, before "Complete"
      const lastKey = parts.reduce((m, p, i) => (FFN_KEYS.test(p) ? i : m), ri);
      chars = parts.slice(lastKey + 1).filter(p => p !== "Complete").join(" - ");
    }
    const summaryEl = z.querySelector(".z-indent");
    let summary = "";
    if (summaryEl) {
      const clone = summaryEl.cloneNode(true);
      clone.querySelectorAll(".xgray, .z-padtop2, script, style, noscript, template").forEach(el => el.remove());
      summary = txt(clone);
    }
    const ts = num(z.getAttribute("data-dateupdate")) || num(z.getAttribute("data-datesubmit"));
    return {
      rating: ((meta.match(/Rated:\s*(?:Fiction\s+)?([KTM]\+?)/) || [])[1]) || "",
      warnings: [],
      categories: [],
      favs: num((meta.match(/Favs:\s*([\d,]+)/) || [])[1]) || 0,
      follows: num((meta.match(/Follows:\s*([\d,]+)/) || [])[1]) || 0,
      ...ffnCharacters(chars),
      genres,
      summary: summary ? [summary] : [],
      words: num(z.getAttribute("data-wordcount")) || num((meta.match(/Words:\s*([\d,]+)/) || [])[1]),
      complete: z.hasAttribute("data-statusid") ? z.getAttribute("data-statusid") === "2" : /- Complete$/.test(meta),
      updated: ts ? isoDate(ts) : "",
      language: ri >= 0 && parts[ri + 1] && !FFN_KEYS.test(parts[ri + 1]) ? parts[ri + 1] : "",
    };
  }

  /** Recognizes pages from which many stories can be loaded at once */
  function detectList(loc) {
    if (/(^|\.)archiveofourown\.org$/.test(loc.hostname)) {
      let m = loc.pathname.match(/^\/users\/([^/]+)(\/pseuds\/([^/]+))?/);
      if (m) {
        const base = m[3] ? `/users/${m[1]}/pseuds/${m[3]}/works` : `/users/${m[1]}/works`;
        return { kind: "author", site: "ao3", name: decodeURIComponent(m[3] || m[1]), url: AO3_ORIGIN + base };
      }
      m = loc.pathname.match(/^\/series\/(\d+)/);
      if (m) return { kind: "series", site: "ao3", id: m[1], url: `${AO3_ORIGIN}/series/${m[1]}` };
    }
    if (/(^|\.)fanfiction\.net$/.test(loc.hostname)) {
      const m = loc.pathname.match(/^\/u\/(\d+)/);
      if (m) return { kind: "author", site: "ffnet", id: m[1], url: `${FFN_ORIGIN}${loc.pathname}` };
    }
    return null;
  }

  // ============================== imports (own lists) ==============================
  /** Logged-in AO3 user from the page header (or null if not logged in). */
  function ao3Username(doc) {
    const a = doc.querySelector("#greeting a[href^='/users/'], #header ul.user a[href^='/users/']");
    const m = a && a.getAttribute("href").match(/^\/users\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }

  /**
   * AO3 history or "Marked for Later" (/users/NAME/readings[?show=to-read]): work list like
   * parseAo3Blurbs, plus from "Last visited: 20 Nov 2026 (Update available.) Visited 3 times":
   * last_visited (Unix time), visits, update_available, marked_later.
   */
  function parseAo3Readings(doc) {
    const byId = new Map([...doc.querySelectorAll("li.work.blurb, li.work")].map(li => [(li.id.match(/work_(\d+)/) || [])[1], li]));
    return parseAo3Blurbs(doc).map(w => {
      const viewed = txt((byId.get(w.sid) || doc).querySelector("h4.viewed"));
      const date = ao3Date(viewed);
      return { ...w, last_visited: date ? Date.parse(date + "T12:00:00Z") / 1000 : null,
               visits: num((viewed.match(/Visited\s+([\d,]+)\s+time/i) || [])[1]) || (/Visited once/i.test(viewed) ? 1 : null),
               update_available: /update available/i.test(viewed), marked_later: /marked for later/i.test(viewed) };
    });
  }

  /** Is this a login page (user not logged in)? */
  const isLoginPage = doc => !!doc.querySelector("input[type='password'], form[action*='login']");

  /**
   * Stories of an FF.net user list (favorites /favorites/story.php, follows /alert/story.php).
   * Deliberately generic: every link to /s/<id>/ is an entry; the author is the /u/ link in the same row.
   */
  function ffnUserList(doc) {
    const out = new Map();
    for (const a of doc.querySelectorAll("a[href^='/s/']")) {
      const sid = (a.getAttribute("href").match(/^\/s\/(\d+)\//) || [])[1];
      const title = txt(a);
      if (!sid || !title || /^\d+$/.test(title) || out.has(sid)) continue;     // skip chapter links ("12")
      // look for the row in a fixed order – the next <div> would often only be a wrapper around the title
      const row = a.closest("tr") || a.closest(".z-list") || a.closest("li") || a.parentElement;
      const au = row && row.querySelector("a[href^='/u/']");
      out.set(sid, { site: "ffnet", sid, title, author: au ? txt(au) : "", fandoms: [], chapters: null });
    }
    return [...out.values()];
  }

  /** Next page of an FF.net list ("Next »") or null. */
  function ffnNextPage(doc, base) {
    const a = [...doc.querySelectorAll("a[href]")].find(x => /^\s*next\b/i.test(txt(x)) && /[?&]p(?:page)?=\d+/.test(x.getAttribute("href")));
    return a ? new URL(a.getAttribute("href"), base).href : null;
  }

  /**
   * Load an own list completely. source: ao3-history | ao3-later | ffn-favorites | ffn-follows.
   * → {source, user, items}. Throws FetchError("login") if not logged in.
   * opts like fetchDoc (fetchImpl, retries) + progress({page, pages, found}).
   */
  async function collectImport(source, opts = {}) {
    const { progress = () => {}, delayMs = 1500 } = opts;
    if (source === "ao3-history" || source === "ao3-later") {
      const home = await fetchDoc(`${AO3_ORIGIN}/`, opts);
      const user = ao3Username(home);
      if (!user) throw new FetchError("login", "login_required");
      const url = `${AO3_ORIGIN}/users/${encodeURIComponent(user)}/readings${source === "ao3-later" ? "?show=to-read" : ""}`;
      const items = await collectAo3List(url, { ...opts, maxPages: 200, parse: parseAo3Readings });
      return { source, user, items };
    }
    if (source === "ffn-favorites" || source === "ffn-follows") {
      let url = `${FFN_ORIGIN}${source === "ffn-favorites" ? "/favorites/story.php" : "/alert/story.php"}`;
      const items = new Map();
      for (let page = 1; url && page <= 50; page++) {
        progress({ page, pages: page, found: items.size });
        const doc = await fetchDoc(url, opts);
        if (page === 1 && isLoginPage(doc)) throw new FetchError("login", "login_required");
        for (const it of ffnUserList(doc)) if (!items.has(it.sid)) items.set(it.sid, it);
        url = ffnNextPage(doc, url);
        if (url) await sleep(delayMs);
      }
      return { source, user: null, items: [...items.values()] };
    }
    throw new Error("unbekannte Quelle: " + source);
  }

  /** All works of an AO3 list (follows the pagination). progress({page, pages, found}); parse: page → works */
  async function collectAo3List(url, opts = {}) {
    const { progress = () => {}, maxPages = 60, delayMs = 1500, parse = parseAo3Blurbs } = opts;
    const out = [];
    let pages = 1;
    for (let page = 1; url && page <= maxPages; page++) {
      progress({ page, pages, found: out.length });
      const doc = await fetchDoc(url, opts);
      if (page === 1) {
        const total = num((txt(doc.querySelector("#main h2.heading")).match(/of\s+([\d,]+)\s+(?:Works?|Readings?|Bookmarks?)/i) || [])[1]);
        if (total) pages = Math.ceil(total / 20);
      }
      for (const w of parse(doc)) if (!out.some(x => x.sid === w.sid)) out.push(w);
      const next = doc.querySelector("ol.pagination li.next a[href]");
      url = next ? new URL(next.getAttribute("href"), AO3_ORIGIN).href : null;
      if (url) await sleep(delayMs);
    }
    return out;
  }

  /** Own stories on an FF.net author page (without favorites): [{site, sid, title, author, fandoms, chapters, preview}] */
  function ffnAuthorStories(doc) {
    const author = (doc.title || "").split("|")[0].trim();
    return [...doc.querySelectorAll("div.z-list.mystories")].map(z => {
      const a = z.querySelector("a.stitle");
      const sid = z.getAttribute("data-storyid") || (a && (a.getAttribute("href").match(/^\/s\/(\d+)/) || [])[1]);
      if (!sid) return null;
      return { site: "ffnet", sid, title: z.getAttribute("data-title") || txt(a), author,
               fandoms: z.getAttribute("data-category") ? [z.getAttribute("data-category")] : [],
               chapters: num(z.getAttribute("data-chapters")) || null,
               preview: ffnListPreview(z) };
    }).filter(Boolean);
  }

  // ============================== Discover: FF.net fandom lists and keyword search ==============================
  /** Fandom name of an FF.net list page ("Harry Potter FanFiction Archive | FanFiction" → "Harry Potter"). */
  function ffnPageFandom(doc) {
    return (doc.title || "").split("|")[0].replace(/\s+(FanFiction Archive|Crossover|Crossovers)\s*$/i, "").trim();
  }

  /**
   * Stories of an FF.net fandom page (/book/Harry-Potter/?…) or search result (/search/?…):
   * [{site, sid, title, author, fandoms, chapters, preview}]. In search results the gray line starts with
   * the fandom ("Harry Potter - Rated: T - …", crossovers "Crossover - Harry Potter & Naruto - Rated: …").
   */
  function parseFfnList(doc, url = "") {
    const pageFandom = /\/search\//.test(url) ? "" : ffnPageFandom(doc);
    return [...doc.querySelectorAll("div.z-list")].map(z => {
      const a = z.querySelector("a.stitle");
      const sid = a && (a.getAttribute("href").match(/^\/s\/(\d+)/) || [])[1];
      if (!sid) return null;
      const au = z.querySelector("a[href^='/u/']");
      const meta = txt(z.querySelector(".z-padtop2.xgray, .xgray"));
      let fandoms = pageFandom ? [pageFandom] : [];
      const head = meta.split(/\s+-\s+Rated:/)[0];
      if (head !== meta && head) {
        const f = head.replace(/^Crossover\s+-\s+/, "");
        fandoms = /^Crossover\s+-/.test(head) ? f.split(/\s+&\s+/).map(x => x.trim()).filter(Boolean) : [f.trim()];
      }
      return { site: "ffnet", sid, title: txt(a), author: txt(au), fandoms,
               chapters: num((meta.match(/Chapters:\s*([\d,]+)/) || [])[1]) || 1,
               preview: ffnListPreview(z) };
    }).filter(Boolean);
  }

  /** All stories of an FF.net list over up to `maxPages` pages ("Next »", p= or ppage=). */
  async function collectFfnList(url, opts = {}) {
    const { progress = () => {}, maxPages = 1, delayMs = 1500 } = opts;
    const out = new Map();
    for (let page = 1; url && page <= maxPages; page++) {
      progress({ page, pages: maxPages, found: out.size });
      const doc = await fetchDoc(url, opts);
      for (const it of parseFfnList(doc, url)) if (!out.has(it.sid)) out.set(it.sid, it);
      url = ffnNextPage(doc, url);
      if (url && page < maxPages) await sleep(delayMs);
    }
    return [...out.values()];
  }

  /** FF.net's filter selects (name on the page → URL parameter, see FF.net's process_filter()). */
  const FFN_FILTER_SELECTS = {
    sortid: "srt", timerange: "t", genreid1: "g1", genreid2: "g2", _genreid1: "_g1", languageid: "lan", censorid: "r",
    length: "len", statusid: "s", verseid1: "v1", _verseid1: "_v1", characterid1: "c1", characterid2: "c2",
    characterid3: "c3", characterid4: "c4", _characterid1: "_c1", _characterid2: "_c2",
  };

  /**
   * Filter choices of an FF.net fandom page → {name, category_id, fields: {srt: [{value, label}], …},
   * characters: [{value, label}], worlds: [...], pairing: bool}. Character/world lists are the same for all
   * of their selects, so they are returned once.
   */
  function parseFfnFilters(doc) {
    const fields = {};
    let characters = [], worlds = [];
    for (const sel of doc.querySelectorAll("select[name]")) {
      const key = FFN_FILTER_SELECTS[sel.getAttribute("name")];
      if (!key) continue;
      const opts = [...sel.querySelectorAll("option")].map(o => ({ value: o.getAttribute("value") || "", label: txt(o) }))
        .filter(o => /^-?\d+$/.test(o.value) && o.value !== "-1" && o.value !== "99");
      if (/^_?c\d$/.test(key)) { if (opts.length > characters.length) characters = opts.filter(o => o.value !== "0"); continue; }
      if (/^_?v\d$/.test(key)) { if (opts.length > worlds.length) worlds = opts.filter(o => o.value !== "0"); continue; }
      fields[key] = opts;
    }
    const cat = [...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href"))
      .map(h => (h.match(/^\/crossovers\/[^/]+\/(\d+)\//) || h.match(/[?&]cid1=(\d+)/) || [])[1]).find(Boolean);
    return { name: ffnPageFandom(doc), category_id: cat || null, fields, characters, worlds,
             pairing: !!doc.querySelector("input[name='pm']") };
  }

  /** Fandom page of an FF.net story (breadcrumb "Books » Harry Potter") → {name, url} or null. */
  function ffnStoryFandom(doc, origin = FFN_ORIGIN) {
    const links = [...doc.querySelectorAll("#pre_story_links a[href]")];
    const a = links[links.length - 1];
    if (!a) return null;
    return { name: txt(a).replace(/\s*Crossover$/, ""), url: new URL(a.getAttribute("href"), origin).href };
  }

  /** Title, author, fandoms and chapter count of the currently open page (for matching, without download) */
  function pageMeta(doc, site) {
    if (site === "ao3") {
      const pre = doc.querySelector("#workskin > .preface") || doc;
      const authors = [...pre.querySelectorAll(".byline a[rel='author']")].map(txt);
      return { title: txt(pre.querySelector("h2.title")), author: authors.join(", ") || txt(pre.querySelector(".byline")),
        fandoms: [...doc.querySelectorAll("dl.work.meta dd.fandom.tags a.tag")].map(txt),
        chapters: ao3ChapterCountOnPage(doc) };
    }
    const m = parseFfnMeta(doc, "0");
    return { title: m.title, author: m.author, fandoms: m.fandoms, chapters: m._count };
  }

  // ============================== comments / reviews (reception) ==============================
  /** Plain text of a comment body: paragraphs and line breaks kept, everything else flattened. */
  function plainText(el) {
    if (!el) return "";
    const clone = el.cloneNode(true);
    clone.querySelectorAll("br").forEach(b => b.replaceWith("\n"));
    const blocks = [...clone.querySelectorAll("p, div, li, blockquote")].filter(b => !b.querySelector("p, div, li, blockquote"));
    const parts = blocks.length ? blocks.map(b => b.textContent) : [clone.textContent];
    return parts.map(x => x.replace(/[ \t\r\f\v]+/g, " ").replace(/ *\n */g, "\n").trim()).filter(Boolean).join("\n").slice(0, 4000);
  }

  /**
   * AO3 comments in a page or fragment → {comments: [{cid, parent, chapter, author, user, posted, text}], next, last}.
   * Replies sit in an <ol class="thread"> inside an <li> right after the comment they answer. Deleted and hidden
   * comments have no text and are skipped. next = there is a further page; last = number of the last page.
   */
  function parseAo3Comments(root) {
    const comments = [];
    root.querySelectorAll("li.comment[id^='comment_']").forEach(li => {
      const body = li.querySelector(":scope > blockquote.userstuff");
      const text = plainText(body);
      if (!text) return;
      const head = li.querySelector(":scope > h4.byline, :scope > h4.heading");
      const a = head && head.querySelector("a[href*='/users/']");
      const user = a ? ((a.getAttribute("href").match(/\/users\/([^/?#]+)/) || [])[1] || "") : "";
      const parentLabel = txt(head && head.querySelector(".parent"));
      const chapter = num((parentLabel.match(/Chapter\s+(\d+)/i) || [])[1]) || null;
      const author = a ? txt(a) : txt(head && head.querySelector("span:not(.role):not(.parent):not(.posted):not(.status)"));
      let parent = null;
      const wrap = li.parentElement && li.parentElement.parentElement;
      if (wrap && wrap.tagName === "LI" && !wrap.id) {
        const prev = wrap.previousElementSibling;
        if (prev && /^comment_\d+$/.test(prev.id || "")) parent = prev.id.slice(8);
      }
      comments.push({ cid: li.id.slice(8), parent, chapter, author, user: decodeURIComponent(user),
                      posted: txt(head && head.querySelector(".posted")), text });
    });
    const pag = root.querySelector("ol.pagination");
    const pages = pag ? [...pag.querySelectorAll("a")].map(x => num(txt(x))).filter(Boolean) : [];
    return { comments, next: !!(pag && pag.querySelector("li.next a, a[rel='next']")), last: pages.length ? Math.max(...pages) : 1 };
  }

  /** AO3's comment loader answers with JavaScript that inserts escaped HTML – get the HTML back out. */
  function ao3CommentsFromJs(js) {
    const parts = [];
    const re = /\$j\("#comments_placeholder"\)\.(?:html|append)\("((?:[^"\\]|\\.)*)"\)/g;
    let m;
    while ((m = re.exec(js || ""))) parts.push(m[1].replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c)));
    return parts.join("");
  }

  /**
   * All comments of an AO3 work (all chapters), page by page.
   * opts.xhrFetch(url): request as AO3's own script does (returns the light JavaScript variant, no story text);
   *   without it or if that fails: the work page with comments (heavier: contains the whole text).
   * opts.maxPages, opts.delayMs, opts.progress({page, last}), opts.fetchImpl, opts.retries.
   * → {comments, pages, complete}  complete = false if maxPages stopped it early.
   */
  async function fetchAo3Comments(sid, opts = {}) {
    const { origin = AO3_ORIGIN, maxPages = 40, delayMs = 2500, progress = () => {}, xhrFetch = null } = opts;
    const all = [], seen = new Set();
    let page = 1, last = 1, useXhr = !!xhrFetch, complete = true;
    for (; ; page++) {
      if (page > maxPages) { complete = false; break; }
      progress({ page, last });
      let res = null;
      if (useXhr) {
        try {
          const r = await xhrFetch(`${origin}/comments/show_comments?work_id=${sid}&page=${page}`);
          if (r.status === 429) throw new FetchError("rate_limit", "HTTP 429");
          if (r.ok) {
            const html = ao3CommentsFromJs(await r.text());
            if (html) res = parseAo3Comments(new DOMParser().parseFromString(`<div>${html}</div>`, "text/html"));
          }
        } catch (e) { if (e && e.kind === "rate_limit") throw e; }
        if (!res) useXhr = false;            // fall back to the page variant from here on
      }
      if (!res) {
        const doc = await fetchDoc(`${origin}/works/${sid}?show_comments=true&view_full_work=true&view_adult=true&page=${page}`, opts);
        if (ao3NeedsLogin(doc)) throw new FetchError("login", "login_required");
        res = parseAo3Comments(doc.querySelector("#comments_placeholder") || doc);
      }
      let fresh = 0;
      for (const c of res.comments) if (!seen.has(c.cid)) { seen.add(c.cid); all.push(c); fresh++; }
      last = Math.max(last, res.last);
      if (!res.next || !fresh) break;
      await sleep(delayMs + Math.random() * 1500);
    }
    return { comments: all, pages: Math.min(page, maxPages), complete };
  }

  /** FF.net reviews page → {comments: [{author, user, chapter, posted, text}], next}. */
  function parseFfnReviews(doc) {
    const comments = [];
    const cells = doc.querySelectorAll("#gui_table1i td, table.table-striped td");
    const done = new Set();
    cells.forEach(td => {
      if (done.has(td)) return;
      done.add(td);
      const small = td.querySelector("small");
      const textEl = td.querySelector("div");
      const text = plainText(textEl);
      if (!small || !text) return;
      const a = td.querySelector("a[href^='/u/']");
      let author = a ? txt(a) : "";
      if (!author) {                         // guests: plain text before <small>
        const before = [];
        for (const n of td.childNodes) { if (n === small) break; if (n.nodeType === 3) before.push(n.textContent); }
        author = before.join(" ").replace(/\s+/g, " ").trim();
      }
      const time = small.querySelector("[data-xutime]");
      comments.push({ author, user: a ? ((a.getAttribute("href").match(/^\/u\/(\d+)/) || [])[1] || "") : "",
                      chapter: num((txt(small).match(/chapter\s+(\d+)/i) || [])[1]) || null,
                      posted: time ? isoDate(num(time.getAttribute("data-xutime"))) : "", text });
    });
    const next = [...doc.querySelectorAll("a")].some(x => /^\s*Next\s*»?\s*$/i.test(txt(x)) && /\/r\/\d+\//.test(x.getAttribute("href") || ""));
    return { comments, next };
  }

  /** All reviews of an FF.net story (all chapters), page by page. opts like fetchAo3Comments. */
  async function fetchFfnReviews(sid, opts = {}) {
    const { origin = FFN_ORIGIN, maxPages = 40, delayMs = 2500, progress = () => {} } = opts;
    const all = [];
    let page = 1, complete = true;
    for (; ; page++) {
      if (page > maxPages) { complete = false; break; }
      progress({ page });
      const doc = await fetchDoc(`${origin}/r/${sid}/0/${page}/`, opts);
      if (ffnNotFound(doc)) throw new FetchError("not_found", "not_found");
      const res = parseFfnReviews(doc);
      all.push(...res.comments);
      if (!res.next || !res.comments.length) break;
      await sleep(delayMs + Math.random() * 1500);
    }
    return { comments: all, pages: Math.min(page, maxPages), complete };
  }

  global.FanshelfParsers = {
    pageMeta, parseAo3Series, parseSeriesPage, fetchSeries,
    parseAo3Blurbs, detectList, collectAo3List, ffnAuthorStories, ffnCharacters,
    parseFfnList, collectFfnList, parseFfnFilters, ffnStoryFandom, ffnPageFandom,
    ao3Username, parseAo3Readings, ffnUserList, ffnNextPage, collectImport, isLoginPage,
    AO3_ORIGIN, FFN_ORIGIN, SITE_NAMES, FetchError, sleep, fetchDoc, detect, isCloudflare,
    ao3ChapterCountOnPage, ao3NeedsLogin, parseAo3, downloadAo3,
    ffnChapterTitles, ffnChapterCountOnPage, ffnNotFound, parseFfnMeta, ffnChapterHtml, downloadFfn,
    ao3Stats, ffnStats, parseAo3Comments, ao3CommentsFromJs, fetchAo3Comments, parseFfnReviews, fetchFfnReviews,
  };
})(typeof window !== "undefined" ? window : globalThis);
