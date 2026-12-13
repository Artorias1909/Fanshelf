// Download queue: stopping, excluding, emptying, stuck downloads and stories that keep failing.
// Run: node tests/test_queue.js
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const same = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);
const { JSDOM } = require("jsdom");

const EXT = path.resolve(__dirname, "..");
const ffnPage = (n, count) => `<html><head><title>T</title></head><body>
<div id="pre_story_links"><a href="/book/">Books</a> > <a href="/book/Harry-Potter/">Harry Potter</a></div>
<div id="profile_top"><b class="xcontrast_txt">Story</b> By: <a class="xcontrast_txt" href="/u/1/B">B</a>
<div class="xcontrast_txt">Sum</div>
<span class="xgray xcontrast_txt">Rated: Fiction T - English - Drama - Chapters: ${count} - Words: 9,000 - Published: <span data-xutime="1600000000">y</span> - id: 2</span></div>
<select id="chap_select">${Array.from({ length: count }, (_, i) => `<option value="${i + 1}">${i + 1}. K ${i + 1}</option>`).join("")}</select>
<div id="storytext"><p>Kapitel ${n}</p></div></body></html>`;

/** sids: "hang" → chapter 2 never answers; "gone" → 404; everything else: 3 chapters. */
function world(stored = {}) {
  const w = new JSDOM("<html></html>", { url: "moz-extension://test/bg.html", runScripts: "outside-only" }).window;
  w.Response = Response;
  for (const f of ["lib/parsers.js", "lib/i18n.js", "lib/queue.js"]) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
  const env = { saved: [], fetched: [], store: { ...stored } };
  const fetchImpl = async url => {
    env.fetched.push(url);
    const m = url.match(/\/s\/(\d+)\/(\d+)\//);
    const sid = m[1], n = +m[2];
    if (sid === "404") return new Response("nope", { status: 404 });
    if (sid === "999" && n >= 2) return new Promise(() => {});          // hangs forever
    return new Response(ffnPage(n, 3), { status: 200 });
  };
  const api = async (method, p, body) => {
    if (p.startsWith("/api/lookup")) return { exists: false };
    if (method === "POST" && p === "/api/stories") { env.saved.push(body); return { id: env.saved.length, created: true, chapter_count: 3, new_chapters: 3 }; }
    throw new Error("unexpected " + p);
  };
  const storage = { get: async () => env.store, set: async o => Object.assign(env.store, o) };
  env.queue = w.FanshelfQueue.create({ api, fetchImpl, getT: () => w.FanshelfI18n.make("de"), storage, gapMs: [0, 0],
    sleep: () => Promise.resolve(), stallMs: 2500 });
  return env;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
const job = (env, sid) => env.queue.snapshot().jobs.find(j => j.sid === sid);
const until = async (fn, ms = 8000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) throw new Error("timeout"); await wait(10); } };

(async () => {
  // ---------- 1. a stuck download is given up, the lane goes on ----------
  {
    const env = world();
    env.queue.add([{ site: "ffnet", sid: "999", title: "Hängt" }, { site: "ffnet", sid: "100", title: "Gut" }]);
    await env.queue.whenIdle();
    assert.strictEqual(job(env, "999").status, "error");
    assert.strictEqual(job(env, "999").error, "stalled");
    assert.strictEqual(job(env, "100").status, "done");
    same(env.saved.map(s => s.title), ["Story"], "only the good one saved");
    console.log("✓ Queue: stuck download given up after the stall time, the next one runs");
  }
  // ---------- 2. stop a running download ----------
  {
    const env = world();
    env.queue.add([{ site: "ffnet", sid: "999", title: "Hängt" }, { site: "ffnet", sid: "101" }]);
    await until(() => job(env, "999").status === "running" && env.fetched.length >= 2);
    env.queue.remove(job(env, "999").id);
    await env.queue.whenIdle();
    assert.strictEqual(job(env, "999").status, "cancelled");
    assert.strictEqual(job(env, "101").status, "done");
    assert.strictEqual(env.saved.length, 1);
    // try again → queued again
    env.queue.retry(job(env, "999").id);
    assert.strictEqual(job(env, "999").status === "queued" || job(env, "999").status === "running", true);
    env.queue.clearAll();
    await env.queue.whenIdle();
    console.log("✓ Queue: a running download can be stopped (→ cancelled, nothing saved), retry works");
  }
  // ---------- 3. exclude: gone, never again (also not by the crawler), allow again ----------
  {
    const env = world();
    env.queue.add([{ site: "ffnet", sid: "999", title: "Endlos" }]);
    await until(() => job(env, "999") && job(env, "999").status === "running");
    env.queue.block(job(env, "999").id);
    await env.queue.whenIdle();
    assert.strictEqual(job(env, "999"), undefined, "excluded story gone from the list");
    same(env.queue.snapshot().blocked.map(b => [b.key, b.title]), [["ffnet:999", "Endlos"]]);
    assert.strictEqual(env.queue.add([{ site: "ffnet", sid: "999" }], { source: "crawler" }), 0);
    assert.strictEqual(env.queue.add([{ site: "ffnet", sid: "999" }], { source: "button" }), 0);
    await wait(450);                                                   // stored (bundled write)
    const again = world(env.store);                                    // Firefox restart
    await again.queue.load();
    assert.strictEqual(again.queue.add([{ site: "ffnet", sid: "999" }]), 0, "still excluded after a restart");
    again.queue.unblock("ffnet:999");
    assert.strictEqual(again.queue.snapshot().blocked.length, 0);
    assert.strictEqual(again.queue.add([{ site: "ffnet", sid: "999" }]), 1, "allowed again");
    again.queue.clearAll();
    await again.queue.whenIdle();
    console.log("✓ Queue: exclude stops and removes a story, blocks every new attempt (also after a restart), allow again");
  }
  // ---------- 4. empty the queue ----------
  {
    const env = world();
    env.queue.add([{ site: "ffnet", sid: "999" }, { site: "ffnet", sid: "102" }, { site: "ffnet", sid: "103" }]);
    await until(() => job(env, "999").status === "running");
    env.queue.clearAll();
    await env.queue.whenIdle();
    same(env.queue.snapshot().jobs, [], "everything gone");
    assert.strictEqual(env.saved.length, 0);
    console.log("✓ Queue: “empty queue” stops the running download and discards everything");
  }
  // ---------- 5. no endless loop: the crawler gives up on a story that keeps failing ----------
  {
    const env = world();
    for (let i = 0; i < 3; i++) {
      assert.strictEqual(env.queue.add([{ site: "ffnet", sid: "404" }], { source: "crawler" }), 1, "attempt " + (i + 1));
      await env.queue.whenIdle();
      assert.strictEqual(job(env, "404").status, "error");
    }
    assert.strictEqual(env.queue.add([{ site: "ffnet", sid: "404" }], { source: "crawler" }), 0, "4th crawler attempt refused");
    assert.strictEqual(env.queue.add([{ site: "ffnet", sid: "404" }], { source: "button" }), 1, "a manual click still works");
    await env.queue.whenIdle();
    console.log("✓ Queue: after 3 failures in a row the crawler no longer re-queues a story; a click still does");
  }
  console.log("All queue tests passed.");
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
