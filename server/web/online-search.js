"use strict";
/**
 * Library search → also on the web: whatever you type filters the library as before; below the search field
 * a line offers "Search 'x' on AO3 + FF.net". Enter (or a click) asks both sites at once through the extension
 * (AO3's search box: title, author, tags, summary; FF.net's keyword search) and shows the stories you don't have
 * yet above your own – each with 📖 Read (without saving) and Download. Your exclusions apply; what they hide
 * is folded away. A pasted story link or "ao3:123" / "ffn:123" opens that story in the reader.
 *
 * Nothing is sent to AO3/FF.net while typing – only on Enter or the click.
 * Server: /api/discover/plan (spec {site: "ao3", mode: "search", query} / {site: "ffnet", mode: "search", keywords})
 * and /api/discover/filter; extension: "discover", "enqueue".
 */
(() => {
  const { api, h, toast } = FS;
  const box = document.getElementById("online-box"), q = document.getElementById("q");
  if (!box || !q || FS.readonly) return;
  let seq = 0, showing = null;                // showing: the text the results on screen belong to

  /** A story link or ID → {site, sid}: AO3 works/…, FF.net s/… (also m.fanfiction.net), "ao3:123", "ffn:123". */
  function storyRef(text) {
    const s = text.trim();
    let m = s.match(/archiveofourown\.org\/(?:collections\/[^/]+\/)?works\/(\d+)/i) || s.match(/^ao3[:\s#]*(\d+)$/i);
    if (m) return { site: "ao3", sid: m[1] };
    m = s.match(/fanfiction\.net\/s\/(\d+)/i) || s.match(/^(?:ffn|ff\.net|ffnet)[:\s#]*(\d+)$/i);
    if (m) return { site: "ffnet", sid: m[1] };
    return null;
  }

  /** The offer line under the search field (no request yet). */
  function offer() {
    const text = q.value.trim();
    if (showing !== null && text === showing) return;           // the results for this text are on screen
    showing = null;
    if (text.length < 2) { box.hidden = true; return box.replaceChildren(); }
    const ref = storyRef(text);
    box.hidden = false;
    box.replaceChildren(h("div", { class: "on-offer" },
      h("button", { type: "button", class: "btn small", onclick: () => search() },
        ref ? t("on.openRef", { site: ref.site === "ao3" ? "AO3" : "FF.net", sid: ref.sid }) : t("on.offer", { q: text })),
      h("span", { class: "muted small" }, t("on.enter"))));
  }

  /** Wait a moment for the extension (it announces itself shortly after the page loads). */
  function extensionReady() {
    if (Ext.available()) return Promise.resolve(true);
    return new Promise(resolve => {
      const tm = setTimeout(() => resolve(Ext.available()), 10000);
      Ext.on("ready", () => { clearTimeout(tm); resolve(true); });
    });
  }

  async function search(pages = 1) {
    const text = q.value.trim();
    if (text.length < 2) return;
    const ref = storyRef(text);
    if (ref) return void open(PreviewCard.readUrl(ref), "_blank", "noopener");
    const my = ++seq;
    showing = text;
    box.hidden = false;
    box.replaceChildren(h("div", { class: "on-panel" }, h("p", { class: "muted small" }, h("span", { class: "spin" }), " ", t("on.searching", { q: text }))));
    if (!(await extensionReady())) { if (my === seq) panel(text, null, t("pv.noExt")); return; }
    try {
      const specs = [{ site: "ao3", mode: "search", query: text, pages }, { site: "ffnet", mode: "search", keywords: text, pages }];
      const plan = await api("POST", "/api/discover/plan", { specs });
      const res = await Ext.call({ type: "discover", requests: plan.requests }, 5 * 60 * 1000);
      const f = await api("POST", "/api/discover/filter", { items: res.items });
      if (my !== seq) return;                  // a newer search started meanwhile
      panel(text, { items: res.items, errors: res.errors || [], filter: f, pages });
    } catch (e) {
      if (my === seq) panel(text, null, t("err.generic", { e: e.message }));
    }
  }

  const pick = ({ site, sid, title, author, fandoms, chapters }) => ({ site, sid, title, author, fandoms, chapters });
  function card(it, hiddenWhy) {
    const get = h("button", { class: "btn small primary", onclick: async () => {
      get.disabled = true;
      try { await Ext.call({ type: "enqueue", source: "bulk", items: [pick(it)] }); get.textContent = t("dc.queued"); }
      catch (e) { get.disabled = false; toast(t("err.generic", { e: e.message })); }
    } }, t("au.get"));
    return PreviewCard.render(it, { kind: "missing", action: get,
      extra: hiddenWhy ? h("div", { class: "muted small dc-why" }, "⊘ " + hiddenWhy) : null });
  }

  /** Results: each site's best first (AO3 1, FF.net 1, AO3 2 …), without what you have; hidden ones folded. */
  function panel(text, data, error) {
    const close = h("button", { class: "btn small ghost", title: t("on.close"), "aria-label": t("on.close"),
                                onclick: () => { seq++; showing = q.value.trim(); box.hidden = true; } }, "✕");
    const out = h("div", { class: "on-panel" });
    if (!data) {
      out.append(h("div", { class: "on-head" }, h("h3", {}, t("on.title", { q: text })), close), h("p", { class: "err" }, error));
      return box.replaceChildren(out);
    }
    const byKey = new Map(data.filter.items.map(r => [r.key, r]));
    const rank = {};
    const rows = data.items.map(it => ({ it, n: (rank[it.site] = (rank[it.site] || 0) + 1), r: byKey.get(`${it.site}:${it.sid}`) }))
      .filter(x => x.r && !x.r.have)
      .sort((a, b) => a.n - b.n || (a.it.site === "ao3" ? -1 : 1));
    const fresh = rows.filter(x => !x.r.hidden.length), hidden = rows.filter(x => x.r.hidden.length);
    const why = r => r.hidden.map(([code, d]) => t("dc.why." + code, { d })).join(" · ");
    const errs = data.errors.map(e => (e.site === "ffnet" ? "FF.net" : "AO3") + ": " +
      (e.error === "cloudflare" ? t("pv.err.cloudflare") : e.error === "rate_limit" ? t("pv.err.rate_limit") : e.message || e.error));
    const more = data.pages < 5 && data.filter.counts.total >= 15
      ? h("button", { class: "btn small", onclick: () => search(data.pages + 1) }, t("on.more")) : null;
    out.append(
      h("div", { class: "on-head" }, h("h3", {}, t("on.title", { q: text })),
        h("span", { class: "muted small" }, t("on.summary", { n: fresh.length, have: data.filter.counts.have, hidden: hidden.length })),
        more, close),
      ...errs.map(e => h("p", { class: "err small" }, e)),
      fresh.length ? h("ul", { class: "online-list" }, ...fresh.map(x => card(x.it)))
        : h("p", { class: "muted" }, data.filter.counts.have ? t("on.onlyHave") : t("on.none")),
      hidden.length ? h("details", {}, h("summary", { class: "muted small" }, t("on.hidden", { n: hidden.length })),
        h("ul", { class: "online-list" }, ...hidden.map(x => card(x.it, why(x.r))))) : "");
    box.replaceChildren(out);
  }

  q.addEventListener("input", offer);
  q.addEventListener("search", offer);                  // the ✕ in the search field
  q.addEventListener("keydown", e => { if (e.key === "Enter") search(); });
  offer();                                              // a remembered search text from last time
})();
