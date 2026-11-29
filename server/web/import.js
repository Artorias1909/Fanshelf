"use strict";
/**
 * Import page (/import): take over your own lists from AO3 and FF.net.
 *
 * Sources (loaded through the extension with your login, Ext.call importSource):
 *   ao3-history    AO3 history (/users/NAME/readings)       → reading state, "last opened"
 *   ao3-later      AO3 "Marked for Later"                   → shelf
 *   ffn-favorites  FF.net favorites                         → favorite
 *   ffn-follows    FF.net follows                           → shelf
 * Flow: load the list → match with the library (POST /api/lookup/bulk) → "Apply"
 * (POST /api/import/apply) → optionally queue missing stories for download (Ext.call enqueue).
 * The reading state is never downgraded (read stays read).
 */
(() => {
  const { api, h, fmtNum, toast } = FS;
  const box = document.getElementById("im-sources");
  /** Sources with presets. */
  const SOURCES = [
    { id: "ao3-history", site: "ao3", state: "reading", favorite: false, shelf: "", visited: true },
    { id: "ao3-later", site: "ao3", state: "", favorite: false, shelf: () => t("im.shelfLater") },
    { id: "ffn-favorites", site: "ffnet", state: "", favorite: true, shelf: "" },
    { id: "ffn-follows", site: "ffnet", state: "", favorite: false, shelf: () => t("im.shelfFollows") },
  ];
  const results = {};                    // source → {items, have: Set("site:sid"), user}

  /** One source as a card with options, loading, result and apply. */
  function sourceCard(src) {
    const status = h("div", { class: "im-status muted small" });
    const result = h("div", { class: "im-result" });
    const state = h("select", {}, ...["", "reading", "read"].map(v => h("option", { value: v, selected: v === src.state }, v ? t("read." + v) : t("im.stateKeep"))));
    const fav = h("input", { type: "checkbox", checked: src.favorite });
    const shelf = h("input", { type: "text", maxlength: "80", value: typeof src.shelf === "function" ? src.shelf() : src.shelf, placeholder: t("im.shelfPh") });
    const enqueue = h("input", { type: "checkbox" });
    const loadBtn = h("button", { class: "btn primary", onclick: () => load() }, t("im.load"));
    const applyBtn = h("button", { class: "btn primary", hidden: true, onclick: () => apply() }, t("im.apply"));

    async function load() {
      loadBtn.disabled = true; applyBtn.hidden = true; result.replaceChildren();
      status.replaceChildren(h("span", { class: "spin" }), " ", t("im.loading"));
      const off = onProgress(src.id, p => status.replaceChildren(h("span", { class: "spin" }), " ", t("im.progress", { page: p.page, found: p.found })));
      try {
        const res = await Ext.call({ type: "importSource", source: src.id }, 30 * 60 * 1000);
        if (res.error) {
          status.replaceChildren(h("span", { class: "err" }, res.error === "login" ? t("im.login", { site: src.site === "ao3" ? "AO3" : "FanFiction.net" })
            : res.error === "cloudflare" ? t("au.errCf", { site: "FanFiction.net" }) : t("err.generic", { e: res.message || res.error })));
          return;
        }
        const found = res.items.length ? (await api("POST", "/api/lookup/bulk", { items: res.items.map(({ site, sid }) => ({ site, sid })) })).found : {};
        results[src.id] = { items: res.items, have: new Set(Object.keys(found)), user: res.user };
        renderResult();
      } catch (e) {
        status.replaceChildren(h("span", { class: "err" }, t("err.generic", { e: e.message })));
      } finally { off(); loadBtn.disabled = false; }
    }

    function renderResult() {
      const r = results[src.id];
      const missing = r.items.filter(it => !r.have.has(`${it.site}:${it.sid}`));
      status.replaceChildren(t("im.summary", { n: fmtNum(r.items.length), have: fmtNum(r.items.length - missing.length), missing: fmtNum(missing.length) })
        + (r.user ? " · " + t("im.user", { user: r.user }) : ""));
      enqueue.parentElement.lastChild.textContent = " " + t("im.enqueue", { n: missing.length });
      enqueue.disabled = !missing.length;
      applyBtn.hidden = !r.items.length;
      result.replaceChildren(missing.length ? h("details", {}, h("summary", {}, t("im.missingList", { n: missing.length })),
        h("ul", { class: "im-missing" }, ...missing.slice(0, 200).map(it => h("li", {}, it.title || `#${it.sid}`,
          it.author ? h("span", { class: "muted small" }, " · " + it.author) : null)),
          missing.length > 200 ? h("li", { class: "muted small" }, "…") : null)) : null);
    }

    async function apply() {
      const r = results[src.id];
      applyBtn.disabled = true;
      try {
        const res = await api("POST", "/api/import/apply", {
          items: r.items.map(it => ({ site: it.site, sid: it.sid, last_visited: src.visited ? it.last_visited : null })),
          read_state: state.value || null, favorite: fav.checked, shelf: shelf.value.trim() || null });
        let msg = t("im.applied", { matched: res.matched, changed: res.changed });
        if (enqueue.checked) {
          const missing = r.items.filter(it => !r.have.has(`${it.site}:${it.sid}`))
            .map(({ site, sid, title, author, fandoms, chapters }) => ({ site, sid, title, author, fandoms, chapters }));
          const q = await Ext.call({ type: "enqueue", source: "bulk", bulk: true, items: missing });
          msg += " " + t("im.queued", { n: q.added });
        }
        status.replaceChildren(h("span", { class: "ok" }, msg));
        toast(msg);
      } catch (e) { toast(t("err.generic", { e: e.message })); }
      finally { applyBtn.disabled = false; }
    }

    return h("section", { class: "st-card im-card" },
      h("h3", {}, h("span", { class: `qtag site-${src.site}` }, src.site === "ao3" ? "AO3" : "FFN"), " ", t(`im.${src.id}`)),
      h("p", { class: "muted small" }, t(`im.${src.id}.desc`)),
      h("div", { class: "im-opts" },
        h("label", { class: "field" }, h("span", {}, t("im.state")), state),
        h("label", { class: "chk" }, fav, " " + t("im.favorite")),
        h("label", { class: "field" }, h("span", {}, t("im.shelf")), shelf),
        h("label", { class: "chk" }, enqueue, " " + t("im.enqueue", { n: "–" }))),
      h("div", { class: "im-actions" }, loadBtn, applyBtn), status, result);
  }

  /** Subscribe to a source's progress → function to unsubscribe. */
  const listeners = new Map();
  Ext.on("scanProgress", p => { const fn = listeners.get(p.key); if (fn) fn(p); });
  function onProgress(key, fn) { listeners.set(key, fn); return () => listeners.delete(key); }

  box.replaceChildren(...SOURCES.map(sourceCard));
  // it doesn't work without the extension – show a notice as soon as it's clear none answers
  setTimeout(() => { if (!Ext.available()) document.getElementById("im-noext").hidden = false; }, 1500);
  Ext.on("ready", () => (document.getElementById("im-noext").hidden = true));
})();
