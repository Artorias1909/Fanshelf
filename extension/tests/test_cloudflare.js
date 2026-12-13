// Cloudflare recovery: queue + lib/cfrecover.js with a simulated FF.net site and tabs.
// Scenarios:
//   1. check in the middle of a download → a background tab solves it automatically → the download continues
//      at the missing chapter (chapters already loaded are not fetched again), the tab is closed
//   2. the check needs the user → notification, a click brings the tab to the front, then it continues
//   3. the check can't be solved → after 2 attempts the error "cloudflare", no tabs left open
//   4. crawler mode (interactive: false) → no notification, gives up after the auto time
//   5. concurrent requests for the same site share one tab
// Run: node tests/test_cloudflare.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
/** Arrays/objects from the jsdom window have other prototypes – so compare them via JSON. */
const same = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);
const { JSDOM } = require("jsdom");

const EXT = path.resolve(__dirname, "..");
const FFN = "https://www.fanfiction.net";

const ffnPage = (n, count) => `<html><head><title>FFN Story Ch ${n}</title></head><body>
<div id="pre_story_links"><a href="/book/">Books</a> > <a href="/book/Harry-Potter/">Harry Potter</a></div>
<div id="profile_top"><b class="xcontrast_txt">FFN Story</b> By: <a class="xcontrast_txt" href="/u/1/B">B</a>
<div class="xcontrast_txt">Sum</div>
<span class="xgray xcontrast_txt">Rated: Fiction T - English - Drama - Chapters: ${count} - Words: 9,000 - Published: <span data-xutime="1600000000">y</span> - id: 2</span></div>
<select id="chap_select">${Array.from({ length: count }, (_, i) => `<option value="${i + 1}">${i + 1}. Kap ${i + 1}</option>`).join("")}</select>
<div id="storytext"><p>FFN Kapitel ${n}</p></div></body></html>`;
const CHALLENGE = `<html><head><title>Just a moment...</title></head><body><div id="challenge-platform">cf-chl</div></body></html>`;

/** Simulated world: FF.net (5 chapters, Cloudflare from chapter 3 until "solved") + Firefox tabs. */
function world({ solve = "auto" } = {}) {
  const w = new JSDOM("<html></html>", { url: "moz-extension://test/bg.html", runScripts: "outside-only" }).window;
  const real = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...a) => real(fn, Math.min(ms, 5), ...a);     // time lapse
  w.Response = Response;
  for (const f of ["lib/parsers.js", "lib/i18n.js", "lib/queue.js", "lib/cfrecover.js"]) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));

  const env = { blocked: true, solve, fetched: [], tabs: new Map(), nextId: 100, notes: [], focused: [], saved: null, polls: 0 };
  /** FF.net response: Cloudflare from chapter 3 on, as long as not solved */
  env.respond = async url => {
    const m = url.match(/\/s\/\d+\/(\d+)\//);
    const n = m ? Number(m[1]) : 1;
    if (env.blocked && n >= 3) return new Response(CHALLENGE, { status: 503 });
    env.fetched.push(n);
    return new Response(ffnPage(n, 5), { status: 200 });
  };
  env.browserTabs = {
    create: async ({ url, active }) => {
      const tab = { id: env.nextId++, url, active: !!active, status: "loading", title: "Just a moment...", windowId: 1, gets: 0 };
      env.tabs.set(tab.id, tab);
      return { ...tab };
    },
    get: async id => {
      const tab = env.tabs.get(id);
      if (!tab) throw new Error("no tab");
      tab.gets++;
      env.polls++;
      // Firefox solves the check itself after a few seconds ("auto") – or only once the user looks at the tab
      if (tab.gets >= 3 && (env.solve === "auto" || (env.solve === "user" && tab.active))) {
        env.blocked = false; tab.status = "complete"; tab.title = "FFN Story | FanFiction";
      } else if (tab.gets >= 2) tab.status = "complete";            // challenge page finished loading
      return { ...tab };
    },
    update: async (id, props) => { const tab = env.tabs.get(id); Object.assign(tab, props); env.focused.push(id); return { ...tab }; },
    remove: async id => { env.tabs.delete(id); },
    sendMessage: async (id, msg) => {
      if (!env.tabs.has(id)) throw new Error("no receiver");
      const r = await env.respond(msg.url);
      return { status: r.status, body: await r.text() };
    },
  };
  env.notifications = {
    create: async (id, o) => { env.notes.push({ id, ...o }); },
    clear: async id => { env.notes = env.notes.filter(n => n.id !== id); },
  };
  env.cf = w.FanshelfCloudflare.create({
    tabs: env.browserTabs, windows: { update: async () => {} }, notifications: env.notifications,
    getT: () => w.FanshelfI18n.make("de"), iconUrl: "icon.png", timing: { pollMs: 1, autoMs: 40, userMs: 400 },
  });
  const api = async (method, p, body) => {
    if (p.startsWith("/api/lookup")) return { exists: false };
    if (method === "POST" && p === "/api/stories") { env.saved = body; return { id: 1, created: true, chapter_count: body.chapters.length, new_chapters: body.chapters.length }; }
    throw new Error("unerwartet " + p);
  };
  const storage = { get: async () => ({}), set: async () => {} };
  env.progress = [];
  env.queue = w.FanshelfQueue.create({
    api, fetchImpl: env.respond, getT: () => w.FanshelfI18n.make("de"), storage, gapMs: [0, 0],
    onChange: snap => { const j = snap.jobs[0]; if (j && j.progress) env.progress.push(j.progress); },
    recover: env.cf.recover, stallMs: 0,      // timers run in time lapse here
  });
  env.w = w;
  return env;
}

