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

  const storyRef = Ext.storyRef;

  /** The offer line under the search field (no request yet). */
  function offer() {
    const text = q.value.trim();
    if (showing !== null && text === showing) return;           // the results for this text are on screen
    showing = null;
    if (text.length < 2) { box.hidden = true; return box.replaceChildren(); }
    const ref = storyRef(text);
    const site = ref && (ref.site === "ao3" ? "AO3" : "FF.net");
    box.hidden = false;
    box.replaceChildren(h("div", { class: "on-offer" },
      h("button", { type: "button", class: "btn small", onclick: () => search() },
        ref ? t(Ext.available() ? "on.openRef" : "on.wish", { site, sid: ref.sid }) : t("on.offer", { q: text })),
      h("span", { class: "muted small" }, t("on.enter"))));
  }

  async function search(pages = 1) {
    const text = q.value.trim();
    if (text.length < 2) return;
    const ref = storyRef(text);
    if (ref && !Ext.available()) return wish(text);        // phone: no extension here → a PC/Mac fetches it later
    if (ref) return void open(PreviewCard.readUrl(ref), "_blank", "noopener");
    const my = ++seq;
    showing = text;
    box.hidden = false;
    box.replaceChildren(h("div", { class: "on-panel" }, h("p", { class: "muted small" }, h("span", { class: "spin" }), " ", t("on.searching", { q: text }))));
    if (!(await Ext.whenReady())) { if (my === seq) panel(text, null, t("pv.noExt")); return; }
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

  function card(it, hiddenWhy) {
    const get = PreviewCard.downloadButton(it);
    return PreviewCard.render(it, { kind: "missing", action: get,
      extra: hiddenWhy ? h("div", { class: "muted small dc-why" }, "⊘ " + hiddenWhy) : null });
  }

  /** "To fetch later" (network mode on a phone): the server keeps the link, an extension downloads it. */
  async function wish(url) {
    try {
      const r = await api("POST", "/api/wishlist", { url, source: "search" });
      toast(r.saved_id ? t("add.have") : r.added ? t("add.ok") : t("add.already"));
      q.value = ""; q.dispatchEvent(new Event("input"));
    } catch (e) { toast(t("err.generic", { e: e.message })); }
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
