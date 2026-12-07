// End-to-end test of the crawler: real Fanshelf server + background.js in jsdom,
// AO3/FF.net are simulated with rebuilt pages.
// Run: FANSHELF_SERVER=/path/to/Fanshelf npm test
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const { spawn, execFileSync } = require("child_process");
const { JSDOM } = require("jsdom");

const { SERVER_DIR, PYTHON } = require("./env");
const { deliver, unwrapMsg } = require("./harness");
const EXT = path.resolve(__dirname, "..");
const PORT = 7000 + Math.floor(Math.random() * 900);
const BASE = `http://127.0.0.1:${PORT}`;

// ---------- fixtures ----------
const ao3Work = (chapters, total, series = "") => `<html><body>
<dl class="work meta group">${series}<dd class="rating tags"><a class="tag">General Audiences</a></dd>
<dd class="fandom tags"><a class="tag">Harry Potter - J. K. Rowling</a></dd><dd class="language">English</dd>
<dd class="stats"><dl class="stats"><dd class="published">2026-01-01</dd><dt class="status">Updated:</dt><dd class="status">2026-11-27</dd>
<dd class="words">3,000</dd><dd class="chapters">${chapters}/${total}</dd><dd class="kudos">42</dd><dd class="hits">1,000</dd></dl></dd></dl>
<div id="workskin"><div class="preface group"><h2 class="title heading">AO3 Story</h2>
<h3 class="byline heading"><a rel="author" href="/users/a/pseuds/a">a</a></h3></div>
<div id="chapters">${Array.from({ length: chapters }, (_, i) => `<div class="chapter" id="chapter-${i + 1}">
<div class="chapter preface group"><h3 class="title"><a>Chapter ${i + 1}</a></h3></div>
<div class="userstuff module" role="article"><h3 class="landmark heading">Chapter Text</h3><p>Text ${i + 1}</p></div></div>`).join("")}
</div></div></body></html>`;

const ffnPage = (n, count) => `<html><body>
<div id="pre_story_links"><a href="/book/">Books</a> > <a href="/book/Harry-Potter/">Harry Potter</a></div>
<div id="profile_top"><b class="xcontrast_txt">FFN Story</b> By: <a class="xcontrast_txt" href="/u/1/B">B</a>
<div class="xcontrast_txt">Sum</div>
<span class="xgray xcontrast_txt">Rated: Fiction T - English - Drama - Chapters: ${count} - Words: 9,000 - Updated: <span data-xutime="1764000000">x</span> - Published: <span data-xutime="1600000000">y</span> - id: 2</span></div>
<select id="chap_select">${Array.from({ length: count }, (_, i) => `<option value="${i + 1}">${i + 1}. Kap ${i + 1}</option>`).join("")}</select>
<div id="storytext"><p>FFN Kapitel ${n}</p></div></body></html>`;

const requests = [];
function fakeSite(url) {
  requests.push(url);
  const u = new URL(url);
  const html = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html" } });
  if (u.hostname === "archiveofourown.org") {
    if (u.pathname === "/works/101") return html(ao3Work(u.searchParams.get("view_full_work") ? 3 : 3, 5)); // 2 → 3
    if (u.pathname === "/works/102") return html(ao3Work(2, 2, `<dd class="series"><span class="series"><span class="position">Part 1 of <a href="/series/501">Testserie</a></span></span></dd>`)); // unchanged, in a series
    if (u.pathname === "/series/501") return html(`<html><body><h2 class="heading">Testserie</h2><dl class="series meta group"><dd><dl class="stats"><dt class="works">Works:</dt><dd>2</dd><dt>Complete:</dt><dd>Yes</dd></dl></dd></dl>
      <ul class="series work index group"><li id="work_102" class="work"><h4 class="heading"><a href="/works/102">AO3 Story</a></h4></li><li id="work_888" class="work"><h4 class="heading"><a href="/works/888">Teil Zwei</a></h4></li></ul></body></html>`);
    if (u.pathname === "/works/103") return html("<html><body>Error 404</body></html>", 404);              // deleted
    if (u.pathname === "/tags/Time%20Travel/works") return html(tagPage(searchWorks));                    // saved search
  }
  if (u.hostname === "www.fanfiction.net") {
    const m = u.pathname.match(/^\/s\/(\d+)\/(\d+)/);
    if (m && m[1] === "201") return html(ffnPage(+m[2], 3));                                               // 1 → 3
    if (m && m[1] === "202") return html("<html><head><title>Just a moment...</title></head><body>challenge-platform</body></html>", 403);
  }
  return html("nope", 500);
}

