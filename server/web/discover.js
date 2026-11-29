"use strict";
/**
 * Discover (/discover): suggestions that match your taste.
 *
 * Tabs:
 * - Quick start: starting points (pairings, tags, fandoms) counted from your AO3 stories, weighted like the
 *   favorites in the statistics (Authors.weight). One AO3 tag page per starting point.
 * - AO3 search: several tags that must all occur, extra exclusions, length, kudos, language, date, sort.
 * - FF.net: browse a fandom with FF.net's own filters (genre in/out, up to four characters, "as a pairing",
 *   characters out, rating, length, status, world) or FF.net's keyword search.
 * - Saved searches: stored specs; optionally checked by the extension's crawler, which reports new hits.
 * - Exclusions: the taste profile (core/taste.py) – applies to every list here and, if wanted, to the
 *   online lists of author profiles.
 *
 * Flow of one search: specs → POST /api/discover/plan (URLs, the taste's exclusions already inside the AO3
 * address) → the extension loads the lists (Ext.call discover) → POST /api/discover/filter (taste, "not
 * interested", library, the search's own rules) → cards. Hidden works can be shown with their reason.
 * A click on a pairing, tag or character chip of a card offers "always exclude" (main/side for pairings);
 * ✕ on a card means "not interested" (never shown again).
 */