(async () => {
  // ---------- 1. solved automatically, continuing at chapter 3 ----------
  {
    const env = world({ solve: "auto" });
    env.queue.add([{ site: "ffnet", sid: "77", title: "FFN Story" }]);
    await env.queue.whenIdle();
    const job = env.queue.snapshot().jobs[0];
    assert.strictEqual(job.status, "done", JSON.stringify(job));
    assert.strictEqual(env.saved.chapters.length, 5);
    same(env.saved.chapters.map(c => c.html), [1, 2, 3, 4, 5].map(n => `<p>FFN Kapitel ${n}</p>`));
    same(env.fetched.filter(n => n <= 2), [1, 2], "chapters 1 and 2 loaded only once (resume)");
    assert(env.progress.some(p => p.step === "cloudflare" && p.phase === "auto" && p.attempt === 1 && p.n === 2), JSON.stringify(env.progress.slice(-5)));
    assert.strictEqual(env.tabs.size, 0, "background tab closed again");
    assert.strictEqual(env.notes.length, 0, "no notification needed");
    console.log("✓ Cloudflare solved automatically: background tab, resume at the missing chapter, tab closed");
  }

  // ---------- 2. the user has to confirm ----------
  {
    const env = world({ solve: "user" });
    env.queue.add([{ site: "ffnet", sid: "78", title: "FFN Story" }]);
    // wait until the notification is there, then "click"
    for (let i = 0; i < 400 && !env.notes.length; i++) await new Promise(r => setTimeout(r, 5));
    const note = env.notes[0];
    assert(note && /^fs-cf-\d+$/.test(note.id), "notification");
    assert(note.title.includes("FanFiction.net") && note.message.includes("bestätige"), note.title);
    assert(env.progress.some(p => p.step === "cloudflare" && p.phase === "user"), "state \"waiting for you\"");
    assert.strictEqual(env.cf.focus(note.id), true, "the click belongs to us");
    assert.strictEqual(env.cf.focus("fs-123-1"), false, "other notifications don't");
    await env.queue.whenIdle();
    assert.strictEqual(env.queue.snapshot().jobs[0].status, "done");
    assert.strictEqual(env.saved.chapters.length, 5);
    assert.strictEqual(env.notes.length, 0, "notification removed");
    assert.strictEqual(env.tabs.size, 1, "the tab the user looked at stays open");
    console.log("✓ Cloudflare with confirmation: notification, click brings the tab to the front, download continues");
  }

  // ---------- 3. not solvable ----------
  {
    const env = world({ solve: "never" });
    env.queue.add([{ site: "ffnet", sid: "79", title: "FFN Story" }]);
    await env.queue.whenIdle();
    const job = env.queue.snapshot().jobs[0];
    assert.strictEqual(job.status, "error"); assert.strictEqual(job.error, "cloudflare");
    assert.strictEqual(env.tabs.size, 0, "no open tabs");
    assert.strictEqual(env.notes.length, 0);
    assert.strictEqual(Math.max(...env.progress.filter(p => p.step === "cloudflare").map(p => p.attempt)), 1,
      "gives up when the recovery fails (doesn't wait forever)");
    console.log("✓ Cloudflare not solvable: clean error, no tab left open");
  }

  // ---------- 4. crawler: not interactive ----------
  {
    const env = world({ solve: "never" });
    const ok = await env.cf.recover("ffnet", `${FFN}/s/1/1/`, { interactive: false });
    assert.strictEqual(ok, false);
    assert.strictEqual(env.notes.length, 0, "the crawler never asks");
    assert.strictEqual(env.tabs.size, 0);
    console.log("✓ Crawler mode: no asking, gives up silently");
  }

  // ---------- 5. concurrent ----------
  {
    const env = world({ solve: "auto" });
    const [a, b] = await Promise.all([env.cf.recover("ffnet", `${FFN}/s/1/3/`), env.cf.recover("ffnet", `${FFN}/s/2/3/`)]);
    assert(a && b);
    assert.strictEqual(env.nextId - 100, 1, "only one tab for both");
    console.log("✓ Concurrent recoveries share one tab");
  }
})().catch(e => { console.error(e); process.exit(1); });
