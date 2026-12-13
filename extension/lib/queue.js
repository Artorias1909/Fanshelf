"use strict";
/* Download queue (runs in the background script).
 * - two lanes: AO3 and FF.net run in parallel, within a site strictly one after another
 *   (so no site gets more requests than before, but the slow FF.net doesn't hold up AO3)
 * - the state is stored (survives Firefox restarts)
 * - every change goes through onChange to all tabs + the popup
 */
(function (global) {
  const P = global.FanshelfParsers;
  const KEEP_FINISHED = 40;
  const CF_RETRIES = 2;                 // how often a job is restarted after a Cloudflare check
  const FINISHED = ["done", "error", "skipped", "cancelled"];
  const STALL_MS = 5 * 60 * 1000;       // a running download without any progress for this long is given up
  const MAX_AUTO_FAILS = 3;             // the crawler doesn't queue a story again after this many failures in a row
  const SITES = ["ao3", "ffnet"];

  /**
   * Create the queue. api/fetchImpl as in the background script; onChange(snapshot) on every change,
   * onFinished(job) per finished job, onIdle() when the queue has run empty.
   * recover(site, url, {onState}) → Promise<boolean>: restore access after a Cloudflare check
   * (lib/cfrecover.js). Without recover a job ends with an error right away on Cloudflare.
   */
  function create({ api, fetchImpl, getT, storage, onChange = () => {}, onFinished = () => {}, onIdle = () => {}, recover = null,
                    seed = null, gapMs = [2000, 4000], sleep = P.sleep, stallMs = STALL_MS }) {
    let jobs = [], seq = 0, saveTimer = null, idleWaiters = [];
    let blocked = {};        // "site:sid" → {site, sid, title, at}: excluded stories, never queued again until allowed
    let fails = {};          // "site:sid" → failures in a row (reset by success or a manual add/retry)
    const cancels = new Map();   // job id → function that stops its running download
    const pumping = { ao3: false, ffnet: false };       // is the site's lane running right now?
    const anyPumping = () => SITES.some(site => pumping[site]);
    const key = j => `${j.site}:${j.sid}`;
    const active = j => j.status === "queued" || j.status === "running";

    /** Load stored jobs; a job running at shutdown starts again as "waiting". */
    async function load() {
      const r = await storage.get(["queue", "queueBlocked", "queueFails"]);
      blocked = r.queueBlocked || {};
      fails = r.queueFails || {};
      jobs = (r.queue || []).map(j => (j.status === "running" ? { ...j, status: "queued", progress: null } : j))
        .filter(j => !(blocked[key(j)] && j.status === "queued"));
      seq = jobs.reduce((m, j) => Math.max(m, j.id), 0);
      changed();
      pump();
    }

    /** Write the state to storage.local – bundled (400 ms after the last change), without waiting for the result. */
    function persist() {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => storage.set({ queue: jobs, queueBlocked: blocked, queueFails: fails }), 400);
    }

    /** Copy of the state for tabs/popup: {jobs (with position per site), queued, running, lanes: {ao3, ffnet}}.
     *  ``position`` counts per site – position 1 on AO3 and position 1 on FF.net run next, at the same time. */
    function snapshot() {
      const pos = { ao3: 0, ffnet: 0 };
      const lanes = {};
      for (const site of SITES) {
        lanes[site] = { queued: jobs.filter(j => j.site === site && j.status === "queued").length,
                        running: jobs.filter(j => j.site === site && j.status === "running").length };
      }
      return {
        jobs: jobs.map(j => ({ ...j, position: j.status === "queued" ? ++pos[j.site] : null })),
        queued: jobs.filter(j => j.status === "queued").length,
        running: jobs.filter(j => j.status === "running").length,
        lanes,
        blocked: Object.values(blocked).sort((a, b) => b.at - a.at),
      };
    }

    /** After every change: store and report. */
    function changed() { persist(); onChange(snapshot()); }

    /** Keep only the last KEEP_FINISHED finished jobs. */
    function trim() {
      const fin = jobs.filter(j => FINISHED.includes(j.status));
      if (fin.length > KEEP_FINISHED) {
        const drop = new Set(fin.sort((a, b) => a.finishedAt - b.finishedAt).slice(0, fin.length - KEEP_FINISHED));
        jobs = jobs.filter(j => !drop.has(j));
      }
    }

    /** items: [{site, sid, title, author, fandoms, chapters}], opts: {source, bulk} → number of newly queued jobs.
     *  Excluded stories are never queued; the crawler stops queueing a story that failed MAX_AUTO_FAILS times in
     *  a row (a manual click does it again and starts counting anew). */
    function add(items, opts = {}) {
      let added = 0;
      const auto = opts.source === "crawler" || opts.source === "wishlist";
      for (const it of items) {
        if (!it || !it.site || !/^\d+$/.test(String(it.sid))) continue;
        const k = `${it.site}:${it.sid}`;
        if (blocked[k]) continue;                                          // excluded
        if (jobs.some(j => key(j) === k && active(j))) continue;          // already in the queue
        if (auto && (fails[k] || 0) >= MAX_AUTO_FAILS) continue;           // keeps failing – no endless loop
        if (!auto) delete fails[k];
        jobs = jobs.filter(j => !(key(j) === k && FINISHED.includes(j.status)));
        jobs.push({ id: ++seq, site: it.site, sid: String(it.sid), title: it.title || "", author: it.author || "",
                    fandoms: it.fandoms || [], chapters: it.chapters || null, source: opts.source || "button",
                    bulk: !!opts.bulk, status: "queued", addedAt: Date.now(), progress: null });
        added++;
      }
      if (added) { trim(); changed(); pump(); }
      return added;
    }

    /** Remove a job: a waiting one disappears, a running one is stopped (→ "cancelled"). */
    function remove(id) {
      const j = jobs.find(x => x.id === id);
      if (!j) return;
      if (j.status === "running") return stop(j);
      jobs = jobs.filter(x => x !== j);
      changed();
    }
    /** Stop a running download (its lane goes on with the next job). */
    function stop(j) {
      const fn = cancels.get(j.id);
      if (fn) fn();
    }
    /** Exclude a story: stop/remove its job and never queue it again (also not by the crawler) until allowed. */
    function block(id) {
      const j = jobs.find(x => x.id === id);
      if (!j) return;
      blocked[key(j)] = { key: key(j), site: j.site, sid: j.sid, title: j.title || "", at: Date.now() };
      if (j.status === "running") stop(j);
      jobs = jobs.filter(x => x === j && x.status === "running" ? true : key(x) !== key(j));
      changed();
    }
    /** Allow an excluded story again ("site:sid"). */
    function unblock(k) {
      if (!blocked[k]) return;
      delete blocked[k];
      delete fails[k];
      changed();
    }
    /** Empty the queue: stop running downloads, discard waiting and finished jobs. */
    function clearAll() {
      jobs.filter(j => j.status === "running").forEach(j => { j.drop = true; stop(j); });
      jobs = jobs.filter(j => j.status === "running");
      changed();
    }
    /** Queue a finished (usually failed) job again – at the end of the queue. */
    function retry(id) {
      const j = jobs.find(x => x.id === id && FINISHED.includes(x.status));
      if (!j) return;
      delete fails[key(j)];
      Object.assign(j, { status: "queued", error: null, errorMsg: null, result: null, addedAt: Date.now() });
      jobs = [...jobs.filter(x => x !== j), j];   // to the end
      changed(); pump();
    }
    /** Remove done, skipped and failed jobs from the list. */
    function clearFinished() { jobs = jobs.filter(j => !FINISHED.includes(j.status)); changed(); }
    /** Discard all waiting jobs. */
    function cancelQueued() { jobs = jobs.filter(j => j.status !== "queued"); changed(); }
    const busy = () => jobs.some(active);
    /** Promise that resolves as soon as nothing runs or waits anymore (for tests). */
    function whenIdle() { return busy() || anyPumping() ? new Promise(r => idleWaiters.push(r)) : Promise.resolve(); }

    /** Start both lanes (a lane that is already running picks up new jobs itself). */
    function pump() {
      return Promise.all(SITES.map(lane));
    }

    /** Lane of one site: its jobs one after another, with a pause in between. When both lanes are done → onIdle. */
    async function lane(site) {
      if (pumping[site]) return;
      pumping[site] = true;
      try {
        for (;;) {
          const job = jobs.find(j => j.site === site && j.status === "queued");
          if (!job) break;
          await run(job);
          if (jobs.some(j => j.site === site && j.status === "queued")) await sleep(gapMs[0] + Math.random() * (gapMs[1] - gapMs[0]));
        }
      } finally {
        pumping[site] = false;
        if (!anyPumping() && !jobs.some(j => j.status === "queued")) {
          onIdle(snapshot());
          idleWaiters.splice(0).forEach(r => r());
        }
      }
    }

    /** For bulk downloads: skip existing ones (crossposts too), unless there are more chapters online */
    async function skipReason(job) {
      const q = new URLSearchParams({ site: job.site, sid: job.sid, title: job.title, author: job.author });
      for (const f of job.fandoms || []) q.append("fandom", f);
      const info = await api("GET", `/api/lookup?${q}`);
      const enough = have => !job.chapters || job.chapters <= have;
      if (info.exists) return enough(info.chapter_count) ? { id: info.id, reason: "exists" } : null;
      if (info.match && info.match.type === "strong") {
        await api("POST", `/api/stories/${info.match.id}/alias`, { site: job.site, sid: job.sid,
          url: job.site === "ao3" ? `${P.AO3_ORIGIN}/works/${job.sid}` : `${P.FFN_ORIGIN}/s/${job.sid}/1/` });
        return enough(info.match.chapter_count) ? { id: info.match.id, reason: "linked", site: info.match.site } : null;
      }
      return null;
    }

    /**
     * Run the download; on a Cloudflare check restore the access and continue.
     * `state` survives the attempts – so FF.net continues at the next missing chapter instead of starting over.
     * Progress meanwhile: {step: "cloudflare", phase: "auto"|"user", attempt, max, n, total}
     */
    async function withCloudflareRetry(job, progress, download, seeded = []) {
      const state = { chapters: [...seeded] };
      for (let attempt = 1; ; attempt++) {
        try {
          return await download(state);
        } catch (e) {
          if (!recover || !e || e.kind !== "cloudflare" || attempt > CF_RETRIES) throw e;
          const last = job.progress || {};
          const base = { step: "cloudflare", attempt, max: CF_RETRIES, n: state.chapters.length, total: last.total || null };
          progress({ ...base, phase: "auto" });
          const url = job.site === "ao3" ? `${P.AO3_ORIGIN}/works/${job.sid}?view_adult=true`
                                         : `${P.FFN_ORIGIN}/s/${job.sid}/${state.chapters.length + 1}/`;
          const ok = await recover(job.site, url, { onState: s => progress({ ...base, phase: s.phase }) });
          if (!ok) throw e;
          job.cfRecovered = (job.cfRecovered || 0) + 1;
        }
      }
    }

    /** Run one job: download (with progress) and send it to the server.
     *  It ends early when cancelled (remove/block/clearAll → "cancelled") or when nothing moves for ``stallMs``
     *  (→ error "stalled"); the abandoned download stops at its next step and is never saved. */
    async function run(job) {
      const t = getT();
      Object.assign(job, { status: "running", startedAt: Date.now(), progress: { step: "start" } });
      changed();
      let stopped = null, stopNow, watchdog;
      const halt = new Promise((_, reject) => { stopNow = err => { if (!stopped) { stopped = err; reject(err); } }; });
      halt.catch(() => {});
      const cancelErr = () => Object.assign(new Error("cancelled"), { kind: "cancelled" });
      cancels.set(job.id, () => stopNow(cancelErr()));
      // the watchdog rests while a Cloudflare check waits for the person (can take longer than stallMs)
      const arm = p => {
        clearTimeout(watchdog);
        if (!stallMs || (p && p.step === "cloudflare")) return;
        watchdog = setTimeout(() => stopNow(Object.assign(new Error("stalled"), { kind: "stalled" })), stallMs);
      };
      arm();
      const guard = promise => Promise.race([promise, halt]);
      let lastPush = 0;
      const progress = p => {
        if (stopped) throw stopped;                 // the abandoned download stops here
        arm(p);
        job.progress = p;
        const now = Date.now();
        if (now - lastPush > 200 || p.step !== "chapter" || p.n === p.total) { lastPush = now; onChange(snapshot()); }
      };
      try {
        if (job.bulk) {
          const skip = await guard(skipReason(job));
          if (skip) { job.status = "skipped"; job.result = skip; return; }
        }
        const opts = { fetchImpl, progress, labels: t.labels, retries: 2 };
        // chapters read before saving (FF.net, from the server's preview) count as already loaded
        const seeded = seed ? await guard(seed(job).catch(() => [])) : [];
        const story = await guard(withCloudflareRetry(job, progress, state => job.site === "ao3"
          ? P.downloadAo3(job.sid, opts)
          : P.downloadFfn(job.sid, { ...opts, delayMs: 1300, state }), seeded));
        if (job.site === "ao3" && story.series && story.series.length) {
          progress({ step: "series" });
          story.series_info = [];
          for (const s of story.series) {
            if (stopped) throw stopped;
            try { story.series_info.push(await guard(P.fetchSeries(s.id, opts))); } catch (e) { if (stopped) throw stopped; }
          }
        }
        progress({ step: "storing" });
        // both lanes run in parallel: if the same story was just saved from the other site (crosspost),
        // it is linked to it instead of being created twice – the longer version wins (server).
        if (!story.merge_into) {
          try {
            const q = new URLSearchParams({ site: job.site, sid: job.sid, title: story.title || "", author: story.author || "" });
            for (const f of story.fandoms || []) q.append("fandom", f);
            const info = await api("GET", `/api/lookup?${q}`);
            if (!info.exists && info.match && info.match.type === "strong") story.merge_into = info.match.id;
          } catch (e) { /* save without matching */ }
        }
        if (stopped) throw stopped;
        clearTimeout(watchdog);                     // saving large stories may take a while – not "stalled"
        const res = await api("POST", "/api/stories", story, 120000);
        job.title = story.title || job.title;
        job.status = "done";
        delete fails[key(job)];
        job.result = { id: res.id, created: res.created, new_chapters: res.new_chapters,
                       chapter_count: res.chapter_count, kept: !!res.kept, kept_site: res.kept_site || null };
      } catch (e) {
        const err = stopped || e;
        if (err && err.kind === "cancelled") {
          job.status = "cancelled";
        } else {
          job.status = "error";
          job.error = (err && err.kind) || (/not_paired|NetworkError|Failed to fetch|abort/i.test(String(err && err.message)) ? "server" : "error");
          job.errorMsg = String((err && err.message) || err).slice(0, 300);
          fails[key(job)] = (fails[key(job)] || 0) + 1;
        }
      } finally {
        clearTimeout(watchdog);
        cancels.delete(job.id);
        if (job.drop || blocked[key(job)]) jobs = jobs.filter(x => x !== job);   // emptied / excluded: gone from the list
        delete job.drop;
        job.finishedAt = Date.now();
        job.progress = null;
        changed();
        try { onFinished(job); } catch (e) { /* ignore */ }
      }
    }

    return { load, add, remove, block, unblock, clearAll, retry, clearFinished, cancelQueued, snapshot, pump, busy, whenIdle,
             _jobs: () => jobs };
  }

  global.FanshelfQueue = { create };
})(typeof window !== "undefined" ? window : globalThis);