(() => {
  const { api, h, toast } = FS;
  const $ = id => document.getElementById(id);
  const MAX_SEEDS = 4, TOP = 10;
  const st = {
    taste: null, choices: null, lib: null, seeds: { pairings: [], genres: [], fandoms: [] }, chosen: new Map(),
    last: null,          // {specs, labels, items, errors, searchId}
    searches: [], editing: null, fandoms: [], ffnInfo: null, ffnMode: "browse", ao3: {}, ffnKw: {},
    extNew: false,       // extension ≥ 4.4 (FF.net lists, filters, autocomplete); older ones only load AO3 pages
  };
  const NEW_EXT = "4.4.0";
  const newer = (a, b) => { const x = String(a || "0").split(".").map(Number), y = b.split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return true; };
  async function checkExtension() {
    const s = await Ext.call({ type: "status" }, 10000).catch(() => null);
    st.extNew = !!(s && s.version && newer(s.version, NEW_EXT));
    $("dc-oldext").hidden = !s || st.extNew;
  }

  // ================================================================== library vocabulary (suggestions)
  function vocabulary(stories) {
    const v = { pairings: new Map(), tags: new Map(), characters: new Map(), fandoms: new Map() };
    const add = (m, x) => { if (x) m.set(x, (m.get(x) || 0) + 1); };
    for (const s of stories) {
      const tg = s.tags || {};
      (tg.relationships || []).filter(r => r.includes("/")).forEach(r => add(v.pairings, r));
      (tg.freeform || []).forEach(x => add(v.tags, x));
      (tg.genres || []).forEach(x => add(v.tags, x));
      (tg.characters || []).forEach(x => add(v.characters, x));
      (tg.fandom_tags && tg.fandom_tags.length ? tg.fandom_tags : s.fandoms || []).forEach(x => add(v.fandoms, x));
    }
    const sorted = m => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
    return { pairings: sorted(v.pairings), tags: sorted(v.tags), characters: sorted(v.characters), fandoms: sorted(v.fandoms) };
  }

  /** Suggestions for an input: the library first, then AO3's autocomplete (through the extension). */
  function suggester(kinds, ao3Kind) {
    return async term => {
      const q = term.trim().toLowerCase();
      if (q.length < 2) return [];
      const local = kinds.flatMap(k => (st.lib ? st.lib[k] : [])).filter(x => x.toLowerCase().includes(q)).slice(0, 12);
      let remote = [];
      if (ao3Kind && Ext.available() && st.extNew) remote = await Ext.call({ type: "ao3Autocomplete", kind: ao3Kind, term }, 10000).catch(() => []);
      return [...new Set([...local, ...remote])].slice(0, 20);
    };
  }

  // ================================================================== chip input
  /** Text input that collects values as removable chips (Enter, comma or a suggestion adds one). */
  function chipInput(box, { values = [], placeholder = "", suggest = null, onChange = () => {} } = {}) {
    const list = [...values];
    const listId = `dl-${box.id || Math.random().toString(36).slice(2)}`;
    const chips = h("span", { class: "ci-chips" });
    const input = h("input", { class: "ci-input", placeholder, list: listId, autocomplete: "off" });
    const dl = h("datalist", { id: listId });
    let offered = new Set();
    const changed = () => { render(); onChange([...list]); };
    function render() {
      chips.replaceChildren(...list.map((v, i) => h("span", { class: "chip ci-chip" }, v,
        h("button", { type: "button", class: "ci-x", title: t("dc.remove"), "aria-label": t("dc.remove") + ": " + v,
                      onclick: () => { list.splice(i, 1); changed(); } }, "×"))));
    }
    const add = raw => {
      for (const v of String(raw || "").split(/\s*,\s*(?![^()]*\))/).map(x => x.trim()).filter(Boolean)) {
        if (!list.some(x => x.toLowerCase() === v.toLowerCase())) list.push(v);
      }
      changed();
    };
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); if (input.value.trim()) { add(input.value); input.value = ""; } }
      else if (e.key === "Backspace" && !input.value && list.length) { list.pop(); changed(); }
    });
    input.addEventListener("change", () => { if (offered.has(input.value)) { add(input.value); input.value = ""; } });
    input.addEventListener("blur", () => { if (input.value.trim()) { add(input.value); input.value = ""; } });
    let timer = null;
    if (suggest) input.addEventListener("input", () => {
      clearTimeout(timer);
      const term = input.value;
      timer = setTimeout(async () => {
        const opts = await suggest(term).catch(() => []);
        if (input.value !== term) return;
        offered = new Set(opts);
        dl.replaceChildren(...opts.map(o => h("option", { value: o })));
      }, 250);
    });
    box.classList.add("chip-input");
    box.replaceChildren(chips, input, dl);
    render();
    return { get: () => [...list], set: v => { list.splice(0, list.length, ...(v || [])); render(); }, input };
  }

  // ================================================================== tabs
  function showTab(tab) {
    for (const b of document.querySelectorAll(".dc-tabs [data-tab]")) {
      const on = b.dataset.tab === tab;
      b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on));
    }
    for (const p of document.querySelectorAll(".dc-panel")) p.hidden = p.dataset.panel !== tab;
    try { localStorage.setItem("fs-dc-tab", tab); } catch { /* private mode */ }
    if (tab === "ffnet" && !st.fandoms.length) loadFandoms();
    if (tab === "taste") renderTaste();
    if (tab === "search") setTimeout(() => $("sr-q").focus(), 0);
    if (tab === "saved") renderSaved();
  }
  document.querySelectorAll(".dc-tabs [data-tab]").forEach(b => b.addEventListener("click", () => showTab(b.dataset.tab)));

  // ================================================================== running a search
  const reasonText = ([code, detail]) => {
    const m = /^(.*) \((never|not_main|not_side)\)$/.exec(detail || "");
    if (code === "pairing" && m) return t("dc.why.pairing", { pair: m[1], rule: t("dc.rule." + m[2]) });
    return t("dc.why." + code, { d: detail });
  };

  let runSeq = 0;
  async function run(specs, { labels = [], searchId = null, mode = "discover" } = {}) {
    const seq = ++runSeq;                      // only the latest search may show its results
    if (!Ext.available()) {                    // the extension announces itself shortly after the page loads
      await new Promise(resolve => { const tm = setTimeout(resolve, 10000); Ext.on("ready", () => { clearTimeout(tm); resolve(); }); });
      if (seq !== runSeq) return;
      if (!Ext.available()) { $("dc-noext").hidden = false; return toast(t("dc.noExt")); }
    }
    document.querySelectorAll(".dc-go").forEach(b => (b.disabled = true));
    $("dc-results").replaceChildren(); $("dc-hidden-box").hidden = true; $("dc-result-actions").replaceChildren();
    $("dc-status").replaceChildren(h("span", { class: "spin" }), " ", t("dc.searching"));
    try {
      const plan = await api("POST", "/api/discover/plan", { specs });
      // older extensions only know {urls, pages} and only AO3 addresses
      const res = await Ext.call({ type: "discover", requests: plan.requests, urls: plan.requests.map(r => r.url),
                                   pages: Math.min(3, Math.max(...plan.requests.map(r => r.pages))) }, 15 * 60 * 1000);
      if (seq !== runSeq) return;
      st.last = { specs, labels, searchId, mode, items: res.items, errors: res.errors || [], seedOf: plan.requests.map(r => r.spec) };
      await refilter(true);
      if (searchId) loadSearches();
    } catch (e) {
      $("dc-status").replaceChildren(h("span", { class: "err" }, t("err.generic", { e: e.message })));
    } finally {
      document.querySelectorAll(".dc-go").forEach(b => (b.disabled = false));
    }
  }

  /** Apply taste etc. to the last loaded list again (after a change of the exclusions: no new download). */
  async function refilter(first = false) {
    const L = st.last;
    if (!L) return;
    const f = await api("POST", "/api/discover/filter", { items: L.items, spec: L.specs.length === 1 ? L.specs[0] : null,
                                                          search_id: first ? L.searchId : null });
    L.result = f;
    if (first) L.newKeys = new Set(f.items.filter(r => r.new).map(r => r.key));
    renderResults();
  }

  function renderResults() {
    const L = st.last, f = L.result;
    const byKey = new Map(f.items.map(r => [r.key, r]));
    const searching = L.mode === "search";
    const rank = {}, ranked = L.items.map((it, i) => ({ it, i, n: (rank[it.site] = (rank[it.site] || 0) + 1) }));
    const rows = ranked.map(x => ({ ...x, r: byKey.get(`${x.it.site}:${x.it.sid}`) })).filter(x => x.r && (searching || !x.r.have));
    const fresh = rows.filter(x => !x.r.hidden.length || (searching && x.r.have))
      .sort(searching
        ? (a, b) => a.n - b.n || (a.it.site === "ao3" ? -1 : 1)   // AO3 1, FF.net 1, AO3 2 … – each site's best first
        : (a, b) => (L.newKeys.has(b.r.key) - L.newKeys.has(a.r.key)) || (b.it.seeds.length - a.it.seeds.length) || a.i - b.i);
    const hidden = rows.filter(x => x.r.hidden.length && !(searching && x.r.have));
    const errs = L.errors.map(e => e.error === "cloudflare" ? t("au.errCf", { site: e.site === "ffnet" ? "FF.net" : "AO3" })
      : e.error === "rate_limit" ? t("dc.errRate") : t("err.generic", { e: e.message || e.error }));
    $("dc-status").replaceChildren(searching ? t("sr.summary", { n: f.counts.total, hidden: hidden.length, have: f.counts.have })
      : t("dc.summary2", { n: f.counts.total, fresh: fresh.length, have: f.counts.have, hidden: hidden.length }),
      L.newKeys.size ? h("span", { class: "dc-new-n" }, " · " + t("dc.newN", { n: L.newKeys.size })) : "",
      ...errs.map(e => h("span", { class: "err" }, " · " + e)).filter(Boolean));
    const acts = [];
    if (searching && L.specs.every(sp => sp.pages < 5) && f.counts.total >= 15) {
      acts.push(h("button", { class: "btn small", onclick: () => run(L.specs.map(sp => ({ ...sp, pages: sp.pages + 1 })), { labels: L.labels, mode: "search" }) },
        t("sr.more")));
    }
    if (!searching && fresh.length > 1) acts.push(h("button", { class: "btn small", onclick: async e => {
      e.target.disabled = true;
      try { const q = await Ext.call({ type: "enqueue", source: "bulk", bulk: true, items: fresh.map(x => pick(x.it)) }); toast(t("au.queued", { n: q.added })); }
      catch (err) { toast(t("err.generic", { e: err.message })); e.target.disabled = false; }
    } }, t("au.allMissing", { n: fresh.length })));
    $("dc-result-actions").replaceChildren(...acts);
    $("dc-results").replaceChildren(...fresh.map(x => card(x.it, x.r)));
    if (searching && !fresh.length && !hidden.length) $("dc-results").replaceChildren(h("li", { class: "muted" }, t("sr.none")));
    const box = $("dc-hidden-box");
    box.hidden = !hidden.length;
    if (hidden.length) {
      const counts = {};
      for (const x of hidden) for (const [code] of x.r.hidden) counts[code] = (counts[code] || 0) + 1;
      $("dc-hidden-sum").textContent = t("dc.hiddenSum", { n: hidden.length, why: Object.entries(counts).sort((a, b) => b[1] - a[1])
        .map(([c, n]) => `${t("dc.whyShort." + c)} ${n}`).join(" · ") });
      $("dc-hidden").replaceChildren(...hidden.map(x => card(x.it, x.r, true)));
    }
  }

  const pick = ({ site, sid, title, author, fandoms, chapters }) => ({ site, sid, title, author, fandoms, chapters });

  /** Result card: preview + "Download" + "not interested"; why it is hidden / how it was found below. */
  function card(it, r, isHidden = false) {
    if (r.have) {
      return PreviewCard.render(it, { kind: "have", interactive: true,
        action: h("span", { class: "muted small dc-have" }, "✓ " + t("sr.have")) });
    }
    const get = h("button", { class: "btn small primary", onclick: async () => {
      get.disabled = true;
      try { await Ext.call({ type: "enqueue", source: "bulk", items: [pick(it)] }); get.textContent = t("dc.queued"); }
      catch (e) { get.disabled = false; toast(t("err.generic", { e: e.message })); }
    } }, t("au.get"));
    const dismissed = r.hidden.some(([c]) => c === "dismissed");
    const no = h("button", { class: "btn small ghost dc-no", title: dismissed ? t("dc.undismiss") : t("dc.dismiss"),
                             "aria-label": dismissed ? t("dc.undismiss") : t("dc.dismiss"), onclick: async () => {
      no.disabled = true;
      try {
        if (dismissed) await api("DELETE", `/api/dismissed/${it.site}/${it.sid}`);
        else await api("POST", "/api/dismissed", { site: it.site, sid: it.sid, title: it.title, author: it.author });
        await refilter();
      } catch (e) { no.disabled = false; toast(t("err.generic", { e: e.message })); }
    } }, dismissed ? "↺" : "✕");
    const L = st.last;
    const via = L.labels.length && L.mode !== "search" ? [...new Set(it.seeds.map(i => L.labels[L.seedOf[i]]).filter(Boolean))] : [];
    const extra = h("div", { class: "muted small dc-via" },
      L.newKeys && L.newKeys.has(r.key) ? h("span", { class: "dc-new" }, t("dc.new")) : null,
      via.length ? t("dc.via", { seeds: via.join(", ") }) : null,
      isHidden ? h("span", { class: "dc-why" }, "⊘ " + r.hidden.map(reasonText).join(" · ")) : null);
    const li = PreviewCard.render(it, { kind: "missing" + (isHidden ? " dc-hidden-card" : ""), extra, interactive: true,
                                        action: h("span", { class: "dc-card-acts" }, get, no) });
    return li;
  }

  // ---------------------------------------------------------------- "always exclude" from a chip
  const menu = $("dc-menu");
  function openMenu(chip) {
    const kind = chip.dataset.kind, value = chip.dataset.value;
    const opts = kind === "pair" ? [["never", t("dc.rule.never")], ["not_main", t("dc.rule.not_main")], ["not_side", t("dc.rule.not_side")]]
      : kind === "genre" ? [["tag", t("dc.exTag")]] : kind === "char" ? [["character", t("dc.exChar")]] : [];
    if (!opts.length) return;
    menu.replaceChildren(h("div", { class: "dc-menu-title" }, value),
      ...opts.map(([k, label]) => h("button", { class: "dc-menu-item", onclick: () => { closeMenu(); exclude(kind, value, k); } }, label)));
    const rc = chip.getBoundingClientRect();
    Object.assign(menu.style, { position: "absolute", left: `${Math.min(rc.left + scrollX, scrollX + innerWidth - 300)}px`,
                                top: `${rc.bottom + scrollY + 4}px`, right: "auto", width: "auto" });
    menu.hidden = false;
    menu.querySelector("button").focus();
  }
  const closeMenu = () => { menu.hidden = true; };
  document.addEventListener("click", e => {
    const chip = e.target.closest(".dc-results button.chip[data-kind]");
    if (chip) { e.preventDefault(); return openMenu(chip); }
    if (!menu.hidden && !menu.contains(e.target)) closeMenu();
  });
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeMenu(); });

  async function exclude(kind, value, how) {
    const T = st.taste;
    if (kind === "pair") {
      const pair = value.split("/").map(x => x.trim()).join("/");
      T.pairings = T.pairings.filter(p => p.pair.toLowerCase() !== pair.toLowerCase()).concat([{ pair, rule: how }]);
    } else {
      const list = how === "tag" ? T.tags : T.characters;
      if (!list.some(x => x.toLowerCase() === value.toLowerCase())) list.push(value);
    }
    await saveTaste(true);
    toast(t("dc.excluded", { v: value }));
    await refilter();
  }

  // ================================================================== quick start (starting points)
  function computeSeeds(stories) {
    const tally = pickFn => {
      const m = new Map();
      for (const s of stories) {
        if (s.site !== "ao3") continue;
        for (const v of new Set(pickFn(s))) {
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
    const group = kind => h("div", { class: "tag-group" },
      h("div", { class: "tag-group-label" }, t("dc.seed." + kind)),
      st.seeds[kind].length ? h("div", { class: "tag-chips" }, ...st.seeds[kind].map(sd => {
        const key = `${kind}:${sd.value}`, on = st.chosen.has(key);
        return h("button", { class: "chip" + (on ? " on" : ""), "aria-pressed": String(on), title: t("dc.seedTitle", { n: sd.count }), onclick: () => {
          if (on) st.chosen.delete(key);
          else if (st.chosen.size < MAX_SEEDS) st.chosen.set(key, { kind, value: sd.value });
          else return toast(t("dc.maxSeeds", { n: MAX_SEEDS }));
          renderSeeds();
        } }, sd.value, h("span", { class: "chip-n" }, String(sd.count)));
      })) : h("span", { class: "muted small" }, t("au.tagNone")));
    $("dc-seeds").replaceChildren(h("h3", {}, t("dc.seeds")), h("p", { class: "muted small" }, t("dc.seedsHint", { n: MAX_SEEDS })),
      group("pairings"), group("genres"), group("fandoms"));
    $("dc-go").disabled = !st.chosen.size;
  }
  $("dc-go").classList.add("dc-go");
  $("dc-go").addEventListener("click", () => {
    const seeds = [...st.chosen.values()];
    run(seeds.map(sd => ({ site: "ao3", include: [sd.value], complete: $("dc-complete").checked ? "T" : "",
                           words_from: Number($("dc-words").value) || 0, sort: $("dc-sort").value, pages: Number($("dc-pages").value) })),
        { labels: seeds.map(sd => sd.value) });
  });

  // ================================================================== search (free text, both sites)
  /** A story link or ID → {site, sid}: AO3 works/…, FF.net s/… (also m.fanfiction.net), "ao3:123", "ffn:123". */
  function storyRef(text) {
    const s = text.trim();
    let m = s.match(/archiveofourown\.org\/(?:collections\/[^/]+\/)?works\/(\d+)/i) || s.match(/^ao3[:\s#]*(\d+)$/i);
    if (m) return { site: "ao3", sid: m[1] };
    m = s.match(/fanfiction\.net\/s\/(\d+)/i) || s.match(/^(?:ffn|ff\.net|ffnet)[:\s#]*(\d+)$/i);
    if (m) return { site: "ffnet", sid: m[1] };
    return null;
  }
  function searchSpecs(q, pages = 1) {
    const sites = $("sr-sites").value, complete = $("sr-status").value, out = [];
    if (sites !== "ffnet") out.push({ site: "ao3", mode: "search", query: q, complete, pages });
    if (sites !== "ao3") out.push({ site: "ffnet", mode: "search", keywords: q, pages, statusid: complete === "T" ? "2" : complete === "F" ? "1" : "" });
    return out;
  }
  function doSearch() {
    const q = $("sr-q").value.trim();
    if (!q) return $("sr-q").focus();
    const ref = storyRef(q);
    if (ref) return void open(PreviewCard.readUrl(ref), "_blank", "noopener");
    try { history.replaceState(null, "", `/discover?q=${encodeURIComponent(q)}`); } catch { /* ignore */ }
    run(searchSpecs(q), { labels: [q], mode: "search" });
  }
  $("sr-go").classList.add("dc-go");
  $("sr-form").addEventListener("submit", e => { e.preventDefault(); doSearch(); });

  // ================================================================== AO3 search
  const num = id => Math.max(0, Number($(id).value) || 0);
  function ao3Spec() {
    return { site: "ao3", include: st.ao3.include.get(), exclude: st.ao3.exclude.get(), require_main: $("ao3-main").value.trim(),
             complete: $("ao3-complete").value, crossover: $("ao3-crossover").value, words_from: num("ao3-words-from"),
             words_to: num("ao3-words-to"), kudos_min: num("ao3-kudos"), language: $("ao3-lang").value,
             updated_within_days: Number($("ao3-updated").value) || 0, sort: $("ao3-sort").value, pages: Number($("ao3-pages").value),
             query: $("ao3-query").value.trim() };
  }
  function fillAo3(s) {
    st.ao3.include.set(s.include || []); st.ao3.exclude.set(s.exclude || []);
    $("ao3-main").value = s.require_main || "";
    $("ao3-complete").value = s.complete || ""; $("ao3-crossover").value = s.crossover || "";
    $("ao3-words-from").value = s.words_from || ""; $("ao3-words-to").value = s.words_to || ""; $("ao3-kudos").value = s.kudos_min || "";
    $("ao3-lang").value = s.language || ""; $("ao3-updated").value = String(s.updated_within_days || 0);
    $("ao3-sort").value = s.sort || "kudos_count"; $("ao3-pages").value = String(s.pages || 2); $("ao3-query").value = s.query || "";
  }
  $("ao3-go").classList.add("dc-go");
  $("ao3-go").addEventListener("click", () => {
    const spec = ao3Spec();
    if (!spec.include.length) return toast(t("dc.ao3.needTag"));
    run([spec], { searchId: st.editing && st.editing.spec.site === "ao3" ? st.editing.id : null });
  });
  $("ao3-save").addEventListener("click", () => {
    const spec = ao3Spec();
    if (!spec.include.length) return toast(t("dc.ao3.needTag"));
    saveSearchBox($("ao3-save"), spec, spec.include.join(" + "));
  });

  // ================================================================== FF.net
  async function loadFandoms() {
    st.fandoms = await api("GET", "/api/discover/ffn-fandoms").catch(() => []);
    const sel = $("ffn-fandom");
    sel.replaceChildren(h("option", { value: "" }, t(st.ffnMode === "search" ? "dc.ffn.allFandoms" : "dc.ffn.pick")),
      ...st.fandoms.map((f, i) => h("option", { value: String(i) }, f.count ? `${f.name} (${f.count})` : f.name)),
      h("option", { value: "other" }, t("dc.ffn.other")));
  }
  $("ffn-fandom").addEventListener("change", () => chooseFandom($("ffn-fandom").value));
  $("ffn-load").addEventListener("click", () => loadFilters($("ffn-url").value.trim(), null));

  async function chooseFandom(v, then = null) {
    $("ffn-url").hidden = $("ffn-load").hidden = v !== "other";
    st.ffnInfo = null;
    $("ffn-browse").replaceChildren();
    if (v === "" || v === "other") { $("ffn-fandom-status").textContent = v === "other" ? t("dc.ffn.otherHint") : ""; return; }
    const f = st.fandoms[Number(v)];
    if (!f) return;
    if (!Ext.available()) return toast(t("dc.noExt"));
    if (!st.extNew) await checkExtension();
    if (!st.extNew) return toast(t("dc.oldExt", { v: NEW_EXT }));
    try {
      let url = f.url;
      if (!url) {
        $("ffn-fandom-status").replaceChildren(h("span", { class: "spin" }), " ", t("dc.ffn.resolving"));
        const info = await Ext.call({ type: "ffnFandom", sid: f.sid }, 60000);
        url = info.url;
        Object.assign(f, await api("POST", "/api/discover/ffn-fandoms", { name: f.name, url }));
      }
      await loadFilters(url, f, then);
    } catch (e) {
      $("ffn-fandom-status").replaceChildren(h("span", { class: "err" }, t("dc.ffn.fail", { e: e.message })));
    }
  }

  async function loadFilters(url, fandom, then = null) {
    if (!url) return;
    $("ffn-fandom-status").replaceChildren(h("span", { class: "spin" }), " ", t("dc.ffn.loading"));
    try {
      const info = await Ext.call({ type: "ffnFilters", url }, 60000);
      st.ffnInfo = info;
      const name = (fandom && fandom.name) || info.name;
      const saved = await api("POST", "/api/discover/ffn-fandoms", { name, url: info.url, category_id: info.category_id });
      if (fandom) Object.assign(fandom, saved);
      else { await loadFandoms(); const i = st.fandoms.findIndex(f => f.url === info.url); if (i >= 0) $("ffn-fandom").value = String(i); $("ffn-url").hidden = $("ffn-load").hidden = true; }
      $("ffn-fandom-status").textContent = t("dc.ffn.loaded", { name, n: info.characters.length });
      renderFfnBrowse(info);
      if (then) then();
    } catch (e) {
      $("ffn-fandom-status").replaceChildren(h("span", { class: "err" }, t("dc.ffn.fail", { e: e.message })));
    }
  }

  const FFN_FIELDS = ["srt", "t", "g1", "g2", "_g1", "lan", "r", "len", "s"];
  function renderFfnBrowse(info) {
    const sel = (key, options, first) => {
      const s = h("select", { id: "ffn-f-" + key, "data-key": key },
        first ? h("option", { value: "" }, first) : null,
        ...options.map(o => h("option", { value: o.value }, o.label)));
      return s;
    };
    const fields = FFN_FIELDS.filter(k => info.fields[k]).map(k => h("label", { class: "field" }, h("span", {}, t("dc.ffn.f." + k)),
      sel(k, k === "r" ? info.fields[k] : info.fields[k], k === "r" ? t("dc.ratingTaste") : null)));
    const chars = info.characters.length ? [
      h("div", { class: "dc-row" }, h("span", { class: "dc-label" }, t("dc.ffn.chars")),
        h("div", { class: "dc-chars" }, ...["c1", "c2", "c3", "c4"].map(k => sel(k, info.characters, "–")),
          info.pairing ? h("label", { class: "chk" }, h("input", { type: "checkbox", id: "ffn-f-pm" }), " ", t("dc.ffn.pm")) : null)),
      h("div", { class: "dc-row" }, h("span", { class: "dc-label" }, t("dc.ffn.notChars")),
        h("div", { class: "dc-chars" }, ...["_c1", "_c2"].map(k => sel(k, info.characters, "–")),
          info.pairing ? h("label", { class: "chk" }, h("input", { type: "checkbox", id: "ffn-f-_pm" }), " ", t("dc.ffn.notPm")) : null)),
    ] : [];
    const worlds = info.worlds.length ? [h("div", { class: "dc-grid" },
      h("label", { class: "field" }, h("span", {}, t("dc.ffn.f.v1")), sel("v1", info.worlds, "–")),
      h("label", { class: "field" }, h("span", {}, t("dc.ffn.f._v1")), sel("_v1", info.worlds, "–")))] : [];
    $("ffn-browse").replaceChildren(h("div", { class: "dc-grid" }, ...fields), ...chars, ...worlds);
    $("ffn-browse").hidden = st.ffnMode !== "browse";
    const def = { srt: "4" };               // FF.net sorts by update date; favorites suits suggestions better
    for (const [k, v] of Object.entries(def)) { const s = $("ffn-f-" + k); if (s && [...s.options].some(o => o.value === v)) s.value = v; }
  }

  function setFfnMode(mode) {
    st.ffnMode = mode;
    for (const b of $("ffn-mode").querySelectorAll("button")) b.classList.toggle("on", b.dataset.v === mode);
    $("ffn-search").hidden = mode !== "search";
    $("ffn-browse").hidden = mode !== "browse";
    const first = $("ffn-fandom").options[0];
    if (first) first.textContent = t(mode === "search" ? "dc.ffn.allFandoms" : "dc.ffn.pick");
  }
  $("ffn-mode").querySelectorAll("button").forEach(b => b.addEventListener("click", () => setFfnMode(b.dataset.v)));

  function ffnSpec() {
    const common = { site: "ffnet", mode: st.ffnMode, pages: Number($("ffn-pages").value), require_main: $("ffn-main").value.trim(),
                     keywords_any: st.ffnKw.any.get(), keywords_none: st.ffnKw.none.get(), min_words: num("ffn-min"),
                     max_words: num("ffn-max"), complete_only: $("ffn-complete").checked };
    const f = st.fandoms[Number($("ffn-fandom").value)];
    if (st.ffnMode === "browse") {
      if (!st.ffnInfo) return null;
      const filters = {};
      for (const s of $("ffn-browse").querySelectorAll("select[data-key]")) if (s.value) filters[s.dataset.key] = s.value;
      for (const k of ["pm", "_pm"]) if ($("ffn-f-" + k) && $("ffn-f-" + k).checked) filters[k] = "1";
      return { ...common, fandom_url: st.ffnInfo.url, fandom_name: (f && f.name) || st.ffnInfo.name, filters };
    }
    const kw = $("ffn-keywords").value.trim();
    if (!kw) return null;
    return { ...common, keywords: kw, match: $("ffn-match").value, formatid: $("ffn-format").value, statusid: $("ffn-status").value,
             censorid: $("ffn-censor").value, words: $("ffn-wordsel").value, languageid: $("ffn-lang").value, sort: $("ffn-sort").value,
             categoryid: f && f.category_id ? f.category_id : "", fandom_name: f ? f.name : "" };
  }
  function ffnLabel(s) { return s.mode === "browse" ? `FF.net: ${s.fandom_name || "?"}` : `FF.net: „${s.keywords}“${s.fandom_name ? " · " + s.fandom_name : ""}`; }

  async function fillFfn(s) {
    setFfnMode(s.mode || "browse");
    if (!st.fandoms.length) await loadFandoms();
    $("ffn-main").value = s.require_main || ""; st.ffnKw.any.set(s.keywords_any || []); st.ffnKw.none.set(s.keywords_none || []);
    $("ffn-min").value = s.min_words || ""; $("ffn-max").value = s.max_words || ""; $("ffn-complete").checked = !!s.complete_only;
    $("ffn-pages").value = String(s.pages || 2);
    if (s.mode === "search") {
      for (const [id, k] of [["ffn-keywords", "keywords"], ["ffn-match", "match"], ["ffn-format", "formatid"], ["ffn-status", "statusid"],
                             ["ffn-censor", "censorid"], ["ffn-wordsel", "words"], ["ffn-lang", "languageid"], ["ffn-sort", "sort"]]) $(id).value = s[k] || ($(id).tagName === "SELECT" ? $(id).options[0].value : "");
      const i = st.fandoms.findIndex(f => s.categoryid && f.category_id === s.categoryid);
      $("ffn-fandom").value = i >= 0 ? String(i) : "";
      return;
    }
    const i = st.fandoms.findIndex(f => f.url === s.fandom_url);
    const apply = () => {
      for (const [k, v] of Object.entries(s.filters || {})) {
        const el = $("ffn-f-" + k);
        if (el && el.type === "checkbox") el.checked = v === "1"; else if (el) el.value = v;
      }
    };
    return new Promise(resolve => {
      const done = () => { apply(); resolve(); };
      if (i >= 0) { $("ffn-fandom").value = String(i); chooseFandom(String(i), done); }
      else { $("ffn-fandom").value = "other"; $("ffn-url").value = s.fandom_url; loadFilters(s.fandom_url, null, done); }
    });
  }

  $("ffn-go").classList.add("dc-go");
  $("ffn-go").addEventListener("click", () => {
    const spec = ffnSpec();
    if (!spec) return toast(t(st.ffnMode === "browse" ? "dc.ffn.needFandom" : "dc.ffn.needKeywords"));
    run([spec], { searchId: st.editing && st.editing.spec.site === "ffnet" ? st.editing.id : null });
  });
  $("ffn-save").addEventListener("click", () => {
    const spec = ffnSpec();
    if (!spec) return toast(t(st.ffnMode === "browse" ? "dc.ffn.needFandom" : "dc.ffn.needKeywords"));
    saveSearchBox($("ffn-save"), spec, ffnLabel(spec));
  });

  // ================================================================== saved searches
  /** Small inline form under the "Save search" button: name + "report new hits". */
  function saveSearchBox(anchor, spec, suggestion) {
    const old = anchor.parentElement.querySelector(".dc-savebox");
    if (old) return old.remove();
    const editing = st.editing && st.editing.spec.site === spec.site ? st.editing : null;
    const name = h("input", { class: "dc-input", value: editing ? editing.name : suggestion, maxlength: "100", "aria-label": t("dc.saved.name") });
    const notify = h("input", { type: "checkbox", checked: editing ? editing.notify : true });
    const save = async asNew => {
      try {
        const body = { name: name.value.trim(), spec, notify: notify.checked };
        const s = editing && !asNew ? await api("PATCH", `/api/searches/${editing.id}`, body) : await api("POST", "/api/searches", body);
        st.editing = s;
        box.remove();
        toast(t("dc.saved.ok", { name: s.name }));
        loadSearches();
      } catch (e) { toast(t("err.generic", { e: e.message })); }
    };
    const box = h("div", { class: "dc-savebox" },
      h("label", { class: "field" }, h("span", {}, t("dc.saved.name")), name),
      h("label", { class: "chk" }, notify, " ", t("dc.saved.notify")),
      h("div", { class: "dc-actions" },
        h("button", { class: "btn primary small", onclick: () => save(false) }, editing ? t("dc.saved.update") : t("dc.saved.save")),
        editing ? h("button", { class: "btn small", onclick: () => save(true) }, t("dc.saved.asNew")) : null));
    anchor.parentElement.append(box);
    name.focus(); name.select();
  }

  async function loadSearches() {
    st.searches = await api("GET", "/api/searches").catch(() => []);
    const unseen = st.searches.reduce((n, s) => n + (s.unseen || 0), 0);
    $("dc-saved-badge").hidden = !unseen;
    $("dc-saved-badge").textContent = String(unseen);
    if (!document.querySelector('[data-panel="saved"]').hidden) renderSaved();
  }

  function describe(spec) {
    if (spec.site === "ao3" && spec.mode === "search") return `AO3: „${spec.query}“`;
    if (spec.site === "ao3") return "AO3: " + [spec.include.join(" + "), spec.exclude.length ? "− " + spec.exclude.join(", ") : ""].filter(Boolean).join(" ");
    return ffnLabel(spec);
  }

  function renderSaved() {
    const ul = $("dc-saved");
    if (!st.searches.length) return ul.replaceChildren(h("li", { class: "muted small" }, t("dc.saved.none")));
    ul.replaceChildren(...st.searches.map(s => {
      const interval = h("select", { "aria-label": t("dc.saved.interval"), onchange: () => api("PATCH", `/api/searches/${s.id}`, { interval_days: Number(interval.value) }).then(loadSearches) },
        ...[[1, "dc.saved.daily"], [7, "dc.saved.weekly"], [30, "dc.saved.monthly"]].map(([d, k]) => h("option", { value: String(d) }, t(k))));
      interval.value = String([1, 7, 30].includes(s.interval_days) ? s.interval_days : 7);
      const notify = h("input", { type: "checkbox", checked: s.notify, onchange: () => api("PATCH", `/api/searches/${s.id}`, { notify: notify.checked }).then(loadSearches) });
      return h("li", { class: "dc-saved-row" },
        h("div", { class: "dc-saved-main" },
          h("strong", {}, s.name), s.unseen ? h("span", { class: "dc-badge" }, t("dc.newN", { n: s.unseen })) : null,
          h("div", { class: "muted small" }, describe(s.spec), " · ",
            s.last_run ? t("dc.saved.last", { ago: FS.ago(s.last_run) }) : t("dc.saved.never"), " · ", t("dc.saved.hits", { n: s.hits }))),
        h("div", { class: "dc-saved-opts" },
          h("label", { class: "chk" }, notify, " ", t("dc.saved.notifyShort")), interval,
          h("button", { class: "btn small primary", onclick: () => openSearch(s, true) }, t("dc.saved.run")),
          h("button", { class: "btn small", onclick: () => openSearch(s, false) }, t("dc.saved.edit")),
          h("button", { class: "btn small ghost", title: t("dc.saved.delete"), "aria-label": t("dc.saved.delete") + ": " + s.name, onclick: async () => {
            await api("DELETE", `/api/searches/${s.id}`); if (st.editing && st.editing.id === s.id) st.editing = null; loadSearches();
          } }, "🗑")));
    }));
  }

  async function openSearch(s, runIt) {
    st.editing = s;
    if (s.spec.site === "ao3") { showTab("ao3"); fillAo3(s.spec); }
    else { showTab("ffnet"); await fillFfn(s.spec); }
    if (runIt) run([s.spec], { searchId: s.id });
  }

  // ================================================================== taste profile
  let saveTimer = null;
  async function saveTaste(now = false) {
    clearTimeout(saveTimer);
    const go = async () => {
      try { st.taste = (await api("PUT", "/api/taste", st.taste)).taste; $("dc-taste-saved").textContent = t("dc.taste.saved"); }
      catch (e) { toast(t("err.generic", { e: e.message })); }
    };
    if (now) return go();
    saveTimer = setTimeout(go, 400);
  }

  function renderTaste() {
    const T = st.taste, C = st.choices;
    if (!T) return;
    const changed = () => { $("dc-taste-saved").textContent = ""; saveTaste(); };
    const checks = (key, values, labelFn = v => v) => h("div", { class: "tag-chips" }, ...values.map(v => {
      const on = T[key].includes(v);
      return h("button", { class: "chip" + (on ? " on" : ""), "aria-pressed": String(on), onclick: e => {
        T[key] = on ? T[key].filter(x => x !== v) : [...T[key], v];
        renderTaste(); changed();
      } }, labelFn(v));
    }));
    const section = (title, hint, ...content) => h("div", { class: "dc-tsec" }, h("h4", {}, title), hint ? h("p", { class: "muted small" }, hint) : null, ...content);
    const listBox = (key, kinds, ao3Kind, ph) => {
      const box = h("div", { id: "taste-" + key });
      chipInput(box, { values: T[key], placeholder: ph, suggest: suggester(kinds, ao3Kind), onChange: v => { T[key] = v; changed(); } });
      return box;
    };

    // pairing rules
    const ruleSel = (value, onchange) => {
      const s = h("select", { onchange }, ...["never", "not_main", "not_side"].map(r => h("option", { value: r }, t("dc.rule." + r))));
      s.value = value; return s;
    };
    const pairInput = h("input", { class: "dc-input", list: "dc-pairings", placeholder: t("dc.taste.pairPh"), "aria-label": t("dc.taste.pairs") });
    const newRule = ruleSel("never", null);
    const addPair = () => {
      const pair = pairInput.value.split("/").map(x => x.trim()).filter(Boolean).join("/");
      if (!pair.includes("/")) return toast(t("dc.taste.pairNeedsSlash"));
      T.pairings = T.pairings.filter(p => p.pair.toLowerCase() !== pair.toLowerCase()).concat([{ pair, rule: newRule.value }]);
      renderTaste(); changed();
    };
    pairInput.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); addPair(); } });
    const mainSel = h("select", { onchange: e => { T.main_pairings = Number(e.target.value); changed(); } },
      ...[1, 2, 3].map(n => h("option", { value: String(n) }, t("dc.taste.mainN" + n))));
    mainSel.value = String(T.main_pairings);
    const pairs = h("ul", { class: "dc-rules" }, ...T.pairings.map((p, i) => h("li", {},
      h("span", { class: "chip static pair" }, p.pair),
      ruleSel(p.rule, e => { T.pairings[i].rule = e.target.value; changed(); }),
      h("button", { class: "btn small ghost", title: t("dc.remove"), "aria-label": t("dc.remove") + ": " + p.pair,
                    onclick: () => { T.pairings.splice(i, 1); renderTaste(); changed(); } }, "×"))));

    const stale = h("select", { onchange: e => { T.stale_wip_days = Number(e.target.value); changed(); } },
      ...[[0, "dc.taste.off"], [182, "dc.month6"], [365, "dc.year1"], [730, "dc.year2"]].map(([d, k]) => h("option", { value: String(d) }, t(k))));
    stale.value = String([0, 182, 365, 730].includes(T.stale_wip_days) ? T.stale_wip_days : 0);
    const minWords = h("input", { type: "number", min: "0", step: "1000", class: "dc-num", value: T.min_words || "",
                                  onchange: e => { T.min_words = Math.max(0, Number(e.target.value) || 0); changed(); } });
    const toggle = (key, label) => h("label", { class: "chk" },
      h("input", { type: "checkbox", checked: T[key], onchange: e => { T[key] = e.target.checked; changed(); } }), " ", label);

    $("dc-taste").replaceChildren(
      h("div", { class: "online-head" }, h("h3", {}, t("dc.taste.title")), h("span", { id: "dc-taste-saved", class: "muted small" })),
      h("p", { class: "muted small" }, t("dc.taste.intro")),
      section(t("dc.taste.categories"), t("dc.taste.categoriesHint"), checks("categories", C.categories, v => t("dc.cat." + v.replace("/", ""))),
        toggle("slash_words", t("dc.taste.slashWords"))),
      section(t("dc.taste.pairs"), t("dc.taste.pairsHint"), pairs,
        h("div", { class: "dc-addrule" }, pairInput, newRule, h("button", { class: "btn small", onclick: addPair }, t("dc.taste.add"))),
        h("label", { class: "field" }, h("span", {}, t("dc.taste.main")), mainSel)),
      section(t("dc.taste.ratings"), null, checks("ratings", C.ratings)),
      section(t("dc.taste.warnings"), null, checks("warnings", C.warnings)),
      section(t("dc.taste.tags"), t("dc.taste.tagsHint"), listBox("tags", ["tags", "pairings"], "freeform", t("dc.taste.tagsPh"))),
      section(t("dc.taste.characters"), t("dc.taste.charactersHint"), listBox("characters", ["characters"], "character", t("dc.taste.charactersPh"))),
      section(t("dc.taste.fandoms"), null, listBox("fandoms", ["fandoms"], "fandom", t("dc.taste.fandomsPh"))),
      section(t("dc.taste.keywords"), t("dc.taste.keywordsHint"), listBox("keywords", [], null, t("dc.taste.keywordsPh"))),
      section(t("dc.taste.languages"), t("dc.taste.languagesHint"), listBox("languages", [], null, "English, Deutsch")),
      section(t("dc.taste.more"), null,
        h("div", { class: "dc-grid" }, h("label", { class: "field" }, h("span", {}, t("dc.taste.minWords")), minWords),
          h("label", { class: "field" }, h("span", {}, t("dc.taste.stale")), stale)),
        toggle("apply_to_authors", t("dc.taste.authors"))),
      section(t("dc.taste.dismissed"), t("dc.taste.dismissedHint"), h("ul", { id: "dc-dismissed", class: "dc-dismissed" })));
    renderDismissed();
  }

  async function renderDismissed() {
    const list = await api("GET", "/api/dismissed").catch(() => []);
    const ul = $("dc-dismissed");
    if (!ul) return;
    ul.replaceChildren(...(list.length ? list.map(d => h("li", {},
      h("a", { href: PreviewCard.workUrl(d), target: "_blank", rel: "noopener" }, d.title || `#${d.sid}`),
      d.author ? h("span", { class: "muted small" }, " · " + d.author) : null,
      h("button", { class: "btn small ghost", onclick: async () => { await api("DELETE", `/api/dismissed/${d.site}/${d.sid}`); renderDismissed(); } },
        t("dc.undismiss")))) : [h("li", { class: "muted small" }, t("dc.taste.noneDismissed"))]));
  }

  // ================================================================== start
  Ext.on("scanProgress", p => {
    if (p.key === "discover") $("dc-status").replaceChildren(h("span", { class: "spin" }), " ", t("dc.progress", { i: p.page, n: p.pages, found: p.found }));
  });
  setTimeout(() => { if (!Ext.available()) $("dc-noext").hidden = false; else checkExtension(); }, 1500);
  Ext.on("ready", () => { $("dc-noext").hidden = true; checkExtension(); });

  st.ao3.include = chipInput($("ao3-include"), { placeholder: t("dc.ao3.includePh"), suggest: suggester(["pairings", "tags", "fandoms", "characters"], "tag") });
  st.ao3.exclude = chipInput($("ao3-exclude"), { placeholder: t("dc.ao3.excludePh"), suggest: suggester(["tags", "pairings", "characters"], "tag") });
  st.ffnKw.any = chipInput($("ffn-kw-any"), { placeholder: t("dc.kwAnyPh") });
  st.ffnKw.none = chipInput($("ffn-kw-none"), { placeholder: t("dc.kwNonePh") });
  setFfnMode("browse");

  (async () => {
    const [stories, taste] = await Promise.all([api("GET", "/api/stories"), api("GET", "/api/taste")]);
    st.taste = taste.taste; st.choices = taste.choices;
    st.lib = vocabulary(stories);
    $("dc-pairings").replaceChildren(...st.lib.pairings.slice(0, 300).map(p => h("option", { value: p })));
    st.seeds = computeSeeds(stories);
    for (const kind of ["pairings", "genres"]) if (st.seeds[kind][0]) st.chosen.set(`${kind}:${st.seeds[kind][0].value}`, { kind, value: st.seeds[kind][0].value });
    renderSeeds();
    await loadSearches();
    const wanted = Number(new URLSearchParams(location.search).get("search"));
    const fromLink = st.searches.find(s => s.id === wanted);
    let tab = "search";
    try { tab = localStorage.getItem("fs-dc-tab") || "search"; } catch { /* private mode */ }
    const q = new URLSearchParams(location.search).get("q");
    if (q) {
      showTab("search");
      $("sr-q").value = q;
      let started = false;
      const once = () => { if (!started) { started = true; doSearch(); } };    // "ready" may come more than once
      if (Ext.available()) once(); else Ext.on("ready", once);
    } else if (fromLink) {
      const go = () => openSearch(fromLink, true);
      if (Ext.available()) go(); else Ext.on("ready", go);
    } else showTab(["search", "quick", "ao3", "ffnet", "saved", "taste"].includes(tab) ? tab : "search");
  })().catch(e => toast(t("err.load", { e: e.message })));
})();
