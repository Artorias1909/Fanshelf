"use strict";
/**
 * /add?url=<story link>: "to fetch later" – for the phone (no extension there). The link goes onto the server's
 * list; an extension on a PC/Mac downloads it when it is online. Opened from a bookmarklet, an iOS shortcut or
 * by hand (form). Also offers to read it right away when the story is saved already.
 */
(() => {
  const { api } = FS;
  const $ = id => document.getElementById(id);
  applyI18n();
  $("add-bookmarklet").textContent = `javascript:location.href='${location.origin}/add?url='+encodeURIComponent(location.href)`;
  const state = (text, cls = "") => { $("add-state").textContent = text; $("add-state").className = "add-state " + cls; };

  async function add(url) {
    state(t("add.busy"));
    try {
      const r = await api("POST", "/api/wishlist", { url, source: "add" });
      if (r.saved_id) {
        state(t("add.have"), "ok");
        $("add-read").href = `/read?id=${r.saved_id}`;
        $("add-read").hidden = false;
      } else {
        state(r.added ? t("add.ok") : t("add.already"), "ok");
      }
    } catch (e) {
      state(e.code === "bad_story_link" ? t("add.bad") : t("err.generic", { e: e.message }), "err");
      $("add-form").hidden = false;
    }
  }
  const url = new URLSearchParams(location.search).get("url");
  if (url) add(url);
  else { $("add-form").hidden = false; state(t("add.intro")); }
  $("add-form").addEventListener("submit", e => { e.preventDefault(); $("add-form").hidden = true; add($("add-url").value); });
})();
