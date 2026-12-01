"use strict";
/**
 * Library in network mode (home server) – see core/db_remote.py:
 * - row "To fetch later": links sent from a phone (/add) that a PC/Mac extension downloads when it is online
 * - settings → "Server & devices": the extensions that reported in, how to send links from the iPhone, "Log out"
 * On 127.0.0.1 (no network mode) the row still shows links that were sent, the server section stays hidden.
 */
(() => {
  const { api, h, toast, SITE } = FS;
  const $ = id => document.getElementById(id);
  if (FS.readonly) return;

  // ---------- "to fetch later" ----------
  const row = $("wish-row");
  async function renderWishlist() {
    let list = [];
    try { list = await api("GET", "/api/wishlist"); } catch { /* older server */ }
    if (typeof document === "undefined" || !row.isConnected) return;
    row.hidden = !list.length;
    if (!list.length) return row.replaceChildren();
    row.replaceChildren(h("h3", {}, t("wl.title", { n: list.length })),
      h("p", { class: "muted small wl-hint" }, Ext.available() ? t("wl.hintExt") : t("wl.hint")),
      h("ul", { class: "pv-list" }, ...list.map(w => h("li", { class: "pv-item" },
        h("a", { class: "pv-title", href: `/read?site=${w.site}&sid=${w.sid}`, title: w.title || w.url }, w.title || `${SITE[w.site]} #${w.sid}`),
        h("div", { class: "muted small" }, [SITE[w.site], FS.ago(w.added_at)].join(" · ")),
        w.last_error ? h("div", { class: "err small" }, t("wl.failed", { n: w.tries, e: w.last_error })) : null,
        h("div", { class: "pv-acts" },
          h("button", { class: "btn small ghost", title: t("wl.remove"), "aria-label": t("wl.remove"), onclick: async () => {
            await api("DELETE", `/api/wishlist/${w.site}/${w.sid}`).catch(() => {}); renderWishlist();
          } }, "✕"))))));
  }
  renderWishlist();
  if (typeof Ext !== "undefined") Ext.on("queue", d => {
    if (((d && d.state && d.state.jobs) || []).some(j => j.status === "done") && !row.hidden) renderWishlist();
  });

  // ---------- settings: server & devices ----------
  if (!FS.network) return;
  $("set-server").hidden = false;
  $("srv-logout").addEventListener("click", FS.logout);
  async function renderDevices() {
    let res = { devices: [] };
    try { res = await api("GET", "/api/devices"); } catch { return; }
    $("srv-devices").replaceChildren(...(res.devices.length ? res.devices.map(d => h("li", {},
      h("b", {}, d.name || t("srv.unknown")), " ", h("span", { class: "muted small" }, t("srv.seen", { ago: FS.ago(d.seen), v: d.version || "?" })),
      h("button", { type: "button", class: "btn small ghost", title: t("srv.forget"), "aria-label": t("srv.forget"), onclick: async () => {
        await api("DELETE", `/api/devices/${d.id}`).catch(e => toast(e.message)); renderDevices();
      } }, "✕"))) : [h("li", { class: "muted small" }, t("srv.none"))]));
  }
  $("settings-btn").addEventListener("click", renderDevices);
})();
