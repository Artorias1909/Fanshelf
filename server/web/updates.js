"use strict";
/**
 * Library: notices about new versions (server: GET /api/update, see core/updates.py).
 * - once: what the daily update check does, with "Got it" / "Switch off"
 * - a newer Fanshelf release: version, "What's new", how to update (git pull or download), "Later"
 * - a newer extension in that release than the one connected (asks the extension for its version)
 * - settings dialog: "Check now" with the last result
 */
(() => {
  const { api, h, toast } = FS;
  const bar = document.getElementById("update-bar");
  if (!bar || FS.readonly) return;
  let st = null;

  function notice(cls, ...children) {
    return h("div", { class: "new-banner upd-banner " + cls }, ...children);
  }

  async function extVersion() {
    if (typeof Ext === "undefined") return null;
    if (!Ext.available()) await new Promise(r => { const tm = setTimeout(r, 10000); Ext.on("ready", () => { clearTimeout(tm); r(); }); });
    if (!Ext.available()) return null;
    try { return (await Ext.call({ type: "status" }, 10000)).version || null; } catch { return null; }
  }
  const newer = (a, b) => {
    const x = String(a || "").split(".").map(Number), y = String(b || "").split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };

  async function render() {
    try { st = await api("GET", "/api/update"); } catch { return; }      // older server
    if (typeof document === "undefined" || !bar.isConnected) return;     // the page was closed meanwhile
    const out = [];
    if (!st.notice_ack && st.enabled) {
      const ack = async enabled => { st = await api("POST", "/api/update/notice", { enabled }); render(); if (!enabled) toast(t("up.offToast")); };
      out.push(notice("upd-info", h("span", {}, t("up.notice")),
        h("button", { class: "btn small", onclick: () => ack(true) }, t("up.ok")),
        h("button", { class: "btn small ghost", onclick: () => ack(false) }, t("up.off"))));
    }
    if (st.enabled && st.newer && st.latest !== st.dismissed) {
      const how = st.install === "git" ? t("up.howGit") : t("up.howFolder");
      out.push(notice("upd-new", h("span", {}, h("b", {}, t("up.new", { v: st.latest })), " ", t("up.have", { v: st.current }), " · ", how),
        st.url ? h("a", { class: "btn small", href: st.url, target: "_blank", rel: "noopener" }, t("up.whatsNew")) : null,
        h("button", { class: "btn small ghost", onclick: async () => {
          await api("POST", "/api/update/dismiss", { version: st.latest }).catch(() => {}); render();
        } }, t("up.later"))));
    }
    bar.replaceChildren(...out);
    bar.hidden = !out.length;
    settingsInfo();
    if (st.enabled && st.ext_latest && st.ext_latest !== st.ext_dismissed) {
      const have = await extVersion();
      if (typeof document === "undefined" || !bar.isConnected) return;
      if (have && newer(st.ext_latest, have)) {
        bar.append(notice("upd-ext", h("span", {}, h("b", {}, t("up.extNew", { v: st.ext_latest })), " ", t("up.have", { v: have }), " · ", t("up.extHow")),
          h("button", { class: "btn small ghost", onclick: async () => {
            await api("POST", "/api/update/dismiss", { version: st.ext_latest, part: "extension" }).catch(() => {}); render();
          } }, t("up.later"))));
        bar.hidden = false;
      }
    }
  }

  // ---------- settings dialog: last check + "Check now" ----------
  const info = document.getElementById("update-info");
  function settingsInfo() {
    if (!info || !st) return;
    const line = st.error && st.error !== "disabled" ? t("up.err", { e: st.error })
      : !st.checked_at ? t("up.never")
      : st.newer ? t("up.newShort", { v: st.latest, ago: FS.ago(st.checked_at) })
      : t("up.upToDate", { v: st.current, ago: FS.ago(st.checked_at) });
    info.replaceChildren(h("span", { class: "muted small" }, line),
      h("button", { type: "button", class: "btn small", onclick: async e => {
        e.target.disabled = true;
        try { await api("POST", "/api/update/check"); await render(); } catch (err) { toast(t("err.generic", { e: err.message })); }
        e.target.disabled = false;
      } }, t("up.checkNow")));
  }

  render();
})();
