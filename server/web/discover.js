"use strict";
/**
 * Discover (/discover): suggestions that match your taste.
 *
 * 1. Starting points: pairings, freeform tags and fandoms are counted from your AO3 stories – weighted like
 *    the favorites in the statistics (Authors.weight: read, favorite, own rating). The exact AO3 tags count,
 *    because that's the only way AO3 finds the tag page. You choose up to MAX_SEEDS starting points.
 * 2. For every starting point the extension loads the AO3 tag page (Ext.call discover) with your filters
 *    (complete only, minimum length, sort order).
 * 3. Everything already in your library (crossposts too) is dropped. Works found via several starting
 *    points come first. Every card shows the preview; "Download" queues it.
 */
(() => {
  const { api, h, toast } = FS;
  const $ = id => document.getElementById(id);
  const MAX_SEEDS = 4, TOP = 10;
  let seeds = { pairings: [], genres: [], fandoms: [] };
  const chosen = new Map();               // "kind:value" → {kind, value}
  let lastSeeds = [];

  /**
   * AO3 tag → path of the tag page. AO3 replaces special characters in the path with placeholders
   * ("/" → *s*, "&" → *a*, "." → *d*, "?" → *q*, "#" → *h*), then normal URL encoding.
   */
  function ao3TagPath(tag) {
    const enc = tag.replace(/\//g, "*s*").replace(/&/g, "*a*").replace(/\./g, "*d*").replace(/\?/g, "*q*").replace(/#/g, "*h*");
    return `/tags/${encodeURIComponent(enc)}/works`;
  }

  /** URL of the filtered tag page for a starting point. */
  function seedUrl(seed) {
    const q = new URLSearchParams();
    q.set("work_search[sort_column]", $("dc-sort").value);
    if ($("dc-complete").checked) q.set("work_search[complete]", "T");
    if (Number($("dc-words").value)) q.set("work_search[words_from]", $("dc-words").value);
    return `https://archiveofourown.org${ao3TagPath(seed.value)}?${q}`;
  }

  /** Starting points from your AO3 stories: exact AO3 tags, weighted. */
  function computeSeeds(stories) {
    const tally = (pick) => {
      const m = new Map();
      for (const s of stories) {
        if (s.site !== "ao3") continue;
        for (const v of new Set(pick(s))) {
          if (!v) continue;
          const e = m.get(v) || { value: v, count: 0, score: 0 };
          e.count++; e.score += Authors.weight(s);
          m.set(v, e);
        }
      }
      return [...m.values()].sort((a, b) => b.score - a.score || b.count - a.count).slice(0, TOP);
    };
    return {
      pairings: tally(s => (s.tags.relationships || []).filter(r => r.includes("/"))),
      genres: tally(s => s.tags.freeform || []),
      fandoms: tally(s => s.tags.fandom_tags && s.tags.fandom_tags.length ? s.tags.fandom_tags : s.fandoms),
    };
  }

  function renderSeeds() {
    const box = $("dc-seeds");
    const group = kind => h("div", { class: "tag-group" },
      h("div", { class: "tag-group-label" }, t("dc.seed." + kind)),
      seeds[kind].length ? h("div", { class: "tag-chips" }, ...seeds[kind].map(sd => {
        const key = `${kind}:${sd.value}`, on = chosen.has(key);
        return h("button", { class: "chip" + (on ? " on" : ""), title: t("dc.seedTitle", { n: sd.count }), onclick: () => {
          if (on) chosen.delete(key);
          else if (chosen.size < MAX_SEEDS) chosen.set(key, { kind, value: sd.value });
          else return toast(t("dc.maxSeeds", { n: MAX_SEEDS }));
          renderSeeds();
        } }, sd.value, h("span", { class: "chip-n" }, String(sd.count)));
      })) : h("span", { class: "muted small" }, t("au.tagNone")));
    box.replaceChildren(h("h3", {}, t("dc.seeds")), h("p", { class: "muted small" }, t("dc.seedsHint", { n: MAX_SEEDS })),
      group("pairings"), group("genres"), group("fandoms"));
    $("dc-go").disabled = !chosen.size;
  }

  /** Card with "Download"; after queueing, the button shows the state. */
  function resultCard(it) {
    const btn = h("button", { class: "btn small primary", onclick: async () => {
      btn.disabled = true;
      try { await Ext.call({ type: "enqueue", source: "bulk", items: [pick(it)] }); btn.textContent = t("dc.queued"); }
      catch (e) { btn.disabled = false; toast(t("err.generic", { e: e.message })); }
    } }, t("au.get"));
    const via = it.seeds.map(i => lastSeeds[i] && lastSeeds[i].value).filter(Boolean);
    return PreviewCard.render(it, { kind: "missing", action: btn,
      extra: h("div", { class: "muted small dc-via" }, t("dc.via", { seeds: via.join(", ") })) });
  }
  const pick = ({ site, sid, title, author, fandoms, chapters }) => ({ site, sid, title, author, fandoms, chapters });

  async function go() {
    lastSeeds = [...chosen.values()];
    $("dc-go").disabled = true;
    $("dc-results").replaceChildren();
    $("dc-status").replaceChildren(h("span", { class: "spin" }), " ", t("dc.searching"));
    try {
      const res = await Ext.call({ type: "discover", urls: lastSeeds.map(seedUrl), pages: Number($("dc-pages").value) }, 10 * 60 * 1000);
      const found = res.items.length
        ? (await api("POST", "/api/lookup/bulk", { items: res.items.map(({ site, sid }) => ({ site, sid })) })).found : {};
      const fresh = res.items.filter(it => !found[`${it.site}:${it.sid}`])
        .map((it, i) => ({ ...it, _order: i }))
        .sort((a, b) => b.seeds.length - a.seeds.length || a._order - b._order);
      const errs = (res.errors || []).map(e => e.error === "cloudflare" ? t("au.errCf", { site: "AO3" }) : t("err.generic", { e: e.message || e.error }));
      $("dc-status").replaceChildren(t("dc.summary", { n: res.items.length, fresh: fresh.length, have: res.items.length - fresh.length }),
        ...errs.map(e => h("span", { class: "err" }, " · " + e)));
      if (fresh.length > 1) $("dc-status").append(" ", h("button", { class: "btn small", onclick: async e => {
        e.target.disabled = true;
        try { const q = await Ext.call({ type: "enqueue", source: "bulk", bulk: true, items: fresh.map(pick) }); toast(t("au.queued", { n: q.added })); }
        catch (err) { toast(t("err.generic", { e: err.message })); }
      } }, t("au.allMissing", { n: fresh.length })));
      $("dc-results").replaceChildren(...fresh.map(resultCard));
    } catch (e) {
      $("dc-status").replaceChildren(h("span", { class: "err" }, t("err.generic", { e: e.message })));
    } finally { $("dc-go").disabled = !chosen.size; }
  }

  Ext.on("scanProgress", p => {
    if (p.key === "discover") $("dc-status").replaceChildren(h("span", { class: "spin" }), " ", t("dc.progress", { i: p.page, n: p.pages, found: p.found }));
  });
  $("dc-go").addEventListener("click", go);

  (async () => {
    const stories = await api("GET", "/api/stories");
    seeds = computeSeeds(stories);
    // default: your favorite pairing and your favorite tag
    for (const kind of ["pairings", "genres"]) if (seeds[kind][0]) chosen.set(`${kind}:${seeds[kind][0].value}`, { kind, value: seeds[kind][0].value });
    renderSeeds();
  })().catch(e => toast(t("err.load", { e: e.message })));
  setTimeout(() => { if (!Ext.available()) $("dc-noext").hidden = false; }, 1500);
  Ext.on("ready", () => ($("dc-noext").hidden = true));
})();
