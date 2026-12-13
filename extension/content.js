"use strict";
// Fanshelf widget on AO3 and FanFiction.net:
//  - story pages: save button with live state from the download queue
//  - author/series pages: queue everything at once
//  - everywhere: collapsible queue; also the proxy for background downloads
(function () {
  const P = window.FanshelfParsers;
  const story = P.detect(location);       // a single story?
  const list = story ? null : P.detectList(location);   // author or series page?
  const SITE = { ao3: "AO3", ffnet: "FanFiction.net" };

  // make requests "as the page" (same origin, cookies, Cloudflare clearance)
  const pageFetch = (typeof content !== "undefined" && content.fetch) ? content.fetch.bind(content) : fetch.bind(window);
  const send = msg => FanshelfMsg.send(msg);

  let t = FanshelfI18n.make("de");
  let ui = null, hidden = false, server = null;
  let qstate = { jobs: [], queued: 0, running: 0 }, queueOpen = false;
  let lookupInfo = null, lastMsg = "", holdUntil = 0, serverOld = null;
  const shownDone = new Set(), dismissedErr = new Set();
  const bulk = { phase: "idle", toAdd: [], all: [], fandom: "", msg: "" };

  // ---------------------------------------------------------------- messages from the background
  FanshelfMsg.listen(msg => {
    if (!msg) return undefined;
    if (msg.type === "proxyFetch") {
      if (new URL(msg.url).origin !== location.origin) return null;
      return pageFetch(msg.url, { credentials: "include" })
        .then(async r => ({ status: r.status, body: await r.text(), retryAfter: r.headers.get("Retry-After") }))
        .catch(() => null);
    }
    if (msg.type === "queue") { qstate = msg.state; onQueue(); }
    if (msg.type === "lang" && msg.lang !== t.lang) { t = FanshelfI18n.make(msg.lang); rerenderAll(); }
    return undefined;
  });

  // ---------------------------------------------------------------- queue
  const activeJobs = () => qstate.jobs.filter(j => j.status === "queued" || j.status === "running");
  const handlers = {
    remove: id => send({ type: "queueRemove", id }),
    block: id => send({ type: "queueBlock", id }),
    clearAll: () => send({ type: "queueClearAll" }),
    retry: id => send({ type: "queueRetry", id }),
    clear: () => send({ type: "queueClear" }),
    cancel: () => send({ type: "queueCancel" }),
    open: id => window.open(`${server}/read?id=${id}`, "_blank", "noopener"),
    toggle: open => { queueOpen = open; browser.storage.local.set({ queueOpen: open }); },
  };

  /** Create the widget when first needed (on pages without a story only once downloads are running). */
  function ensureUi() {
    if (ui || hidden) return !!ui;
    ui = FanshelfButton.create({ onClick: onMainClick, onHide: () => { hidden = true; ui = null; } });
    ui.setTexts({ open: t("btn.open"), hide: t("btn.hide") });
    ui.showMain(!!(story || list));
    return true;
  }

  /** New queue state → switch the widget accordingly. */
  function onQueue() {
    const relevant = story || list || activeJobs().length > 0;
    if (!relevant && !ui) return;
    if (!server || !ensureUi()) return;
    ui.setQueue(qstate, t, handlers, queueOpen);
    if (story) renderStory();
  }

  // ---------------------------------------------------------------- story page
  const pageUrl = () => story.site === "ao3" ? `${location.origin}/works/${story.sid}` : `${location.origin}/s/${story.sid}/1/`;
  const link = id => send({ type: "alias", id, site: story.site, sid: story.sid, url: pageUrl() });
  const myJob = () => {
    const mine = qstate.jobs.filter(j => j.site === story.site && j.sid === story.sid);
    return mine.find(j => j.status === "running" || j.status === "queued") ||
           mine.sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))[0] || null;
  };

  /** Relabel everything after a language change */
  function rerenderAll() {
    if (!ui) return;
    ui.setTexts({ open: t("btn.open"), hide: t("btn.hide") });
    ui.setQueue(qstate, t, handlers, queueOpen);
    if (serverOld) return showServerOld();
    if (story) { holdUntil = 0; renderStory(); }
    if (list && bulk.phase === "idle") renderBulkIdle();
  }

  /** Notice that the Fanshelf server is older than this extension expects. */
  function showServerOld() {
    ui.setAction(null);
    ui.error(t("btn.serverOld"), t("err.server_old", { v: serverOld.v || "?", min: serverOld.min }));
  }

  /** Error kind from parsers.js (FetchError.kind) → understandable text. */
  function errorText(kind, fallback) {
    if (/Unbekannter Pfad|Unknown path/i.test(fallback || "")) return t("err.server_old", { v: "?", min: "2.5.0" });
    if (kind && t(`err.${kind}`) !== `err.${kind}`) return t(`err.${kind}`);
    return fallback || t("err.error");
  }

  /** Ask the server whether/how the story is saved (incl. crosspost matching). */
  async function refreshLookup(depth = 0, render = true) {
    const meta = P.pageMeta(document, story.site);
    lookupInfo = { meta, info: await send({ type: "lookup", site: story.site, sid: story.sid, meta }) };
    const m = lookupInfo.info.match;
    if (!lookupInfo.info.exists && m && m.type === "strong" && depth === 0) {
      await link(m.id);   // same title + author on the other site → link automatically
      return refreshLookup(1, render);
    }
    if (render) renderStory();
  }

  /** Story page: show the state of our own job (running/waiting/error) or the idle state. */
  function renderStory() {
    if (!ui || Date.now() < holdUntil) return;   // don't overwrite the "Done!" animation
    const j = myJob();
    if (j && j.status === "queued") {
      ui.setAction(null);
      return ui.queued(t("btn.queued", { n: j.position }), t("msg.queued"));
    }
    if (j && j.status === "running") {
      ui.setAction(null);
      const p = j.progress || {};
      if (p.step === "chapter") return ui.jobProgress(p.n - 1, p.total, t("btn.chapter", p), eta => t("btn.eta", { t: eta }), j.startedAt);
      if (p.step === "cloudflare") return ui.indeterminate(t(p.phase === "user" ? "btn.cloudflareUser" : "btn.cloudflare", p));
      return ui.indeterminate(t({ series: "btn.series", storing: "btn.storing" }[p.step] || "btn.work"));
    }
    if (j && j.status === "done" && !shownDone.has(j.id) && Date.now() - j.finishedAt < 20000) {
      shownDone.add(j.id);
      const r = j.result || {};
      lastMsg = r.kept ? t("msg.kept", { site: SITE[r.kept_site] || r.kept_site }) :
                r.created ? t("msg.created", { n: r.chapter_count }) :
                r.new_chapters ? t("msg.new", { n: r.new_chapters }) : t("msg.updated");
      ui.done(t("btn.done"), lastMsg);
      holdUntil = Infinity;     // until the new state is loaded
      setTimeout(async () => {
        try { await refreshLookup(0, false); } catch (e) { /* server briefly gone */ }
        holdUntil = 0; renderStory();
      }, 2200);
      return;
    }
    if (j && j.status === "error" && !dismissedErr.has(j.id)) {
      return ui.error(t("btn.retry"), errorText(j.error, j.errorMsg));
    }
    if (!lookupInfo) return;
    renderIdle();
  }

  /** Idle state: Save / Update / Saved / "Maybe already saved". */
  function renderIdle() {
    const { meta, info } = lookupInfo;
    ui.setAction(null);
    if (info.exists) {
      ui.setOpen(`${server}/read?id=${info.id}`);
      const diff = meta.chapters - info.chapter_count;
      const other = info.site !== story.site;
      const note = lastMsg || (other ? t("match.linked", { site: SITE[info.site] }) : "");
      if (diff > 0) ui.idle("update", other ? t("btn.updateFrom", { n: diff, site: SITE[story.site] }) : t("btn.update", { n: diff }), "", note);
      else ui.idle("saved", other ? t("btn.savedOther", { site: SITE[info.site] }) : t("btn.saved"), t("btn.savedTitle"), note);
      return;
    }
    const m = info.match;
    if (m && m.type === "weak") {
      ui.setOpen(`${server}/read?id=${m.id}`);
      ui.setAction(t("match.link"), async () => { await link(m.id); lastMsg = ""; refreshLookup(1); });
      ui.idle("save", t("match.saveAnyway"), "", t("match.maybe", { title: m.title, author: m.author || "?", site: SITE[m.site] }));
      return;
    }
    ui.setOpen(null);
    ui.idle("save", t("btn.save"), "", lastMsg);
  }

  /** Queue this story (on error: try again). */
  async function enqueueThis() {
    const j = myJob();
    if (j && j.status === "error") { dismissedErr.add(j.id); return send({ type: "queueRetry", id: j.id }); }
    const meta = lookupInfo ? lookupInfo.meta : P.pageMeta(document, story.site);
    lastMsg = "";
    const res = await send({ type: "enqueue", source: "button",
      items: [{ site: story.site, sid: story.sid, title: meta.title, author: meta.author, fandoms: meta.fandoms, chapters: meta.chapters }] });
    qstate = res.state; onQueue();
  }

  // ---------------------------------------------------------------- author/series page
  function bulkLabel() {
    if (list.kind === "series") return t("bulk.series");
    const name = list.name || (document.title || "").split("|")[0].trim();
    return t("bulk.author", { name });
  }

  /** "Harry Potter - J. K. Rowling" / "Harry Potter (Movies)" → "Harry Potter" (AO3 and FF.net name it alike). */
  const fandomName = f => String(f || "").split(/\s[-–]\s|\s\(/)[0].trim();
  const inFandom = (it, f) => !f || (it.fandoms || []).some(x => fandomName(x) === f);

  /** After a scan on an author page: choose a fandom – only its stories are queued (remembered for next time). */
  function offerFandoms() {
    const counts = new Map();
    for (const it of bulk.all) new Set((it.fandoms || []).map(fandomName).filter(Boolean)).forEach(f => counts.set(f, (counts.get(f) || 0) + 1));
    if (list.kind === "series" || counts.size < 2) { bulk.toAdd = bulk.all; return ui.choice(null); }
    const options = [{ value: "", label: t("bulk.allFandoms", { n: bulk.all.length }) },
      ...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([f, n]) => ({ value: f, label: `${f} (${n})` }))];
    const pick = counts.has(bulk.fandom) ? bulk.fandom : "";
    const apply = f => {
      bulk.fandom = f;
      bulk.toAdd = bulk.all.filter(it => inFandom(it, f));
      ui.bulk(t("bulk.add", { n: bulk.toAdd.length }), bulk.msg, "layers");
      browser.storage.local.set({ bulkFandom: f }).catch(() => {});
    };
    ui.choice(t("bulk.fandom"), options, pick, apply);
    apply(pick);
  }

  /** Author/series page in the idle state: "All stories by …" or "Download whole series". */
  function renderBulkIdle() {
    bulk.phase = "idle";
    ui.choice(null);
    ui.reset();
    ui.bulk(bulkLabel(), bulk.msg, list.kind === "series" ? "layers" : "users");
  }

  /** Author/series page: collect all works and compare them with the library (step 1 of 2). */
  async function scan() {
    bulk.phase = "scanning";
    ui.start();
    ui.indeterminate(t("bulk.scanOne"));
    const progress = p => ui.indeterminate(p.pages > 1 ? t("bulk.scan", p) : t("bulk.scanOne"));
    let items;
    if (list.kind === "series") {
      const ser = await P.fetchSeries(list.id, { fetchImpl: pageFetch, retries: 2 });
      items = ser.works.map(w => ({ site: "ao3", ...w }));
    } else if (list.site === "ao3") {
      items = await P.collectAo3List(list.url, { fetchImpl: pageFetch, progress, retries: 2 });
    } else {
      items = P.ffnAuthorStories(document);
    }
    if (!items.length) { bulk.msg = t("bulk.noneFound"); return renderBulkIdle(); }
    const { found } = await send({ type: "bulkLookup", items: items.map(({ site, sid }) => ({ site, sid })) });
    let fresh = 0, upd = 0, have = 0;
    bulk.toAdd = items.filter(it => {
      const f = found[`${it.site}:${it.sid}`];
      if (!f) { fresh++; return true; }
      if (it.chapters && it.chapters > f.chapter_count) { upd++; return true; }
      have++; return false;
    });
    bulk.msg = t("bulk.found", { total: items.length, new: fresh, upd, have });
    if (!bulk.toAdd.length) {
      bulk.phase = "idle";
      return ui.idle("saved", t("bulk.none"), t("bulk.rescan"), bulk.msg);
    }
    bulk.phase = "ready";
    bulk.all = bulk.toAdd;
    bulk.fandom = (await browser.storage.local.get("bulkFandom").catch(() => ({}))).bulkFandom || "";
    ui.bulk(t("bulk.add", { n: bulk.toAdd.length }), bulk.msg, "layers");
    offerFandoms();
  }

  /** Queue the new/updated works found (step 2 of 2). */
  async function addBulk() {
    if (!bulk.toAdd.length) return;
    ui.choice(null);
    const res = await send({ type: "enqueue", items: bulk.toAdd, source: "bulk", bulk: true });
    qstate = res.state;
    bulk.phase = "added";
    ui.done(t("bulk.added", { n: res.added }), bulk.msg);
    bulk.toAdd = [];
    if (!queueOpen) handlers.toggle(true);
    onQueue();
    setTimeout(() => { bulk.msg = ""; renderBulkIdle(); }, 3000);
  }

  // ---------------------------------------------------------------- click on the main button
  async function onMainClick() {
    if (serverOld) return probe();      // check again after an update
    try {
      if (story) return await enqueueThis();
      if (!list) return;
      if (bulk.phase === "scanning" || bulk.phase === "added") return;
      if (bulk.phase === "ready") return await addBulk();
      await scan();
    } catch (e) {
      if (list) { bulk.phase = "idle"; ui.choice(null); }
      ui.error(t("btn.retry"), errorText(e && e.kind, e && e.message));
    }
  }

  // ---------------------------------------------------------------- start / connection
  // remove the old userscript's button (Violentmonkey), if still installed
  const killOld = () => { const old = document.getElementById("fanshelf-host"); if (old) old.remove(); };
  new MutationObserver(killOld).observe(document.body, { childList: true });

  /** Start: check the connection, take over the language, recognize the page and build the widget. */
  async function probe() {
    killOld();
    try {
      const st = await send({ type: "status" });
      if (!st.connected) throw new Error("offline");
      const langChanged = st.lang !== t.lang;
      t = FanshelfI18n.make(st.lang);
      server = st.server;
      const first = !ui;
      if (first) {
        queueOpen = !!(await browser.storage.local.get("queueOpen")).queueOpen;
        qstate = await send({ type: "queueState" });
      }
      if (!(story || list || activeJobs().length)) { onQueue(); return; }
      if (!ensureUi()) return;
      const wasOld = !!serverOld;
      serverOld = st.serverOld ? { v: st.serverVersion, min: st.minServer } : null;
      if (serverOld) { ui.setTexts({ open: t("btn.open"), hide: t("btn.hide") }); return showServerOld(); }
      if (wasOld && list) { bulk.phase = "idle"; renderBulkIdle(); }
      if (first || langChanged) {
        ui.setTexts({ open: t("btn.open"), hide: t("btn.hide") });
        if (list && bulk.phase === "idle") renderBulkIdle();
      }
      ui.setQueue(qstate, t, handlers, queueOpen);
      if (story) {
        const j = myJob();
        if (!j || !(j.status === "queued" || j.status === "running")) await refreshLookup();
        else renderStory();
      }
    } catch (e) {
      if (ui && !activeJobs().length) { ui.host.remove(); ui = null; }
    }
  }
  probe();
  setInterval(probe, 15000);
})();