// AO3 tag page for the saved-search check: works with category + pairing
let searchWorks = [[301, "F/M", "Harry Potter/Hermione Granger"], [302, "M/M", "Draco Malfoy/Harry Potter"]];
const tagPage = works => `<html><body><div id="main"><h2 class="heading">1 - ${works.length} of ${works.length} Works in Time Travel</h2><ol class="work index group">
${works.map(([id, cat, rel]) => `<li id="work_${id}" class="work blurb group"><div class="header module"><h4 class="heading"><a href="/works/${id}">Work ${id}</a> by <a rel="author" href="/users/x">x</a></h4>
<h5 class="fandoms heading"><a class="tag">Harry Potter - J. K. Rowling</a></h5><ul class="required-tags"><li><span class="rating" title="Teen And Up Audiences"></span></li><li><span class="category" title="${cat}"></span></li></ul></div>
<ul class="tags commas"><li class="relationships"><a class="tag">${rel}</a></li></ul><dl class="stats"><dd class="words">40,000</dd><dd class="chapters">3/3</dd></dl></li>`).join("")}</ol></div></body></html>`;

// ---------- server with a prepared database ----------
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanshelf-test-"));
execFileSync(PYTHON, ["-c", `
import sys, sqlite3; sys.path.insert(0, ${JSON.stringify(SERVER_DIR)})
from core.db import Library
lib = Library(${JSON.stringify(dataDir + "/library.db")})
def add(site, sid, n, status="in_progress"):
    lib.upsert_story(dict(site=site, sid=sid, url="x", title=f"{site}-{sid}", status=status, updated="2026-11-20",
        chapters=[dict(title=f"C{i+1}", html=f"<p>{i}</p>") for i in range(n)], **({"series": []} if site == "ao3" else {})))
add("ao3", "101", 2); add("ao3", "102", 2); add("ao3", "103", 1)
add("ffnet", "201", 1); add("ffnet", "202", 1)
add("ao3", "104", 4, status="complete")   # complete, fresh → not due
lib.conn.execute("UPDATE stories SET last_checked = 0 WHERE sid != '104'"); lib.conn.commit()
`]);
const server = spawn(PYTHON, [path.join(SERVER_DIR, "fanshelf.py"), "--port", String(PORT), "--data-dir", dataDir, "--quiet"],
  { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, FANSHELF_UPDATE_URL: "" } });
const token = () => JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8")).token;
const api = async (method, p, body) => (await fetch(BASE + p, { method, headers: { "X-Fanshelf-Token": token(), "Content-Type": "application/json" },
  body: body ? JSON.stringify(body) : undefined })).json();

