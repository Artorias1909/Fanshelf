"use strict";
/**
 * Fanshelf – crawler (runs in the background script).
 *
 * One run (`run`):
 *   1. Ask the server which stories are due (GET /api/crawl/queue) – the server decides by status,
 *      age and settings when a story is up again.
 *   2. Fetch every due story one after another on the original site (with a pause in between)
 *      and report the online chapter count (POST /api/stories/<id>/checked).
 *      For AO3 outdated series info is fetched along the way.
 *   3. New chapters → into the download queue or only reported, depending on the settings.
 *   4. On a Cloudflare check there is one silent attempt per run and site to restore access
 *      (lib/cfrecover.js, without asking the user); if it works, the story is checked again right away.
 *      Otherwise – and on rate limits – the site is paused for 30 minutes; the story then does NOT
 *      count as checked and comes up again in the next run.
 *   5. Reception: one story whose comments were asked for in the reader (GET /api/reception/queue) – all its
 *      comments/reviews are loaded page by page and handed to the server (POST /api/stories/<id>/comments),
 *      which then evaluates them with the local LLM. The public numbers (kudos, hits …) come with step 2.
 *   6. Saved Discover searches with "report new hits": one due search per run (GET /api/searches/due) is
 *      loaded like on the Discover page and handed to the server (POST /api/discover/filter, context
 *      "check"); new hits → a notification. Skipped while its site is paused.
 *   7. Report to the server (POST /api/crawl/report) and a notification if needed.
 *
 * The crawler has no browser dependencies of its own except `storage`; everything else is passed in.
 */
