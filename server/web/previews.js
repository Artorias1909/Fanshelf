"use strict";
/**
 * Library: the 🌐 online-search button next to the search field, and the row "Read, not saved" – stories opened in the reader without saving them (previews, see
 * core/db_preview.py). Continue reading, save (through the extension's queue) or forget them.
 * Hidden when there are none (and on the home network).
 */
(() => {
  const { api, h, toast, SITE } = FS;
  // 🌐 next to the search field: the same words as an online search on AO3 + FF.net (Discover → Search)
  const online = document.getElementById("q-online"), q = document.getElementById("q");
  if (online && q) {
    const sync = () => { online.href = q.value.trim() ? `/discover?q=${encodeURIComponent(q.value.trim())}` : "/discover"; };
    q.addEventListener("input", sync);
    sync();
  }

  const box = document.getElementById("preview-row");
  if (!box || FS.readonly) return;

  async function render() {
    let list = [];
    try { list = await api("GET", "/api/previews"); } catch { /* older server */ }
    box.hidden = !list.length;
    if (!list.length) return box.replaceChildren();
    box.replaceChildren(h("h3", {}, t("pv.rowTitle", { n: list.length })),
      h("ul", { class: "pv-list" }, ...list.map(item)));
  }

  function item(p) {
    const href = `/read?site=${p.site}&sid=${p.sid}&ch=${(p.progress_chapter || 0) + 1}`;
    const save = h("button", { class: "btn small primary", onclick: async () => {
      save.disabled = true;
      try {
        await Ext.call({ type: "enqueue", source: "button", items: [{ site: p.site, sid: p.sid, title: p.title, author: p.author, fandoms: p.fandoms }] });
        save.textContent = t("dc.queued");
      } catch (e) { save.disabled = false; toast(Ext.available() ? t("err.generic", { e: e.message }) : t("pv.noExt")); }
    } }, t("pv.save"));
    const forget = h("button", { class: "btn small ghost", title: t("pv.forget"), "aria-label": t("pv.forget"), onclick: async () => {
      await api("DELETE", `/api/previews/${p.site}/${p.sid}`).catch(() => {});
      render();
    } }, "✕");
    return h("li", { class: "pv-item" },
      h("a", { class: "pv-title", href, title: p.title }, p.title || `#${p.sid}`),
      h("div", { class: "muted small" }, [SITE[p.site], p.author,
        t("pv.where", { n: (p.progress_chapter || 0) + 1, total: p.chapter_count || "?" })].filter(Boolean).join(" · ")),
      h("div", { class: "pv-acts" }, h("a", { class: "btn small", href }, t("pv.continue")), save, forget));
  }

  // a saved preview disappears from the list (the server removes it when the story is stored)
  if (typeof Ext !== "undefined") Ext.on("queue", d => {
    const done = ((d && d.state && d.state.jobs) || []).some(j => j.status === "done");
    if (done && !box.hidden) render();
  });
  render();
})();