(async () => {
  for (let i = 0; i < 50; i++) { try { await fetch(BASE + "/api/health"); break; } catch { await new Promise(r => setTimeout(r, 100)); } }
  await api("PATCH", "/api/settings", { language: "en" });

  // ---------- background.js in jsdom with a browser mock ----------
  const dom = new JSDOM("<html><body></body></html>", { url: "moz-extension://test/_generated_background_page.html", runScripts: "outside-only" });
  const w = dom.window;
  const storage = {}, notes = [], alarms = [];
  w.browser = {
    runtime: { getManifest: () => ({ version: "2.0.0" }), getURL: p => "moz-extension://test/" + p, sendMessage: async () => undefined,
               onMessage: { addListener: fn => (w.__onMessage = fn) } },
    storage: { local: { get: async keys => Object.fromEntries(keys.filter(k => k in storage).map(k => [k, storage[k]])),
                        set: async o => Object.assign(storage, o) } },
    alarms: { create: (n, o) => alarms.push([n, o]), onAlarm: { addListener: () => {} } },
    notifications: { create: (id, o) => notes.push([id, o]), onClicked: { addListener: () => {} }, clear: () => {} },
    tabs: { create: () => {}, query: async () => [], sendMessage: async () => undefined },
  };
  w.fetch = async (url, opts) => (String(url).startsWith(BASE) ? fetch(url, opts) : fakeSite(String(url)));
  w.Response = Response;
  const realTimeout = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...a) => realTimeout(fn, ms >= 10000 || ms === 3000 ? ms : 1, ...a); // skip pauses
  for (const f of ["lib/compat.js", "lib/parsers.js", "lib/i18n.js", "lib/queue.js", "lib/crawler.js", "lib/cfrecover.js", "background.js"]) w.eval(fs.readFileSync(path.join(EXT, f), "utf8"));
  const bg = w.__fanshelfBg;
  await bg.loadConfig();
  await bg.configReady;
  assert.strictEqual(JSON.stringify(alarms.at(-1)), JSON.stringify(["crawl", { delayInMinutes: 1, periodInMinutes: 5 }]));

  const send = async (msg, sender) => unwrapMsg(await deliver(w.__onMessage, msg, sender));
  // pairing only from localhost pages
  assert.strictEqual(await send({ type: "pair", server: BASE, token: token() }, { url: "https://evil.example/" }), false);
  assert.strictEqual(await send({ type: "pair", server: BASE, token: "falsch" }, { url: BASE + "/" }), false);
  assert.strictEqual(await send({ type: "pair", server: BASE, token: token() }, { url: BASE + "/" }), true);
  assert.strictEqual(storage.token, token());

  // ---------- crawl ----------
  await bg.crawl();
  await bg.queue.whenIdle();                 // updates go through the download queue
  await new Promise(r => setTimeout(r, 50)); // notification after idle
  const stories = await api("GET", "/api/stories");
  const by = sid => stories.find(s => s.sid === sid);
  assert.strictEqual(by("101").chapter_count, 3, "AO3 update downloaded");
  assert.strictEqual(by("102").chapter_count, 2); assert.strictEqual(by("102").remote_chapters, 2);
  assert.strictEqual(by("102").reception.stats.kudos, 42, "public numbers stored while checking");
  assert.strictEqual(by("102").reception.stats.hits, 1000);
  assert.strictEqual(by("103").check_error, "not_found", "deleted work marked");
  assert.strictEqual(by("201").chapter_count, 3, "FF.net update downloaded");
  assert(requests.includes("https://www.fanfiction.net/s/201/2/") && requests.includes("https://www.fanfiction.net/s/201/3/"));
  assert.strictEqual(by("202").chapter_count, 1);
  assert.strictEqual(by("202").check_error, null, "Cloudflare → not marked as checked");
  assert(!requests.some(u => u.includes("/works/104")), "complete story not checked");
  assert(storage.pausedUntil.ffnet > Date.now(), "FF.net paused after Cloudflare");

  // series info fetched while checking
  const series = await api("GET", "/api/series");
  assert.strictEqual(series.length, 1);
  assert.strictEqual(series[0].name, "Testserie"); assert.strictEqual(series[0].complete, true);
  assert.strictEqual(JSON.stringify(series[0].works.map(w => [w.sid, w.part, !!w.story_id])), JSON.stringify([["102", 1, true], ["888", 2, false]]));
  assert.strictEqual(requests.filter(u => u.includes("/series/501")).length, 1, "series loaded only once");

  const status = await api("GET", "/api/crawl/status");
  assert.strictEqual(status.report.checked, 3);
  assert.strictEqual(status.report.errors, 2);  // 404 + Cloudflare
  assert.strictEqual(status.report.updated, 2);
  assert.strictEqual(JSON.stringify(status.report.paused), '["ffnet"]');
  assert.strictEqual(status.due, 1, "only the Cloudflare story stays due");

  // notifications in the app language (en)
  assert.strictEqual(notes.length, 2);
  assert(notes.every(([, o]) => o.title.startsWith("New chapters:")), JSON.stringify(notes));

  // queue: both updates done as crawler jobs
  const jobs = bg.queue.snapshot().jobs;
  assert.strictEqual(JSON.stringify(jobs.map(j => [j.site, j.sid, j.source, j.status])),
    JSON.stringify([["ao3", "101", "crawler", "done"], ["ffnet", "201", "crawler", "done"]]));

  // second run: FF.net paused, so no FF.net request
  const before = requests.length;
  await bg.crawl();
  await bg.queue.whenIdle();
  assert.strictEqual(requests.slice(before).filter(u => u.includes("fanfiction.net")).length, 0);

  // crawler off → no automatic run
  await api("PATCH", "/api/settings", { crawl_enabled: false });
  const before2 = requests.length;
  await bg.crawl();
  assert.strictEqual(requests.length, before2);

  // the second run didn't load the series again (fresh)
  assert.strictEqual(requests.filter(u => u.includes("/series/501")).length, 1);

  // ---------- saved Discover search: checked by the crawler, new hits reported ----------
  await api("PATCH", "/api/settings", { crawl_enabled: true });
  await api("PUT", "/api/taste", { categories: ["M/M"] });
  const search = await api("POST", "/api/searches", { name: "Time travel", notify: true, spec: { site: "ao3", include: ["Time Travel"] } });
  const notesBefore = notes.length;
  await bg.crawl();
  const tagUrl = requests.filter(u => u.includes("/tags/Time%20Travel/works")).at(-1);
  assert(tagUrl && tagUrl.includes("excluded_tag_names%5D=M%2FM"), "taste exclusions go into the AO3 address: " + tagUrl);
  let listed = (await api("GET", "/api/searches"))[0];
  assert.strictEqual(listed.hits, 1, "M/M work hidden by the taste profile");
  assert.strictEqual(notes.length, notesBefore, "first run = baseline, no notification");
  // a week later there is a new work
  searchWorks = [...searchWorks, [303, "Gen", ""]];
  execFileSync(PYTHON, ["-c", `import sqlite3; c = sqlite3.connect(${JSON.stringify(dataDir + "/library.db")}); c.execute("UPDATE saved_searches SET last_run = 1"); c.commit()`]);
  await bg.crawl();
  listed = (await api("GET", "/api/searches"))[0];
  assert.deepStrictEqual([listed.hits, listed.unseen], [2, 1]);
  const searchNote = notes.slice(notesBefore).find(([id]) => id.startsWith(`fs-search-${search.id}-`));
  assert(searchNote && searchNote[1].title === "Fanshelf: new suggestions (1)", JSON.stringify(notes.slice(notesBefore)));
  assert((await api("GET", "/api/crawl/status")).report.searches === 1, "report counts the checked search");
  await bg.crawl();
  assert.strictEqual(requests.filter(u => u.includes("/tags/Time%20Travel/works")).length, 2, "not due again right away");
  console.log("✓ Crawler: updates downloaded (AO3 + FF.net), unchanged, 404, Cloudflare pause, series fetched, report, notifications, on/off");
  console.log("✓ Saved searches: checked by the crawler with the taste profile, baseline, new hits reported once");
  server.kill();
})().catch(e => { console.error(e); server.kill(); process.exit(1); });
