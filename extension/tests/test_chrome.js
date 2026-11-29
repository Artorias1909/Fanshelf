// Chrome build (Manifest V3): builds dist/chrome and runs its service worker the way Chrome does –
// no DOM (no document/window), only chrome.* with Promises, messages answered through sendResponse,
// scripts loaded with importScripts – against the real Fanshelf server.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const { execFileSync } = require("child_process");
const { startServer, deliver, unwrapMsg } = require("./harness");

const EXT = path.resolve(__dirname, "..");
const OUT = path.join(EXT, "dist", "chrome");

const ao3Work = n => `<html><body>
<dl class="work meta group"><dd class="rating tags"><a class="tag">General Audiences</a></dd>
<dd class="fandom tags"><a class="tag">Harry Potter - J. K. Rowling</a></dd><dd class="language">English</dd>
<dd class="stats"><dl class="stats"><dd class="published">2026-01-01</dd><dd class="words">3,000</dd><dd class="chapters">${n}/${n}</dd></dl></dd></dl>
<div id="workskin"><div class="preface group"><h2 class="title heading">Chrome Story</h2>
<h3 class="byline heading"><a rel="author" href="/users/c/pseuds/c">c</a></h3></div>
<div id="chapters">${Array.from({ length: n }, (_, i) => `<div class="chapter" id="chapter-${i + 1}">
<div class="chapter preface group"><h3 class="title"><a>Chapter ${i + 1}</a></h3></div>
<div class="userstuff module" role="article"><h3 class="landmark heading">Chapter Text</h3><p>Text ${i + 1}</p></div></div>`).join("")}
</div></div></body></html>`;

const tagPage = `<html><body><div id="main"><h2 class="heading">1 - 2 of 2 Works in Time Travel</h2><ol class="work index group">
${[[901, "Harry Potter/Hermione Granger"], [902, "Draco Malfoy/Harry Potter"]].map(([id, rel]) => `<li id="work_${id}" class="work blurb group">
<div class="header module"><h4 class="heading"><a href="/works/${id}">Work ${id}</a> by <a rel="author" href="/users/x">x</a></h4>
<h5 class="fandoms heading"><a class="tag">Harry Potter - J. K. Rowling</a></h5></div>
<ul class="tags commas"><li class="relationships"><a class="tag">${rel}</a></li></ul>
<dl class="stats"><dd class="words">40,000</dd><dd class="chapters">3/3</dd></dl></li>`).join("")}</ol></div></body></html>`;

function fakeSite(url) {
  const u = new URL(url);
  const html = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html" } });
  if (u.hostname === "archiveofourown.org" && u.pathname === "/works/7001") return html(ao3Work(3));
  if (u.hostname === "archiveofourown.org" && u.pathname === "/tags/Time%20Travel/works") return html(tagPage);
  return html("nope", 500);
}

