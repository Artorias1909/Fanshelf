"use strict";
const $ = id => document.getElementById(id);
const SITE = { ao3: "AO3", ffnet: "FanFiction.net" };

/** Build the popup: connection, crawler state, queue and "Check now". */
async function render() {
  const s = await FanshelfMsg.send({ type: "popup" });
  const t = FanshelfI18n.make(s.lang);
  document.documentElement.lang = t.lang;
  $("check").textContent = t("p.checkNow");
  $("lib").textContent = t("p.openLib");
  $("server").textContent = t("p.server");
  // question: the extension wants to connect to a different Fanshelf server
  $("pair").hidden = !s.pendingPair;
  if (s.pendingPair) {
    $("pairtext").textContent = t("p.pairAsk", { server: s.pendingPair.server.replace(/^https?:\/\//, ""), old: (s.server || "").replace(/^https?:\/\//, "") });
    $("pairyes").textContent = t("p.pairYes");
    $("pairno").textContent = t("p.pairNo");
  }
  $("conn").textContent = s.connected ? t("p.connected", { server: s.server.replace(/^https?:\/\//, "") }) : t("p.notConnected");
  $("conn").className = s.connected ? "ok" : "off";
  if (s.connected && s.serverOld) { $("conn").textContent = t("p.serverOld", { v: s.serverVersion || "?" }); $("conn").className = "off"; }
  $("howto").hidden = s.connected;
  $("howto").textContent = t("p.howto");
  $("crawl").hidden = !s.connected;
  $("check").disabled = !s.connected || s.running;
  $("lib").disabled = !s.server;
  if (!s.connected) return;

  const rep = (s.status && s.status.report) || s.lastReport;
  if (s.running && s.progress) {
    $("last").textContent = t("p.running", s.progress);
    $("stats").textContent = s.progress.current || "";
  } else if (rep && rep.finished) {
    $("last").textContent = t("p.lastRun", { ago: t.ago(rep.finished) });
    $("stats").textContent = t("p.stats", { checked: rep.checked || 0, updated: rep.updated || 0, errors: rep.errors || 0 });
  } else {
    $("last").textContent = t("p.never"); $("stats").textContent = "";
  }
  const extra = [];
  if (s.settings && !s.settings.crawl_enabled) extra.push(t("p.crawlOff"));
  if (s.status && s.status.due) extra.push(t("p.due", { n: s.status.due }));
  for (const [site, until] of Object.entries(s.pausedUntil || {})) {
    if (until > Date.now()) extra.push(t("p.paused", { site: SITE[site] || site,
      time: new Date(until).toLocaleTimeString(t.lang, { hour: "2-digit", minute: "2-digit" }) }));
  }
  $("extra").textContent = extra.join(" · ");

  const q = s.queue || { jobs: [], running: 0, queued: 0 };
  $("queue").hidden = !(q.running || q.queued);
  if (q.running || q.queued) {
    $("qhead").textContent = t("p.queue", { running: q.running, queued: q.queued });
    const items = q.jobs.filter(j => j.status === "running" || j.status === "queued").slice(0, 6).map(j => {
      const li = document.createElement("li");
      li.className = j.status;
      const p = j.progress;
      li.textContent = (j.title || "#" + j.sid) + (j.status === "running" && p && p.step === "chapter" ? ` (${p.n}/${p.total})` : "");
      return li;
    });
    $("qlist").replaceChildren(...items);
  }
}

$("pairyes").onclick = async () => { await FanshelfMsg.send({ type: "pairConfirm", accept: true }); render(); };
$("pairno").onclick = async () => { await FanshelfMsg.send({ type: "pairConfirm", accept: false }); render(); };
$("check").onclick = async () => { await FanshelfMsg.send({ type: "crawlNow" }); setTimeout(render, 400); };
$("lib").onclick = async () => {
  const s = await FanshelfMsg.send({ type: "popup" });
  if (s.server) browser.tabs.create({ url: s.server + "/" });
  window.close();
};
$("server").onclick = e => {
  e.preventDefault();
  browser.tabs.create({ url: browser.runtime.getURL("popup/connect.html") });
  window.close();
};
render();
setInterval(render, 2000);
