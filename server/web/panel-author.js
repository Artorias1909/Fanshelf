"use strict";
/**
 * Author profile in the library: appears when an author is filtered.
 *
 * - header: name, pseuds, links to AO3/FF.net
 * - numbers from the own library (Authors.stats)
 * - frequent tags: fandoms, pairings, genres (Authors.topTags) – from the saved works and, once the
 *   work list is loaded, also from the missing ones. Clicking a tag filters the author's stories
 *   (library and online list); clicking again removes the filter.
 * - "Available online": load the author's work list through the extension (Ext.call authorWorks),
 *   compare it with the library (Authors.compare) and queue missing works/updates.
 *   Every work appears as a preview (rating, warnings, pairings, characters, tags, summary).
 *   Results are cached per author in localStorage. Missing works your exclusions (Discover → Exclusions,
 *   POST /api/discover/filter with context "author") rule out are folded away under "N hidden".
 *
 * All texts from AO3/FF.net are inserted as text nodes (FS.h), never as HTML.
 *
 * @param {object} ctx  context from library.js:
 *   { stories, authors, qstate, tagFilter, setAuthorFilter, setTagFilter(f|null), enqueue(items) }
 */
const AuthorPanel = (ctx) => {
  const { h, fmtNum, SITE, store, save, ago } = FS;
  const panel = document.getElementById("author-panel");
  const SCAN_KEY = "fs-author-scans";
  const TOP_TAGS = 8;                   // this many tags per group, the rest via "all"
  const scans = {};                     // running scans per author: { running, progress } | { error }
  const tasteHidden = {};               // per author + scan time: Map "site:sid" → reasons (or "loading")
  const expanded = new Set();           // expanded tag groups ("fandoms" | "pairings" | "genres")
  let currentKey = "";

  const scanCache = () => store(SCAN_KEY, {});

  /** Newest queue job for a story (running/waiting preferred). */
  function jobFor(site, sid) {
    const mine = ctx.qstate.jobs.filter(j => j.site === site && j.sid === String(sid));
    return mine.find(j => j.status === "running" || j.status === "queued")
        || mine.sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))[0];
  }

  /** Load the work list through the extension (AO3: all pages, FF.net: profile page). */
  async function scan(au) {
    const targets = [];
    if (au.profiles.ao3) targets.push({ site: "ao3", url: au.profiles.ao3.replace(/\/?$/, "/works") });
    if (au.profiles.ffnet) targets.push({ site: "ffnet", url: au.profiles.ffnet });
    scans[au.key] = { running: true, progress: null };
    render(currentKey);
    try {
      const res = await Ext.call({ type: "authorWorks", key: au.key, targets }, 15 * 60 * 1000);
      save(SCAN_KEY, { ...scanCache(), [au.key]: { at: Date.now() / 1000, items: res.items, errors: res.errors } });
      scans[au.key] = null;
    } catch (e) {
      scans[au.key] = { error: e.message };
    }
    render(currentKey);
  }

  /** Progress of a running scan (push from the extension). */
  function onScanProgress(p) {
    if (scans[p.key] && scans[p.key].running) {
      scans[p.key].progress = p;
      if (currentKey === p.key) render(currentKey);
    }
  }

  function stat(label, value) {
    return h("div", { class: "stat" }, h("div", { class: "stat-val" }, value), h("div", { class: "stat-label" }, label));
  }

  /** Does a work (saved or online) match the active tag filter? */
  const matchesTag = w => !ctx.tagFilter || Authors.workTags(w)[ctx.tagFilter.kind].includes(ctx.tagFilter.value);

  // ---------------------------------------------------------------- frequent tags
  /** One tag group: heading + chips (the first TOP_TAGS, the rest expandable). */
  function tagGroup(kind, entries) {
    const open = expanded.has(kind);
    const shown = open ? entries : entries.slice(0, TOP_TAGS);
    const active = ctx.tagFilter;
    return h("div", { class: "tag-group" },
      h("div", { class: "tag-group-label" }, t("au.tag." + kind)),
      entries.length ? h("div", { class: "tag-chips" },
        ...shown.map(([value, n]) => {
          const on = active && active.kind === kind && active.value === value;
          return h("button", { class: "chip" + (on ? " on" : ""), title: t(on ? "au.tagOff" : "au.tagOn", { tag: value }),
            onclick: () => ctx.setTagFilter(on ? null : { kind, value }) }, value, h("span", { class: "chip-n" }, String(n)));
        }),
        entries.length > TOP_TAGS ? h("button", { class: "chip more", onclick: () => { open ? expanded.delete(kind) : expanded.add(kind); render(currentKey); } },
          open ? t("au.tagLess") : t("au.tagMore", { n: entries.length - TOP_TAGS })) : null)
        : h("span", { class: "muted small" }, t("au.tagNone")));
  }

  /** Section "Frequent tags" – based on saved works + (if loaded) missing online works. */
  function renderTags(au, missing) {
    const online = (missing || []).filter(it => it.preview);
    const top = Authors.topTags([...au.stories, ...online]);
    return h("div", { class: "top-tags" },
      h("div", { class: "online-head" }, h("h3", {}, t("au.tags")),
        h("span", { class: "muted small" }, online.length
          ? t("au.tagBasisOnline", { n: top.works, have: au.stories.length, online: online.length })
          : t("au.tagBasis", { n: top.works }))),
      ctx.tagFilter ? h("p", { class: "small tag-active" }, t("au.tagActive", { tag: ctx.tagFilter.value }), " ",
        h("button", { class: "btn small ghost", onclick: () => ctx.setTagFilter(null) }, t("au.tagClear"))) : null,
      tagGroup("fandoms", top.fandoms), tagGroup("pairings", top.pairings), tagGroup("genres", top.genres));
  }

  // ---------------------------------------------------------------- online preview (card: preview-card.js)
  /** Action depending on the queue state. kind: "missing" | "update" */
  function action(it, kind) {
    const job = jobFor(it.site, it.sid);
    if (job && job.status === "queued") return h("span", { class: "muted small" }, t("au.q.queued", { n: job.position }));
    if (job && job.status === "running") return h("span", { class: "muted small run" }, h("span", { class: "spin" }), " ", t("au.q.running"));
    if (job && job.status === "done") return job.result && job.result.id
      ? h("a", { class: "btn small primary", href: `/read?id=${job.result.id}` }, t("ser.read"))
      : h("span", { class: "muted small" }, t("au.q.done"));
    if (job && job.status === "error") return h("button", { class: "btn small", onclick: () => ctx.enqueue([it]) }, t("au.q.error"));
    return h("button", { class: "btn small" + (kind === "update" ? "" : " primary"), onclick: () => ctx.enqueue([it]) },
      kind === "update" ? t("au.update") : t("au.get"));
  }

  /** Preview card of an online work (missing in the library or with new chapters). */
  function onlineRow(it, kind) {
    return PreviewCard.render(it, { kind, action: action(it, kind), showAuthor: false, read: kind !== "update",
      chapters: kind === "update" ? `${it.story.chapter_count} → ${it.chapters} Kap.` : null });
  }

  /** Section "Available online". `cmp` = result of Authors.compare (or null if not loaded yet). */
  function renderOnline(au, cached, cmp) {
    const head = h("div", { class: "online-head" }, h("h3", {}, t("au.online")));
    const box = h("div", { class: "online" }, head);
    if (!au.profiles.ao3 && !au.profiles.ffnet) return box.append(h("p", { class: "muted small" }, t("au.noProfile"))), box;
    if (!Ext.available()) return box.append(h("p", { class: "muted small" }, t("au.noExt"))), box;

    const running = scans[au.key];
    if (running && running.running) {
      const p = running.progress;
      head.append(h("span", { class: "muted small run" }, h("span", { class: "spin" }), " ",
        p && p.pages > 1 ? t("au.scanning", { site: SITE[p.site] || p.site, page: p.page, pages: p.pages }) : t("au.scanningOne")));
      return box;
    }
    head.append(h("span", { class: "muted small" }, cached ? t("au.checked", { ago: ago(cached.at) }) : ""),
      h("button", { class: "btn small", onclick: () => scan(au) }, cached ? t("au.rescan") : t("au.scan")));
    if (running && running.error) box.append(h("p", { class: "err small" }, t("err.generic", { e: running.error })));
    if (!cached) return box.append(h("p", { class: "muted small" }, t("au.notChecked"))), box;

    for (const e of cached.errors || []) {
      const site = SITE[e.site] || e.site;
      box.append(h("p", { class: "err small" }, e.error === "cloudflare" ? t("au.errCf", { site }) : t("au.err", { site, e: e.message || e.error })));
    }
    box.append(h("p", { class: "muted small" }, t("au.summary", {
      total: cached.items.length, have: cmp.have.length + cmp.updates.length, missing: cmp.missing.length, updates: cmp.updates.length })));
    if (!cmp.missing.length && !cmp.updates.length) return box.append(h("p", { class: "ok small" }, t("au.nothing"))), box;
    // work list from an older version: no preview data yet
    if (cached.items.length && !cached.items.some(it => it.preview)) box.append(h("p", { class: "muted small" }, t("au.oldScan")));

    // exclusions from the taste profile – checked once per loaded list, then re-rendered
    const tkey = `${au.key}@${cached.at}`;
    if (!tasteHidden[tkey] && cmp.missing.length) {
      tasteHidden[tkey] = "loading";
      FS.api("POST", "/api/discover/filter", { items: cmp.missing.filter(it => it.preview), context: "author" })
        .then(f => { tasteHidden[tkey] = new Map(f.items.filter(r => r.hidden.length).map(r => [r.key, r.hidden])); })
        .catch(() => { tasteHidden[tkey] = new Map(); })
        .finally(() => { if (currentKey === au.key) render(currentKey); });
    }
    const hiddenMap = tasteHidden[tkey] instanceof Map ? tasteHidden[tkey] : new Map();
    const isHidden = it => hiddenMap.has(`${it.site}:${it.sid}`);
    const hiddenOnes = cmp.missing.filter(matchesTag).filter(isHidden);
    const missing = cmp.missing.filter(matchesTag).filter(it => !isHidden(it)), updates = cmp.updates.filter(matchesTag);
    // "Download all": only what isn't in the queue yet (errors may try again)
    const open = [...missing, ...updates].filter(it => { const j = jobFor(it.site, it.sid); return !j || j.status === "error"; });
    if (open.length > 1) head.append(h("button", { class: "btn small primary", onclick: () => ctx.enqueue(open) }, t("au.allMissing", { n: open.length })));
    if (ctx.tagFilter && !missing.length && !updates.length) box.append(h("p", { class: "muted small" }, t("au.tagNoneOnline")));
    box.append(h("ul", { class: "online-list" }, ...missing.map(it => onlineRow(it, "missing")), ...updates.map(it => onlineRow(it, "update"))));
    if (hiddenOnes.length) box.append(h("details", { class: "dc-hidden" }, h("summary", {}, t("au.hiddenTaste", { n: hiddenOnes.length })),
      h("ul", { class: "online-list" }, ...hiddenOnes.map(it => onlineRow(it, "missing dc-hidden-card")))));
    return box;
  }

  /** @param {string} key  author key (Authors.key) or "" */
  function render(key) {
    if (key !== currentKey) expanded.clear();
    currentKey = key;
    const au = key ? ctx.authors.get(key) : null;
    panel.hidden = !au;
    if (!au) return;
    const st = Authors.stats(au);
    const cached = scanCache()[au.key];
    const cmp = cached ? Authors.compare(au, cached.items, ctx.stories) : null;
    const initials = au.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "?";
    panel.replaceChildren(
      h("div", { class: "author-head" },
        h("div", { class: "avatar", "aria-hidden": "true" }, initials),
        h("div", { class: "author-id" },
          h("div", { class: "muted small" }, t("au.label")),
          h("h2", {}, au.name),
          au.pseuds.length ? h("div", { class: "muted small" }, t("au.alsoAs", { names: au.pseuds.join(", ") })) : null,
          h("div", { class: "author-links" }, ...Object.entries(au.profiles).map(([site, url]) =>
            h("a", { class: `badge site-${site}`, href: url, target: "_blank", rel: "noopener" }, `${SITE[site]} ↗`)))),
        h("div", { class: "series-actions" }, h("button", { class: "btn ghost", onclick: () => ctx.setAuthorFilter("") }, t("au.close")))),
      h("div", { class: "stats" },
        stat(t("au.stories"), fmtNum(st.count)),
        stat(t("au.words"), fmtNum(st.words)),
        stat(t("au.status"), t("au.statusVal", { complete: st.complete, ongoing: st.inProgress })),
        stat(t("au.read"), t("au.readVal", { read: st.read, n: st.count })),
        st.series ? stat(t("au.series"), fmtNum(st.series)) : null,
        st.lastUpdate ? stat(t("au.lastUpdate"), st.lastUpdate) : null),
      renderTags(au, cmp && cmp.missing),
      renderOnline(au, cached, cmp));
  }

  return { render, onScanProgress, get key() { return currentKey; } };
};