(function (global) {
  const P = global.FanshelfParsers;
  const BATCH = 40;                   // max. stories per run
  const GAP_MS = [4000, 8000];        // pause between two fetches (random within this range)
  const PAUSE_MS = 30 * 60 * 1000;    // pause per site after a rate limit/Cloudflare
  const DEFAULT_SERIES_AGE = 7 * 86400;

  /**
   * @param {object} deps
   * @param {(method:string, path:string, body?:object) => Promise<any>} deps.api   server call
   * @param {(url:string) => Promise<Response>} deps.fetchImpl  page fetch (through open tabs)
   * @param {object} deps.queue        download queue (FanshelfQueue)
   * @param {() => Promise<object|null>} deps.getSettings  current server settings or null (offline)
   * @param {object} deps.storage      browser.storage.local (for the pause + last report)
   * @param {(updates:object[]) => void} deps.notify  notification about updates found
   * @param {string} deps.version      extension version (goes into the report)
   * @param {Function} [deps.recover]   Cloudflare recovery (FanshelfCloudflare.recover)
   * @param {{load: (requests:object[]) => Promise<{items, errors}>, notify: (search, n:number) => void}} [deps.searches]
   *        saved searches: load their lists (background.js discover) and report new hits
   * @param {(url:string) => Promise<Response>} [deps.xhrFetch]  AO3 request like AO3's own script (light comment pages)
   */
  function create({ api, fetchImpl, queue, getSettings, storage, notify, version, recover = null, searches = null, lease = null,
                    xhrFetch = null }) {
    const st = { running: false, progress: null, pausedUntil: { ao3: 0, ffnet: 0 }, lastReport: null };
    const jitter = () => GAP_MS[0] + Math.random() * (GAP_MS[1] - GAP_MS[0]);

    /** Take over the stored state (after a Firefox restart). */
    function restore({ pausedUntil, lastReport } = {}) {
      if (pausedUntil) st.pausedUntil = pausedUntil;
      if (lastReport) st.lastReport = lastReport;
    }

    /** Load series pages whose info is missing or too old (every series at most once per run). */
    async function staleSeries(series, ctx) {
      const out = [];
      for (const s of series) {
        if (ctx.fetchedThisRun.has(s.id)) continue;
        const age = Date.now() / 1000 - (ctx.seriesFetched[s.id] || 0);
        if (age < ctx.maxAge) continue;
        ctx.fetchedThisRun.add(s.id);
        await P.sleep(jitter());
        out.push(await P.fetchSeries(s.id, { retries: 0, fetchImpl }));
      }
      return out;
    }

    /**
     * Check one story.
     * @returns {Promise<null|{id,title,n,downloaded?:boolean,queued?:boolean}>}  null = no new chapters
     * @throws {P.FetchError}  kind = rate_limit | cloudflare | login | unreadable | not_found | …
     */
    async function checkItem(item, settings, ctx = { seriesFetched: {}, maxAge: DEFAULT_SERIES_AGE, fetchedThisRun: new Set() }) {
      let remote, series = null, seriesInfo, stats;
      if (item.site === "ao3") {
        const doc = await P.fetchDoc(`${P.AO3_ORIGIN}/works/${item.sid}?view_adult=true`, { retries: 0, fetchImpl });
        if (P.ao3NeedsLogin(doc)) throw new P.FetchError("login", "login_required");
        if (!doc.querySelector("#workskin")) throw new P.FetchError("unreadable", "unreadable");
        remote = P.ao3ChapterCountOnPage(doc);
        stats = P.ao3Stats(doc);
        series = P.parseAo3Series(doc);
        seriesInfo = await staleSeries(series, ctx);
      } else {
        const doc = await P.fetchDoc(`${P.FFN_ORIGIN}/s/${item.sid}/1/`, { retries: 0, fetchImpl });
        const meta = P.parseFfnMeta(doc, item.sid);
        remote = meta._count;
        stats = meta.stats;
      }

      const checked = { remote_chapters: remote, stats };
      if (series) Object.assign(checked, { series, series_info: seriesInfo });
      await api("POST", `/api/stories/${item.id}/checked`, checked);
      if (remote <= item.chapter_count) return null;

      const n = remote - item.chapter_count;
      if (!settings.crawl_auto_download) return { id: item.id, title: item.title, n, downloaded: false };
      // new chapters → queue; the notification comes when the download is finished
      queue.add([{ site: item.site, sid: item.sid, title: item.title, chapters: remote }], { source: "crawler" });
      return { id: item.id, title: item.title, n, queued: true };
    }

    /**
     * checkItem with one silent Cloudflare recovery attempt per site and run.
     * `tried`: set of sites for which it was already tried in this run.
     */
    async function checkWithRecovery(item, settings, ctx, tried) {
      try {
        return await checkItem(item, settings, ctx);
      } catch (e) {
        if (!recover || !e || e.kind !== "cloudflare" || tried.has(item.site)) throw e;
        tried.add(item.site);
        const url = item.site === "ao3" ? `${P.AO3_ORIGIN}/works/${item.sid}?view_adult=true` : `${P.FFN_ORIGIN}/s/${item.sid}/1/`;
        if (!(await recover(item.site, url, { interactive: false }))) throw e;
        return checkItem(item, settings, ctx);
      }
    }

    /** Record an error while checking: pause the site or note the error on the server. */
    async function handleError(item, e) {
      const kind = (e && e.kind) || "error";
      if (kind === "rate_limit" || kind === "cloudflare") {
        st.pausedUntil[item.site] = Date.now() + PAUSE_MS;
        await storage.set({ pausedUntil: st.pausedUntil });
      } else {
        await api("POST", `/api/stories/${item.id}/checked`, { error: kind === "error" ? String((e && e.message) || e) : kind })
          .catch(() => {});
      }
    }

    /**
     * Load all comments/reviews of a story and hand them to the server (see step 5 above).
     * item {id, site, sid}; opts {maxPages, progress, interactive}. Errors are reported to the server and thrown.
     * → the server's answer {added, total, status}
     */
    async function loadComments(item, opts = {}) {
      const o = { fetchImpl, retries: 2, maxPages: opts.maxPages || 40, progress: opts.progress || (() => {}), xhrFetch };
      const load = () => (item.site === "ao3" ? P.fetchAo3Comments(item.sid, o) : P.fetchFfnReviews(item.sid, o));
      try {
        let res;
        try {
          res = await load();
        } catch (e) {
          const url = item.site === "ao3" ? `${P.AO3_ORIGIN}/works/${item.sid}` : `${P.FFN_ORIGIN}/r/${item.sid}/0/1/`;
          if (!recover || !e || e.kind !== "cloudflare" || !(await recover(item.site, url, { interactive: !!opts.interactive }))) throw e;
          res = await load();
        }
        return await api("POST", `/api/stories/${item.id}/comments`, { site: item.site, comments: res.comments, complete: res.complete });
      } catch (e) {
        const kind = (e && e.kind) || String((e && e.message) || e);
        if (kind === "rate_limit" || kind === "cloudflare") {
          st.pausedUntil[item.site] = Date.now() + PAUSE_MS;
          await storage.set({ pausedUntil: st.pausedUntil });
        } else {
          await api("POST", `/api/stories/${item.id}/comments`, { error: kind }).catch(() => {});
        }
        throw e;
      }
    }

    /** Load the comments of one story asked for (step 5). → number of stories done (0/1). */
    async function checkReception() {
      const due = await api("GET", "/api/reception/queue?limit=1").catch(() => null);
      let done = 0;
      for (const item of (due && due.items) || []) {
        if (Date.now() < (st.pausedUntil[item.site] || 0)) continue;
        st.progress = { done: 0, total: 1, current: item.title };
        await loadComments(item, { maxPages: due.max_pages }).then(() => done++, e => console.warn("[fanshelf] comments", e));
      }
      return done;
    }

    /** Check one due saved search (see step 6 above). → number of searches checked (0/1). */
    async function checkSearches(settings) {
      if (!searches) return 0;
      const due = await api("GET", "/api/searches/due?limit=1").catch(() => []);
      let done = 0;
      for (const search of due || []) {
        if (search.requests.some(r => Date.now() < (st.pausedUntil[r.site] || 0))) continue;
        st.progress = { done: 0, total: 1, current: search.name };
        const res = await searches.load(search.requests);
        const blocked = (res.errors || []).filter(e => e.error === "rate_limit" || e.error === "cloudflare");
        for (const e of blocked) st.pausedUntil[e.site] = Date.now() + PAUSE_MS;
        if (blocked.length) await storage.set({ pausedUntil: st.pausedUntil });
        if ((res.errors || []).length && !(res.items || []).length) continue;   // nothing loaded → try again next run
        const f = await api("POST", "/api/discover/filter", { items: res.items, search_id: search.id, context: "check" });
        done++;
        if (f.counts.new && settings.crawl_notify) searches.notify(search, f.counts.new);
      }
      return done;
    }

    /**
     * One run. Never runs twice at once; automatic runs wait until the queue is empty.
     * @param {{manual?: boolean}} opts  manual = via "Check now" (even if the crawler is off)
     */
    async function run({ manual = false } = {}) {
      if (st.running) return;
      if (queue.busy() && !manual) return;
      const settings = await getSettings();
      if (!settings || (!settings.crawl_enabled && !manual)) return;
      // several devices at one server (network mode): only the one holding the lease checks
      if (lease && !manual && !(await lease())) return;
      st.running = true;
      const report = { started: Date.now() / 1000, checked: 0, updated: 0, errors: 0, paused: [], version };
      const updates = [];
      try {
        const due = await api("GET", `/api/crawl/queue?limit=${BATCH}`);
        st.progress = { done: 0, total: due.items.length, current: null };
        const ctx = { seriesFetched: due.series_fetched || {}, maxAge: due.series_max_age || DEFAULT_SERIES_AGE, fetchedThisRun: new Set() };
        const triedRecovery = new Set();
        for (const item of due.items) {
          if (Date.now() < (st.pausedUntil[item.site] || 0)) { st.progress.done++; continue; }
          st.progress.current = item.title;
          try {
            const u = await checkWithRecovery(item, settings, ctx, triedRecovery);
            report.checked++;
            if (u) { report.updated++; if (!u.queued) updates.push(u); }
          } catch (e) {
            report.errors++;
            await handleError(item, e);
          }
          st.progress.done++;
          if (st.progress.done < due.items.length) await P.sleep(jitter());
        }
        report.comments = await checkReception().catch(e => { console.warn("[fanshelf] reception failed", e); return 0; });
        report.searches = await checkSearches(settings).catch(e => { console.warn("[fanshelf] search check failed", e); return 0; });
      } catch (e) {
        console.warn("[fanshelf] crawl failed", e);
      } finally {
        report.finished = Date.now() / 1000;
        report.paused = Object.entries(st.pausedUntil).filter(([, until]) => until > Date.now()).map(([s]) => s);
        Object.assign(st, { lastReport: report, running: false, progress: null });
        await storage.set({ lastReport: report });
        await api("POST", "/api/crawl/report", report).catch(() => {});
        if (settings.crawl_notify && updates.length) notify(updates);
      }
    }

    /** State for the popup. */
    const status = () => ({ running: st.running, progress: st.progress, lastReport: st.lastReport, pausedUntil: st.pausedUntil });

    return { run, checkItem, loadComments, restore, status };
  }

  global.FanshelfCrawler = { create, BATCH, GAP_MS, PAUSE_MS };
})(globalThis);