(async () => {
  // ---------- build ----------
  execFileSync(process.execPath, [path.join(EXT, "scripts", "build-chrome.js")], { stdio: "ignore" });
  const manifest = JSON.parse(fs.readFileSync(path.join(OUT, "manifest.json"), "utf8"));
  const fx = require("../manifest.json");
  assert.strictEqual(manifest.manifest_version, 3);
  assert.strictEqual(manifest.version, fx.version, "same version as Firefox");
  assert(!manifest.browser_action && manifest.action && manifest.action.default_popup);
  assert(!manifest.permissions.some(p => p.includes("://")), "hosts only in host_permissions");
  assert(manifest.host_permissions.includes("*://archiveofourown.org/*"));
  const referenced = [manifest.background.service_worker, manifest.action.default_popup,
    ...Object.values(manifest.icons), ...manifest.content_scripts.flatMap(c => c.js)];
  for (const f of referenced) assert(fs.existsSync(path.join(OUT, f)), "missing in the build: " + f);
  assert(Object.values(manifest.icons).every(f => f.endsWith(".png")), "Chrome needs raster icons");
  const popupHtml = fs.readFileSync(path.join(OUT, manifest.action.default_popup), "utf8");
  for (const m of popupHtml.matchAll(/src="([^"]+)"/g)) assert(fs.existsSync(path.join(OUT, "popup", m[1])), "popup: " + m[1]);
  console.log("✓ Chrome build: Manifest V3 from manifest.json, all files present, PNG icons");

  // ---------- service worker without DOM ----------
  const server = await startServer("");
  const storage = {}, notes = [], intervals = [], timers = new Set();
  let listener = null;
  const noReceiver = async () => { throw new Error("Could not establish connection. Receiving end does not exist."); };
  const chrome = {
    runtime: {
      id: "fanshelftest", getManifest: () => manifest, getURL: p => "chrome-extension://fanshelftest/" + p,
      sendMessage: noReceiver, onMessage: { addListener: fn => (listener = fn) }, getPlatformInfo: async () => ({ os: "linux" }),
    },
    storage: { local: {
      get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in storage).map(k => [k, storage[k]])),
      set: async o => { Object.assign(storage, JSON.parse(JSON.stringify(o))); },
    } },
    alarms: { create: () => {}, get: async () => undefined, onAlarm: { addListener: () => {} } },
    notifications: { create: async (id, o) => { notes.push([id, o]); return id; }, clear: async () => true, onClicked: { addListener: () => {} } },
    tabs: { query: async () => [], sendMessage: noReceiver, create: async () => ({ id: 99 }), update: async () => ({}), get: async () => ({}), remove: async () => {} },
    windows: { update: async () => ({}) },
  };
  const ctx = {
    // what a service worker has (but no document, window, Buffer or require)
    chrome, console, URL, URLSearchParams, AbortController, Response, Headers, TextDecoder, TextEncoder, structuredClone,
    atob, btoa, crypto, queueMicrotask, Blob,
    fetch: (url, opts) => (String(url).startsWith(server.base) ? fetch(url, opts) : Promise.resolve(fakeSite(String(url)))),
    setTimeout: (fn, ms, ...a) => { const h = setTimeout(fn, ms >= 10000 || ms === 3000 ? ms : 1, ...a); timers.add(h); return h; },
    clearTimeout: h => clearTimeout(h),
    setInterval: (fn, ms) => { intervals.push(ms); return 0; },
    clearInterval: () => {},
  };
  ctx.self = ctx;
  ctx.importScripts = (...files) => {
    for (const f of files) vm.runInContext(fs.readFileSync(path.join(OUT, f), "utf8"), ctx, { filename: f });
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(OUT, manifest.background.service_worker), "utf8"), ctx, { filename: "background-sw.js" });

  assert.strictEqual(typeof ctx.document, "undefined");
  assert.strictEqual(ctx.browser, chrome, "browser.* falls back to chrome.*");
  assert.strictEqual(ctx.FanshelfEnv.isServiceWorker, true);
  assert.strictEqual(typeof ctx.DOMParser, "function", "DOMParser from vendor/dom.js");
  assert(listener, "message listener registered right at the start");
  assert(intervals.includes(20000), "keepalive while busy");
  const bg = ctx.__fanshelfBg;
  await bg.configReady;
  console.log("✓ Service worker starts without a DOM (importScripts, browser → chrome, DOMParser, keepalive)");

  // ---------- messages: sendResponse, errors, foreign messages ----------
  const raw = (msg, sender) => deliver(listener, msg, sender);
  const send = async (msg, sender = { url: "chrome-extension://fanshelftest/popup/popup.html" }) => unwrapMsg(await raw(msg, sender));
  assert.strictEqual(await raw({ type: "notForUs" }, {}), undefined, "foreign messages stay unanswered");
  assert.strictEqual(await send({ type: "pair", server: server.base, token: "falsch" }, { url: server.base + "/" }), false);
  assert.strictEqual(await send({ type: "pair", server: server.base, token: server.token }, { url: server.base + "/" }), true);
  assert.strictEqual(storage.token, server.token);
  const st = await send({ type: "status" });
  assert.strictEqual(st.connected, true); assert.strictEqual(st.version, fx.version);
  const bad = await raw({ type: "alias", id: 424242, site: "ao3", sid: "1", url: "x" }, { url: "chrome-extension://fanshelftest/popup/popup.html" });
  assert(bad && typeof bad.__fanshelfError === "string", "errors travel as a marker");
  await assert.rejects(send({ type: "alias", id: 424242, site: "ao3", sid: "1", url: "x" }), /./, "and are thrown again");
  console.log("✓ Messages through sendResponse: pairing, status, errors back to the sender, foreign messages ignored");

  // ---------- a message right after a (re)start waits for the configuration ----------
  const answer = new Promise(resolve => listener({ type: "status" }, {}, resolve));
  assert.strictEqual(typeof answer.then, "function");
  assert.strictEqual((await answer).connected, true);

  // ---------- download with the bundled DOMParser ----------
  const q = await send({ type: "enqueue", items: [{ site: "ao3", sid: "7001", title: "Chrome Story" }] });
  assert.strictEqual(q.added, 1);
  await bg.queue.whenIdle();
  const story = (await server.api("GET", "/api/stories")).find(s => s.sid === "7001");
  assert(story, "story saved"); assert.strictEqual(story.chapter_count, 3); assert.strictEqual(story.title, "Chrome Story");
  console.log("✓ Download in the service worker: AO3 page parsed with linkedom, 3 chapters saved");

  // ---------- Discover list ----------
  const dc = await send({ type: "discover", requests: [{ url: "https://archiveofourown.org/tags/Time%20Travel/works?page=1", pages: 1 }] },
    { url: server.base + "/discover", tab: { id: 5 } });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(dc.items.map(i => i.sid).sort())), ["901", "902"], JSON.stringify(dc));
  assert.strictEqual(bg.work.discover, 0, "no longer counted as busy");
  console.log("✓ Discover in the service worker: AO3 list parsed, work counter back at 0");

  server.kill();
  for (const h of timers) clearTimeout(h);
  console.log("All Chrome tests passed.");
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
