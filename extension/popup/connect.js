"use strict";
/**
 * "Connect to a server": the address of a Fanshelf on another computer (home server, network mode).
 * 1. ask the browser for access to that address (optional host permission – needs a click on a page, hence a tab)
 * 2. background.setRemote: registers pair.js there
 * 3. open the library there: after logging in, pair.js connects the extension (token from the page)
 */
const $ = id => document.getElementById(id);
(async () => {
  const s = await FanshelfMsg.send({ type: "popup" });
  const t = FanshelfI18n.make(s.lang);
  document.documentElement.lang = t.lang;
  for (const [id, key] of [["title", "c.title"], ["intro", "c.intro"], ["label", "c.label"], ["go", "c.go"], ["local", "c.local"]]) $(id).textContent = t(key);
  if (s.server) $("current").textContent = t("c.current", { server: s.server.replace(/^https?:\/\//, "") });
  $("addr").value = s.server && !/127\.0\.0\.1|localhost/.test(s.server) ? s.server : "";
  const say = (text, err = false) => { $("msg").textContent = text; $("msg").className = "msg" + (err ? " err" : ""); };

  function normalize(v) {
    v = v.trim();
    if (!/^https?:\/\//i.test(v)) v = "http://" + v;
    try {
      const u = new URL(v);
      if (!u.hostname) return null;
      if (!u.port && u.protocol === "http:" && /^[\d.]+$/.test(u.hostname)) u.port = "7341";   // bare IP → Fanshelf's port
      return u.origin;
    } catch { return null; }
  }

  async function connect(origin) {
    try {
      await FanshelfMsg.send({ type: "setRemote", origin });
    } catch (e) { return say(t("c.denied"), true); }
    browser.tabs.create({ url: origin + "/" });
    say(/127\.0\.0\.1|localhost/.test(origin) ? t("c.doneLocal") : t("c.done"));
  }

  $("form").addEventListener("submit", async e => {
    e.preventDefault();
    const origin = normalize($("addr").value);
    if (!origin) return say(t("c.bad"), true);
    say(t("c.perm"));
    // must be called right in the click handler (user gesture); no port in the pattern – Firefox ignores such patterns
    const ok = await browser.permissions.request({ origins: [new URL(origin).protocol + "//" + new URL(origin).hostname + "/*"] }).catch(() => false);
    if (!ok) return say(t("c.denied"), true);
    try {
      const r = await fetch(origin + "/api/health");
      const d = await r.json();
      if (d.app !== "fanshelf") throw new Error("no fanshelf");
    } catch { return say(t("c.unreachable"), true); }
    connect(origin);
  });
  $("local").addEventListener("click", () => connect("http://127.0.0.1:7341"));
})();
