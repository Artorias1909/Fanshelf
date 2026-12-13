// End-to-end: queue across several tabs, live state, author/series download, crossposts, errors + retry, library pages.
// Run: FANSHELF_SERVER=/path/to/Fanshelf node tests/test_e2e.js
const assert = require("assert");
const { startServer, createExtension, sleep } = require("./harness");

const AO3 = "https://archiveofourown.org", FFN = "https://www.fanfiction.net";

// ---------- simulated pages ----------
const ao3Work = (id, title, author, chapters, series = "") => `<html><body>
<dl class="work meta group"><dd class="fandom tags"><a class="tag">Harry Potter - J. K. Rowling</a></dd><dd class="language">English</dd>${series}
<dd class="stats"><dl class="stats"><dd class="published">2026-01-01</dd><dd class="words">5,000</dd><dd class="chapters">${chapters}/${chapters}</dd></dl></dd></dl>
<div id="workskin"><div class="preface group"><h2 class="title heading">${title}</h2>
<h3 class="byline heading"><a rel="author" href="/users/${author}/pseuds/${author}">${author}</a></h3></div>
<div id="chapters">${Array.from({ length: chapters }, (_, i) => `<div class="chapter"><div class="chapter preface group">
<h3 class="title">Chapter ${i + 1}</h3></div><div class="userstuff module" role="article"><p>${title} – Text ${i + 1}</p></div></div>`).join("")}
</div></div></body></html>`;
const ffnPage = (sid, n, count, title, author) => `<html><head><title>${title} Chapter ${n}</title></head><body>
<div id="pre_story_links"><a href="/book/">Books</a><a href="/book/Harry-Potter/">Harry Potter</a></div>
<div id="profile_top"><b class="xcontrast_txt">${title}</b><a class="xcontrast_txt" href="/u/77/${author}">${author}</a>
<div class="xcontrast_txt">Sum</div><span class="xgray xcontrast_txt">Rated: Fiction T - English - Chapters: ${count} - Words: 5,000 - Published: <span data-xutime="1600000000">x</span> - id: ${sid}</span></div>
${count > 1 ? `<select id="chap_select">${Array.from({ length: count }, (_, i) => `<option>${i + 1}. Kap ${i + 1}</option>`).join("")}</select>` : ""}
<div id="storytext"><p>${title} Kapitel ${n}</p></div></body></html>`;
const blurb = (id, title, author, ch, extra = "", fandom = "Harry Potter - J. K. Rowling") => `<li id="work_${id}" class="work blurb group"><div class="header module">
<h4 class="heading"><a href="/works/${id}">${title}</a> by <a rel="author" href="/users/${author}/pseuds/${author}">${author}</a></h4>
<h5 class="fandoms heading"><a class="tag">${fandom}</a></h5></div>${extra}
<dl class="stats"><dd class="chapters">${ch}/${ch}</dd></dl></li>`;
// preview data like on AO3 (rating, pairing, freeform tags, summary)
const previewHtml = `<ul class="required-tags"><li><span class="rating-explicit rating" title="Explicit"><span class="text">Explicit</span></span></li></ul>
<ul class="tags commas"><li class="relationships"><a class="tag">Harry Potter/Draco Malfoy</a></li>
<li class="freeforms"><a class="tag">Enemies to Lovers</a></li></ul>
<blockquote class="userstuff summary"><p>Ein Geheimnis <script>alert(1)</script>im Schloss.</p></blockquote>`;
const authorPage = (items, next, total) => `<html><head><title>writer - Works | Archive of Our Own</title></head><body><div id="main">
<h2 class="heading">1 - 2 of ${total} Works by writer</h2><ol class="work index group">${items.join("")}</ol>
${next ? `<ol class="pagination actions"><li class="next"><a href="${next}">Next →</a></li></ol>` : ""}</div></body></html>`;

const fail = new Set(["/works/4004"]);
const slow = new Map();   // path → delay in ms (real time)
function site(url) {
  const r = page(url);
  const p = new URL(url).pathname;
  if (r && slow.has(p)) r.delay = slow.get(p);
  return r;
}
function page(url) {
  const u = new URL(url);
  if (u.hostname === "archiveofourown.org") {
    const works = {
      "/works/2001": () => ao3Work(2001, "Zweiter Tab", "someone", 2),
      "/works/2002": () => ao3Work(2002, "Dritter Tab", "someone", 2),
      "/works/1002": () => ao3Work(1002, "Neues Werk", "writer", 3,
        `<dd class="series"><span class="series"><span class="position">Part 1 of <a href="/series/900">Saga</a></span></span></dd>`),
      "/works/3003": () => ao3Work(3003, "Shared Tale", "writer", 4),
      "/works/5005": () => ao3Work(5005, "Saga Teil Zwei", "writer", 1),
      "/works/4004": () => ao3Work(4004, "Wackelig", "someone", 1),
      "/works/6006": () => ao3Work(6006, "The Long Road", "SomeOne", 12),
      "/works/6007": () => ao3Work(6007, "Other Tale", "Writer B", 3),
      "/works/7001": () => ao3Work(7001, "Quills Erstes", "quill", 4),
      "/works/7002": () => ao3Work(7002, "Quills Zweites", "quill", 2),
      "/works/8601": () => ao3Work(8601, "HP Eins", "mixed", 1),
      "/works/8603": () => ao3Work(8603, "HP Zwei", "mixed", 1),
      "/works/8001": () => ao3Work(8001, "Aus dem Verlauf", "leser2", 2),
      "/works/9001": () => ao3Work(9001, "Vorschlag Eins", "fremd", 1),
      "/works/9201": () => ao3Work(9201, "Vorschau AO3", "fremd", 3),
      "/works/9301": () => ao3Work(9301, "Drachenfeuer", "sucher", 2),
    };
    // start page with a logged-in user and their history (for the import)
    if (u.pathname === "/") {
      return { status: 200, body: `<html><body><div id="header"><div id="greeting"><a href="/users/leser">Hi, leser!</a></div></div></body></html>` };
    }
    if (u.pathname === "/users/leser/readings") {
      const viewed = d => `<div class="user module group"><h4 class="viewed heading"><span>Last visited:</span> ${d} Visited 2 times</h4></div>`;
      return { status: 200, body: `<html><body><div id="main"><h2 class="heading">1 - 2 of 2 Readings</h2><ol class="reading work index group">
        ${blurb(7001, "Quills Erstes", "quill", 4, viewed("15 Nov 2026"))}${blurb(8001, "Aus dem Verlauf", "leser2", 2, viewed("10 Nov 2026"))}</ol></div></body></html>` };
    }
    // AO3 free-text search (Discover → Search): one new work, one already saved (7001)
    if (u.pathname === "/works/search") {
      return { status: 200, body: authorPage([blurb(9301, "Drachenfeuer", "sucher", 2), blurb(7001, "Quills Erstes", "quill", 4),
        blurb(9302, "Drachen Slash", "sucher", 2, `<ul class="required-tags"><li><span class="category" title="M/M"></span></li></ul>`)], null, 3) };
    }
    // AO3 tag page for "Discover"
    if (u.pathname === "/tags/Time%20Travel/works") {
      const ex = (cat, rels) => `<ul class="required-tags"><li><span class="rating" title="Teen And Up Audiences"></span></li><li><span class="category" title="${cat}"></span></li></ul>
        <ul class="tags commas">${rels.map(r => `<li class="relationships"><a class="tag">${r}</a></li>`).join("")}</ul>`;
      return { status: 200, body: authorPage([blurb(9101, "Zeit Eins", "a", 3, ex("F/M", ["Harry Potter/Hermione Granger"])),
        blurb(9102, "Zeit Slash", "b", 3, ex("M/M", ["Draco Malfoy/Harry Potter"])),
        blurb(9103, "Zeit Drei", "c", 3, ex("F/M", ["Ron Weasley/Hermione Granger", "Harry Potter/Hermione Granger"]))], null, 3) };
    }
    if (u.pathname.startsWith("/tags/") && u.pathname.endsWith("/works")) {
      return { status: 200, body: authorPage([blurb(7001, "Quills Erstes", "quill", 4), blurb(9001, "Vorschlag Eins", "fremd", 1, previewHtml)], null, 2) };
    }
    if (fail.has(u.pathname)) return { status: 500, body: "boom" };
    if (works[u.pathname]) return { status: 200, body: works[u.pathname]() };
    if (u.pathname === "/users/writer/works") {
      return u.searchParams.get("page") === "2"
        ? { status: 200, body: authorPage([blurb(3003, "Shared Tale", "writer", 4)], null, 3) }
        : { status: 200, body: authorPage([blurb(1001, "Altes Werk", "writer", 2), blurb(1002, "Neues Werk", "writer", 3)], "/users/writer/works?page=2", 3) };
    }
    if (u.pathname === "/users/mixed/works") {
      return { status: 200, body: authorPage([blurb(8601, "HP Eins", "mixed", 1), blurb(8602, "Naruto Eins", "mixed", 1, "", "Naruto"),
        blurb(8603, "HP Zwei", "mixed", 1, "", "Harry Potter (Movies)")], null, 3) };
    }
    if (u.pathname === "/users/quill/works") {
      return { status: 200, body: authorPage([blurb(7001, "Quills Erstes", "quill", 4), blurb(7002, "Quills Zweites", "quill", 2, previewHtml)], null, 2) };
    }
    if (u.pathname === "/series/900") {
      return { status: 200, body: `<html><body><h2 class="heading">Saga</h2><dl class="series meta group"><dd><dl class="stats">
        <dt class="works">Works:</dt><dd>2</dd><dt>Complete:</dt><dd>No</dd></dl></dd></dl><ul class="series work index group">
        ${blurb(1002, "Neues Werk", "writer", 3)}${blurb(5005, "Saga Teil Zwei", "writer", 1)}</ul></body></html>` };
    }
  }
  if (u.hostname === "www.fanfiction.net") {
    const m = u.pathname.match(/^\/s\/(\d+)\/(\d+)/);
    if (m && m[1] === "201") return { status: 200, body: ffnPage(201, +m[2], 3, "Erster Tab", "Ffn-Writer") };
    if (m && m[1] === "7201") return { status: 200, body: ffnPage(7201, +m[2], 3, "Vorschau Ffn", "Leser") };
    if (m && m[1] === "556") return { status: 200, body: ffnPage(556, +m[2], 2, "Ffn Neu", "Ffn-Writer") };
    if (/^\/s\/(555|600|601)\/1\/$/.test(u.pathname)) {
      return { status: 200, body: `<html><body><div id="pre_story_links"><a href="/book/">Books</a> » <a href="/book/Harry-Potter/">Harry Potter</a></div></body></html>` };
    }
    if (u.pathname === "/search/") {
      const z = (sid, title) => `<div class="z-list"><a class="stitle" href="/s/${sid}/1/X">${title}</a> by <a href="/u/9/x">x</a>
        <div class="z-indent z-padtop">Dragons<div class="z-padtop2 xgray">Harry Potter - Rated: T - English - Chapters: 3 - Words: 9,000 - Published: <span data-xutime='1600000000'>x</span></div></div></div>`;
      return { status: 200, body: `<html><head><title>FanFiction Search</title></head><body>${z(7301, "Drache Ffn Eins")}${z(7302, "Drache Ffn Zwei")}</body></html>` };
    }
    if (u.pathname === "/book/Harry-Potter/") {
      const z = (sid, title, gray, summary) => `<div class="z-list"><a class="stitle" href="/s/${sid}/1/X">${title}</a> by <a href="/u/9/x">x</a>
        <div class="z-indent z-padtop">${summary}<div class="z-padtop2 xgray">${gray}</div></div></div>`;
      return { status: 200, body: `<html><head><title>Harry Potter FanFiction Archive | FanFiction</title></head><body>
        <a href="/crossovers/Harry-Potter/224/">Crossovers</a>
        <select name="sortid"><option value="1">Sort: Update Date</option><option value="4">Favorites</option></select>
        <select name="censorid"><option value="10">Rating: All</option><option value="103">Rated K -&gt; T</option></select>
        <select name="characterid1"><option value="0">All</option><option value="1">Harry P.</option><option value="5">Hermione G.</option></select>
        <select name="characterid2"><option value="0">All</option><option value="1">Harry P.</option><option value="5">Hermione G.</option></select>
        <select name="_characterid1"><option value="0">Character</option><option value="1">Harry P.</option><option value="5">Hermione G.</option></select>
        <input type="checkbox" name="pm" value="1"><input type="checkbox" name="_pm" value="1">
        ${z(7101, "Zeitreise Eins", "Rated: T - English - Adventure - Chapters: 5 - Words: 60,000 - Favs: 9 - Published: <span data-xutime='1600000000'>x</span> - [Harry P., Hermione G.] - Complete", "Time travel adventure")}
        ${z(7102, "Zeitreise Slash", "Rated: T - English - Romance - Chapters: 5 - Words: 60,000 - Published: <span data-xutime='1600000000'>x</span> - [Harry P., Draco M.] Hermione G.", "HP/DM slash, time travel")}
        ${z(7103, "Zeitreise Drei", "Rated: T - English - Romance - Chapters: 5 - Words: 60,000 - Published: <span data-xutime='1600000000'>x</span> - [Ron W., Hermione G.] [Harry P., Luna L.]", "Time travel")}
        </body></html>` };
    }
    if (u.pathname.startsWith("/u/77")) {
      return { status: 200, body: `<html><head><title>Ffn-Writer | FanFiction</title></head><body>
        <div class="z-list mystories" data-category="Harry Potter" data-storyid="555" data-title="Shared Tale" data-chapters="5"><a class="stitle" href="/s/555/1/">Shared Tale</a></div>
        <div class="z-list mystories" data-category="Harry Potter" data-storyid="556" data-title="Ffn Neu" data-chapters="2"><a class="stitle" href="/s/556/1/">Ffn Neu</a></div>
        <div class="z-list favstories" data-storyid="999" data-title="Fremd"><a class="stitle" href="/s/999/1/">Fremd</a></div></body></html>` };
    }
  }
  return null;
}

(async () => {
  const server = await startServer(`
lib.upsert_story(dict(site="ao3", sid="1001", url="x", title="Altes Werk", author="writer", series=[], chapters=ch(2)))
lib.upsert_story(dict(site="ffnet", sid="555", url="https://www.fanfiction.net/s/555/1/", title="Shared Tale", author="writer", fandoms=["Harry Potter"], chapters=ch(5)))
lib.upsert_story(dict(site="ffnet", sid="600", url="x", title="The Long Road", author="Some One", fandoms=["Harry Potter"], chapters=ch(10)))
lib.upsert_story(dict(site="ffnet", sid="601", url="x", title="Other Tale", author="Writer A", fandoms=["Harry Potter"], chapters=ch(3)))
lib.upsert_story(dict(site="ao3", sid="7001", url="https://archiveofourown.org/works/7001", title="Quills Erstes", author="quill",
    author_url="https://archiveofourown.org/users/quill/pseuds/quill", fandoms=["Harry Potter - J. K. Rowling"], series=[], chapters=ch(2),
    tags={"relationships": ["Draco Malfoy/Harry Potter"], "freeform": ["Fluff"]}))
`);
  const ext = await createExtension(server, site);
  const { until, log } = ext;
  try {
    // ================= 1) several clicks in several tabs → AO3 and FF.net in parallel, one after another per site =================
    const tA = await ext.openTab(`${FFN}/s/201/1/Erster-Tab`, ffnPage(201, 1, 3, "Erster Tab", "Ffn-Writer"));
    const tB = await ext.openTab(`${AO3}/works/2001`, ao3Work(2001, "Zweiter Tab", "someone", 2));
    const tC = await ext.openTab(`${AO3}/works/2002`, ao3Work(2002, "Dritter Tab", "someone", 2));
    for (const tb of [tA, tB, tC]) await until(() => tb.ui() && tb.ui().label === "In Fanshelf speichern", 6000, "initial state");

    slow.set("/s/201/2/", 300); slow.set("/s/201/3/", 300);   // the first download takes a while
    const seqA = [];
    const rec = setInterval(() => { const u = tA.ui(); if (u && seqA.at(-1) !== u.label + "|" + u.pct) seqA.push(u.label + "|" + u.pct); }, 5);
    // record the history in tab C (intermediate states are short – check afterwards)
    const histC = [];
    const recC = setInterval(() => {
      const u = tC.ui(); if (!u) return;
      const snap = JSON.stringify({ head: u.qhead, label: u.label, items: u.qitems.map(i => i.cls),
                                    subQ: (u.qitems.find(i => i.cls === "queued") || {}).sub, info: u.info });
      if (histC.at(-1) !== snap) histC.push(snap);
    }, 3);
    tA.ui().main.click(); await sleep(5);
    tB.ui().main.click(); await sleep(5);
    tC.ui().main.click();
    await ext.bg.queue.whenIdle();
    await sleep(50);
    clearInterval(recC);   // tab A keeps recording until the button shows "Saved" (see below)
    const hist = histC.map(x => JSON.parse(x));
    // tab C saw: A (FF.net) and B (AO3) running at the same time, C waiting for AO3 at position 1 – with explanation and list
    const peak = hist.find(x => x.head === "Warteschlange · 2 aktiv · 1 wartend" && x.label === "In Warteschlange · Platz 1");
    assert(peak, "Zwischenstand in Tab C: " + histC.join("\n"));
    assert.deepStrictEqual(peak.items, ["running", "running", "queued"]);
    assert.strictEqual(peak.subQ, "wartet · Platz 1");
    assert(peak.info.includes("Startet automatisch"));
    await until(() => tA.ui().label === "Gespeichert" && tB.ui().label === "Gespeichert" && tC.ui().label === "Gespeichert", 6000, "all saved");
    await sleep(20);
    clearInterval(rec);    // only now: on a slow machine "Done!" → "Saved" can come after the queue is idle
    assert(seqA.some(l => /^Kapitel \d von 3\|[1-9]\d* %$/.test(l)), "progress in the button: " + seqA.join(", "));
    const doneAt = seqA.findIndex(l => l.startsWith("Fertig!"));
    assert(doneAt > 0, "done animation");
    assert.deepStrictEqual(seqA.slice(doneAt), ["Fertig!|", "Gespeichert|"], "\"Saved\" right after \"Done!\"");
    // AO3 doesn't wait for FF.net (parallel), within AO3 strictly one after another
    const idx = p => log.findIndex(e => e.url.includes(p));
    const lastIdx = p => log.map(e => e.url).reduce((m, u, i) => (u.includes(p) ? i : m), -1);
    assert(idx("/works/2001") < lastIdx("/s/201/"), "AO3 starts while FF.net is still loading");
    assert(lastIdx("/works/2001") < idx("/works/2002"), "AO3 jobs one after another");
    // loaded through open tabs (Cloudflare-safe), not directly from the background
    assert(log.filter(e => /\/s\/201\/|\/works\/200[12]/.test(e.url)).every(e => e.via === "tab"), "proxy through a tab");
    let lib = await server.api("GET", "/api/stories");
    assert(["201", "2001", "2002"].every(sid => lib.some(s => s.sid === sid)));
    assert.strictEqual(lib.find(s => s.sid === "201").chapter_count, 3);
    assert.strictEqual(tC.ui().qhead, "Warteschlange · 3 erledigt");
    tC.ui().qfoot.find(b => b.textContent === "Erledigte entfernen").click();
    await until(() => tC.ui().queueHidden, 3000, "queue cleared");
    console.log("✓ Several clicks: AO3 and FF.net in parallel, one after another per site, positions, progress %, queue in all tabs, proxy through a tab");

    // ================= 2) remove a waiting job =================
    const tD = await ext.openTab(`${AO3}/works/1002`, ao3Work(1002, "Neues Werk", "writer", 3));
    await until(() => tD.ui() && tD.ui().label === "In Fanshelf speichern");
    slow.set("/works/2001", 800);
    await ext.bgSend({ type: "enqueue", items: [{ site: "ao3", sid: "2001", title: "Zweiter Tab" }] });   // running (slow)
    tD.ui().main.click();
    await until(() => tD.ui().label === "In Warteschlange · Platz 1");
    const item = await until(() => tD.ui().qitems.find(i => i.cls === "queued"));
    item.btn.click();                                     // ✕
    await until(() => tD.ui().label === "In Fanshelf speichern", 4000, "back after removing");
    await ext.bg.queue.whenIdle();
    assert(!log.some(e => e.url.includes("/works/1002")), "removed job not downloaded");
    slow.clear();
    await ext.bgSend({ type: "queueClear" });
    console.log("✓ Remove a waiting job");

    // ================= 3) error + try again =================
    const tE = await ext.openTab(`${AO3}/works/4004`, ao3Work(4004, "Wackelig", "someone", 1));
    await until(() => tE.ui() && tE.ui().label === "In Fanshelf speichern");
    tE.ui().main.click();
    await until(() => tE.ui().label === "Nochmal versuchen", 5000, "error state");
    assert(tE.ui().info.includes("HTTP 500"), tE.ui().info);
    assert.strictEqual(tE.ui().qitems[0].cls, "error");
    fail.delete("/works/4004");
    tE.ui().main.click();
    await until(() => tE.ui().label === "Gespeichert", 6000, "saved after retrying");
    console.log("✓ Show an error and try again");

    // ================= 4) AO3 author download (2 pages, existing + crosspost) =================
    log.length = 0;
    const tF = await ext.openTab(`${AO3}/users/writer/works`, authorPage([], null, 0));
    await until(() => tF.ui() && tF.ui().label === "Alle Geschichten von writer", 4000, "author button");
    tF.ui().main.click();
    await until(() => tF.ui().label === "2 zur Warteschlange", 5000, "scan");
    assert.strictEqual(tF.ui().info, "3 gefunden · 2 neu · 0 mit neuen Kapiteln · 1 aktuell");
    assert(log.some(e => e.url.endsWith("/users/writer/works?page=2")), "pagination followed");
    tF.ui().main.click();
    await until(() => tF.ui().label === "2 Geschichten eingereiht", 3000);
    await ext.bg.queue.whenIdle(); await sleep(30);
    const jobs = (await ext.bgSend({ type: "queueState" })).jobs;
    assert.strictEqual(jobs.find(j => j.sid === "1002").status, "done");
    const shared = jobs.find(j => j.sid === "3003");
    assert.strictEqual(shared.status, "skipped"); assert.strictEqual(shared.result.reason, "linked");
    assert(!log.some(e => e.url.includes("/works/3003?view_full_work")), "crosspost not downloaded");
    lib = await server.api("GET", "/api/stories");
    assert.deepStrictEqual(lib.find(s => s.sid === "555").aliases.map(a => a.sid), ["3003"]);
    assert.strictEqual(lib.find(s => s.sid === "1002").series[0].name, "Saga");
    const note = ext.notifications.at(-1);
    assert.strictEqual(note.message, "1 gespeichert · 1 übersprungen · 0 Fehler");
    await until(() => tF.ui().qitems.some(i => i.cls === "skipped" && i.sub.includes("anderen Seite")));
    console.log("✓ AO3 author download: pagination, existing ones recognized, crosspost skipped + linked, summary notification");

    // ================= 4b) author download limited to one fandom =================
    assert.strictEqual(tF.ui().pickHidden, true, "one fandom only → no choice");
    const tM = await ext.openTab(`${AO3}/users/mixed/works`, authorPage([], null, 0));
    await until(() => tM.ui() && tM.ui().label === "Alle Geschichten von mixed", 4000, "author button");
    tM.ui().main.click();
    await until(() => tM.ui().label === "3 zur Warteschlange", 5000, "scan mixed");
    assert.strictEqual(tM.ui().pickHidden, false, "fandom choice shown");
    assert.strictEqual(JSON.stringify(tM.ui().pickOptions), '["Alle Fandoms (3)","Harry Potter (2)","Naruto (1)"]');
    const sel = tM.ui().pick;
    sel.value = "Harry Potter"; sel.dispatchEvent(new sel.ownerDocument.defaultView.Event("change"));
    await until(() => tM.ui().label === "2 zur Warteschlange", 2000, "filtered to the fandom");
    tM.ui().main.click();
    await until(() => tM.ui().label === "2 Geschichten eingereiht", 3000);
    assert.strictEqual(tM.ui().pickHidden, true);
    await ext.bg.queue.whenIdle(); await sleep(30);
    const mixedJobs = (await ext.bgSend({ type: "queueState" })).jobs.filter(j => j.sid.startsWith("860")).map(j => j.sid).sort();
    assert.strictEqual(JSON.stringify(mixedJobs), '["8601","8603"]', "only the Harry Potter stories queued");
    console.log("✓ AO3 author download limited to one fandom (choice under the button, AO3 name variants merged)");

    // ================= 5) FF.net author download + series =================
    const tG = await ext.openTab(`${FFN}/u/77/Ffn-Writer`, site(`${FFN}/u/77/Ffn-Writer`).body);
    await until(() => tG.ui() && tG.ui().label === "Alle Geschichten von Ffn-Writer");
    tG.ui().main.click();
    await until(() => tG.ui().label === "1 zur Warteschlange");
    assert.strictEqual(tG.ui().info, "2 gefunden · 1 neu · 0 mit neuen Kapiteln · 1 aktuell");
    tG.ui().main.click();
    await ext.bg.queue.whenIdle();
    lib = await server.api("GET", "/api/stories");
    assert.strictEqual(lib.find(s => s.sid === "556").chapter_count, 2);
    assert(!lib.some(s => s.sid === "999"), "favorites not downloaded");

    const tH = await ext.openTab(`${AO3}/series/900`, "<html><body><h2 class='heading'>Saga</h2></body></html>");
    await until(() => tH.ui() && tH.ui().label === "Ganze Serie laden");
    tH.ui().main.click();
    await until(() => tH.ui().label === "1 zur Warteschlange");
    tH.ui().main.click();
    await ext.bg.queue.whenIdle();
    const saga = (await server.api("GET", "/api/series")).find(x => x.name === "Saga");
    assert.strictEqual(saga.saved, 2);
    console.log("✓ FF.net author download (without favorites) and whole series");

    // ================= 6) crossposts on the single button =================
    const tI = await ext.openTab(`${AO3}/works/6006`, ao3Work(6006, "The Long Road", "SomeOne", 12));
    await until(() => tI.ui() && tI.ui().label === "Von AO3 aktualisieren (+2 Kap.)");
    assert(tI.ui().info.includes("Gespeichert von FanFiction.net"));
    tI.ui().main.click();
    await until(() => tI.ui().label === "Gespeichert", 6000);
    lib = await server.api("GET", "/api/stories");
    const merged = lib.find(s => s.title === "The Long Road");
    assert.deepStrictEqual([merged.site, merged.sid, merged.chapter_count, lib.filter(s => s.title === "The Long Road").length], ["ao3", "6006", 12, 1]);
    const tJ = await ext.openTab(`${AO3}/works/6007`, ao3Work(6007, "Other Tale", "Writer B", 3));
    await until(() => tJ.ui() && tJ.ui().label === "Trotzdem separat speichern");
    tJ.ui().action.click();
    await until(() => tJ.ui().label === "Schon gespeichert (FanFiction.net)");
    console.log("✓ Crossposts: linked automatically + longer version taken over, \"Same story\"");

    // ================= 7) change the language in the tool → all tabs right away =================
    await server.api("PATCH", "/api/settings", { language: "en" });
    await ext.bgSend({ type: "status" });        // happens e.g. when the library reloads (pairing)
    await until(() => tI.ui().label === "Saved" && tF.ui().label === "All stories by writer" && tH.ui().label === "Download whole series",
                3000, "English");
    await until(() => tF.ui().qhead.startsWith("Queue ·"));
    await server.api("PATCH", "/api/settings", { language: "de" });
    await ext.bgSend({ type: "status" });
    await until(() => tI.ui().label === "Gespeichert" && tF.ui().label === "Alle Geschichten von writer", 3000, "German");
    console.log("✓ Language change in the tool: all open tabs switched right away");

    // ================= 8) outdated server =================
    const realFetch = ext.bw.fetch;
    ext.bw.fetch = async (url, opts) => {
      if (String(url).endsWith("/api/extension/ping")) return new Response(JSON.stringify({ ok: true, settings: { language: "de" } }), { status: 200 });
      if (String(url).endsWith("/api/health")) return new Response(JSON.stringify({ app: "fanshelf", version: "2.1.0" }), { status: 200 });
      return realFetch(url, opts);
    };
    const tL = await ext.openTab(`${AO3}/users/writer/works`, authorPage([], null, 0));
    await until(() => tL.ui() && tL.ui().label === "Fanshelf-Server veraltet", 3000, "outdated");
    assert(tL.ui().info.includes("2.1.0") && tL.ui().info.includes("install.sh"), tL.ui().info);
    ext.bw.fetch = realFetch;                    // "update installed"
    tL.ui().main.click();                        // a click checks again
    await until(() => tL.ui().label === "Alle Geschichten von writer", 3000, "back to normal after the update");
    console.log("✓ An outdated server is recognized and reported clearly");

    // ================= 9) library: author profile, online work list, queue in the dashboard =================
    const libTab = await ext.openLibrary("/");
    await until(() => libTab.$$(".card").length > 5 && libTab.w.document.documentElement.dataset.fsExtension === "1", 6000, "library + bridge");
    (await until(() => libTab.$$(".author-link").find(b => b.textContent === "quill"), 3000, "author link")).click();
    await until(() => !libTab.$("#author-panel").hidden && libTab.text("#author-panel h2") === "quill", 3000, "profile");
    assert.strictEqual(libTab.$$(".card").length, 1, "only the author's stories");
    assert(libTab.w.location.search.includes("author=quill"));
    assert.strictEqual(libTab.$("#author-panel .author-links a").href, "https://archiveofourown.org/users/quill");
    assert(libTab.text("#author-panel .stats").includes("1 GESCHICHTEN".toLowerCase()) || libTab.text("#author-panel .stats").startsWith("1"));
    (await until(() => libTab.$$("#author-panel button").find(b => b.textContent === "Werkliste laden"), 3000, "scan button")).click();
    await until(() => libTab.text("#author-panel .online").includes("2 Werke online"), 6000, "work list");
    assert(libTab.text("#author-panel .online").includes("2 Werke online · 1 in deiner Bibliothek · 1 fehlen · 1 mit neuen Kapiteln"),
      libTab.text("#author-panel .online"));
    assert(log.some(e => e.url === `${AO3}/users/quill/works`), "work list loaded through the extension");
    assert.strictEqual(libTab.$$(".online-row").length, 2);
    assert(libTab.text(".online-row.update").includes("2 → 4"));
    // frequent tags: saved + still missing works, A/B = B/A
    const tagsText = libTab.text("#author-panel .top-tags");
    assert(tagsText.includes("aus 2 Werken (1 in deiner Bibliothek, 1 noch nicht geladen)"), tagsText);
    const pairChip = libTab.$$("#author-panel .top-tags .chip").find(c => c.textContent.startsWith("Draco Malfoy/Harry Potter"));
    assert(pairChip && pairChip.textContent.endsWith("2"), "pairing from both works: " + tagsText);
    // preview card of the missing work
    const prev = libTab.$$(".online-row.missing")[0];
    assert.strictEqual(prev.querySelector(".rating").textContent, "Explicit");
    assert(prev.querySelector(".rating").classList.contains("r-e"));
    assert(prev.textContent.includes("Enemies to Lovers") && prev.textContent.includes("Harry Potter/Draco Malfoy"), prev.textContent);
    assert.strictEqual(prev.querySelector(".oc-summary").textContent, "Ein Geheimnis im Schloss.", "summary as text only");
    assert(!prev.querySelector("script"), "no HTML from the preview");
    // tag filter: library and online list show only matching ones
    libTab.$$("#author-panel .top-tags .chip").find(c => c.textContent.startsWith("Enemies to Lovers")).click();
    await until(() => libTab.$$(".card").length === 0 && libTab.$$(".online-row").length === 1, 3000, "tag filter");
    assert(libTab.text("#author-panel").includes("Gefiltert nach „Enemies to Lovers“"));
    libTab.$$("#author-panel button").find(b => b.textContent.includes("Tag-Filter aufheben")).click();
    await until(() => libTab.$$(".card").length === 1 && libTab.$$(".online-row").length === 2, 3000, "tag filter removed");
    slow.set("/works/7002", 300);
    (await until(() => libTab.$$("#author-panel button").find(b => b.textContent === "Alle 2 laden"), 3000, "download all")).click();
    await until(() => !libTab.$("#queue-badge").hidden, 3000, "badge");
    libTab.$("#queue-btn").click();
    await until(() => libTab.$$("#queue-pop .pop-item").filter(li => /Quills/.test(li.textContent) && /running|queued/.test(li.className)).length === 2,
                3000, "popover list");
    assert(libTab.text("#queue-pop .pop-head").includes("aktiv"), libTab.text("#queue-pop .pop-head"));
    await until(() => libTab.$$(".online-row").some(r => /wartet · Platz|lädt/.test(r.textContent)), 3000, "state in the work list");
    await ext.bg.queue.whenIdle();
    slow.clear();
    await until(() => libTab.$$(".card").length === 2, 6000, "new story appears in the library");
    await until(() => libTab.text("#author-panel .online").includes("Alles da"), 6000, "nothing left open");
    await until(() => libTab.$("#queue-badge").hidden, 3000, "badge gone when nothing runs: " + JSON.stringify(ext.bg.queue.snapshot().jobs.filter(j => j.status === "queued" || j.status === "running").map(j => j.site + j.sid + j.status)));
    const after = await server.api("GET", "/api/stories");
    assert.strictEqual(after.find(x => x.sid === "7001").chapter_count, 4);
    assert(after.some(x => x.sid === "7002"));
    // remove the filter
    (await until(() => libTab.$$("#author-panel button").find(b => b.textContent.includes("Filter aufheben")))).click();
    await until(() => libTab.$("#author-panel").hidden && libTab.$$(".card").length > 5);
    assert(!libTab.w.location.search.includes("author="));
    // a direct link (e.g. from the reader) takes precedence over the stored filter
    const lib2 = await ext.openLibrary("/?author=writer");
    await until(() => !lib2.$("#author-panel").hidden && lib2.text("#author-panel h2") === "writer", 4000, "link ?author=");
    assert.deepStrictEqual([...libTab.errors, ...lib2.errors], [], "no JS errors in the library");
    console.log("✓ Library: author filter, profile, frequent tags + tag filter, online preview, \"Download all\", queue in the dashboard, link ?author=");

    // ================= 10) import: take over the AO3 history, download missing ones =================
    const imp = await ext.openLibrary("/import");
    await until(() => imp.$$(".im-card").length === 4, 3000, "import cards");
    const histCard = imp.$$(".im-card").find(c => c.textContent.includes("AO3-Verlauf"));
    histCard.querySelector("button.primary").click();
    await until(() => histCard.textContent.includes("2 gefunden · 1 in deiner Bibliothek · 1 fehlen"), 6000, "import list: " + histCard.textContent);
    assert(histCard.textContent.includes("Konto: leser"));
    histCard.querySelectorAll("input[type=checkbox]")[1].click();                 // queue missing ones
    [...histCard.querySelectorAll("button")].find(b => b.textContent === "Übernehmen").click();
    await until(() => histCard.textContent.includes("abgeglichen"), 4000, "applied");
    assert(histCard.textContent.includes("1 Geschichten abgeglichen, 1 geändert.") && histCard.textContent.includes("1 in die Warteschlange"), histCard.textContent);
    await ext.bg.queue.whenIdle();
    lib = await server.api("GET", "/api/stories");
    const q1 = lib.find(x => x.sid === "7001");
    assert.strictEqual(q1.read_state, "reading");
    assert.strictEqual(new Date(q1.last_opened * 1000).toISOString().slice(0, 10), "2026-11-15", "last opened from the history");
    assert(lib.some(x => x.sid === "8001"), "missing work downloaded");
    assert.deepStrictEqual(imp.errors, [], "no JS errors in the import");
    console.log("✓ Import: AO3 history loaded, matched, reading state + last opened applied, missing ones downloaded");

    // ================= 11) Discover: starting points, AO3 tag page, only new ones, download =================
    const dc = await ext.openLibrary("/discover");
    const fandomChip = await until(() => dc.$$("#dc-seeds .chip").find(c => c.textContent.startsWith("Harry Potter - J. K. Rowling")), 4000, "starting points");
    fandomChip.click();
    await until(() => !dc.$("#dc-go").disabled, 2000, "button enabled");
    dc.$("#dc-go").click();
    await until(() => dc.text("#dc-status").includes("2 gefunden · 1 für dich · 1 hast du schon · 0 ausgeblendet"), 6000, "suggestions: " + dc.text("#dc-status"));
    const tagUrl = log.map(e => e.url).find(u => u.includes("/tags/"));
    assert.strictEqual(tagUrl, `${AO3}/tags/Harry%20Potter%20-%20J*d*%20K*d*%20Rowling/works?work_search%5Bsort_column%5D=kudos_count&work_search%5Bcomplete%5D=T&work_search%5Bwords_from%5D=50000&commit=Sort+and+Filter`, tagUrl);
    const sugg = dc.$$("#dc-results .online-card");
    assert.strictEqual(sugg.length, 1, "only what you don't have yet");
    assert(sugg[0].textContent.includes("Vorschlag Eins") && sugg[0].querySelector(".rating.r-e"), sugg[0].textContent);
    assert(sugg[0].textContent.includes("gefunden über: Harry Potter - J. K. Rowling"));
    assert.strictEqual(sugg[0].querySelector(".online-title").getAttribute("href"), "/read?site=ao3&sid=9001", "the title opens the reader");
    sugg[0].querySelector(".oc-head button").click();
    await until(() => sugg[0].textContent.includes("eingereiht"), 3000, "queued");
    await ext.bg.queue.whenIdle();
    assert((await server.api("GET", "/api/stories")).some(x => x.sid === "9001"), "suggestion downloaded");
    assert.deepStrictEqual(dc.errors, [], "no JS errors in Discover");
    console.log("✓ Discover: starting points from the library, AO3 tag page with filters, only new ones, preview, download");

    // ================= 11b) Discover: exclusions, AO3 search, chip → rule, not interested, saved search, FF.net =================
    const tab = name => dc.$(`.dc-tabs [data-tab="${name}"]`).click();
    const typeChip = (box, value) => {
      const input = dc.$(`#${box} .ci-input`);
      input.value = value;
      input.dispatchEvent(new dc.w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    };
    tab("taste");
    const mm = await until(() => dc.$$("#dc-taste .chip").find(c => c.textContent === "M/M (Slash)"), 3000, "taste editor");
    mm.click();
    const pairIn = await until(() => dc.$("#dc-taste .dc-addrule input"));
    pairIn.value = "Ginny Weasley/Harry Potter";
    dc.$$("#dc-taste .dc-addrule button").find(b => b.textContent === "Hinzufügen").click();
    await until(async () => { const t = (await server.api("GET", "/api/taste")).taste;
      return t.categories.includes("M/M") && t.pairings.some(p => p.pair === "Ginny Weasley/Harry Potter" && p.rule === "never"); }, 4000, "taste saved");
    await until(() => dc.text("#dc-taste").includes("✓ gespeichert"), 2000, "saved note");

    tab("ao3");
    typeChip("ao3-include", "Time Travel");
    assert.deepStrictEqual(dc.$$("#ao3-include .ci-chip").map(c => c.firstChild.textContent), ["Time Travel"]);
    dc.$("#ao3-kudos").value = "100";
    dc.$("#ao3-go").click();
    await until(() => dc.text("#dc-status").includes("3 gefunden · 2 für dich · 0 hast du schon · 1 ausgeblendet"), 6000, "AO3 search: " + dc.text("#dc-status"));
    const ttUrl = log.map(e => e.url).filter(u => u.includes("/tags/Time%20Travel/works")).at(-1);
    assert(ttUrl.includes("work_search%5Bexcluded_tag_names%5D=M%2FM%2CGinny+Weasley%2FHarry+Potter") && ttUrl.includes("work_search%5Bkudos_count%5D=%3E99"), ttUrl);
    assert(dc.text("#dc-hidden-sum").startsWith("1 ausgeblendet (Kategorie 1)"), dc.text("#dc-hidden-sum"));
    assert(dc.text("#dc-hidden").includes("Kategorie M/M"));
    // click a pairing chip → "not as main pairing"
    const ronChip = dc.$$("#dc-results button.chip.pair").find(c => c.textContent === "Ron Weasley/Hermione Granger");
    ronChip.click();
    await until(() => !dc.$("#dc-menu").hidden, 1000, "chip menu");
    dc.$$("#dc-menu button").find(b => b.textContent === "nicht als Hauptpairing").click();
    await until(() => dc.text("#dc-status").includes("1 für dich") && dc.text("#dc-status").includes("2 ausgeblendet"), 4000, "rule applied: " + dc.text("#dc-status"));
    assert((await server.api("GET", "/api/taste")).taste.pairings.some(p => p.pair === "Ron Weasley/Hermione Granger" && p.rule === "not_main"));
    assert(dc.text("#dc-hidden").includes("Ron Weasley/Hermione Granger (nicht als Hauptpairing)"));
    // not interested
    dc.$("#dc-results .dc-no").click();
    await until(() => dc.text("#dc-status").includes("0 für dich"), 4000, "dismissed");
    assert.strictEqual((await server.api("GET", "/api/dismissed"))[0].sid, "9101");
    // save the search
    dc.$("#ao3-save").click();
    const nameIn = await until(() => dc.$(".dc-savebox input.dc-input"));
    assert.strictEqual(nameIn.value, "Time Travel");
    dc.$$(".dc-savebox button").find(b => b.textContent === "Merken").click();
    const savedSearch = await until(async () => (await server.api("GET", "/api/searches"))[0], 3000, "search saved");
    assert.deepStrictEqual([savedSearch.name, savedSearch.notify, savedSearch.spec.include, savedSearch.spec.kudos_min], ["Time Travel", true, ["Time Travel"], 100]);

    // FF.net: fandom from the library → filters from FF.net → characters as a pairing + main pairing check
    tab("ffnet");
    const hpOpt = await until(() => [...dc.$("#ffn-fandom").options].find(o => o.textContent.startsWith("Harry Potter")), 3000, "FF.net fandoms");
    dc.$("#ffn-fandom").value = hpOpt.value;
    dc.$("#ffn-fandom").dispatchEvent(new dc.w.Event("change"));
    await until(() => dc.$("#ffn-f-c1"), 6000, "FF.net filters: " + dc.text("#ffn-fandom-status"));
    assert(dc.text("#ffn-fandom-status").includes("Harry Potter: Filter geladen (2 Charaktere)"));
    dc.$("#ffn-f-c1").value = "1"; dc.$("#ffn-f-c2").value = "5"; dc.$("#ffn-f-pm").checked = true;
    dc.$("#ffn-main").value = "Harry Potter/Hermione Granger";
    dc.$("#ffn-go").click();
    await until(() => dc.text("#dc-status").includes("3 gefunden · 1 für dich"), 6000, "FF.net search: " + dc.text("#dc-status"));
    assert(log.some(e => e.url === `${FFN}/book/Harry-Potter/?&srt=4&r=10&c1=1&c2=5&pm=1`), log.map(e => e.url).filter(u => u.includes("/book/")).join("\n"));
    assert(dc.text("#dc-results").includes("Zeitreise Eins"));
    const why = dc.text("#dc-hidden");
    assert(why.includes("Kategorie M/M (slash)") && why.includes("Hauptpairing ist nicht Harry Potter/Hermione Granger"), why);
    assert.strictEqual((await server.api("GET", "/api/discover/ffn-fandoms")).find(f => f.name === "Harry Potter").category_id, "224");
    assert.deepStrictEqual(dc.errors, [], "no JS errors in Discover");

    // a link from the notification opens and runs the saved search
    const dc2 = await ext.openLibrary(`/discover?search=${savedSearch.id}`);
    await until(() => dc2.text("#dc-status").includes("3 gefunden"), 6000, "saved search via link: " + dc2.text("#dc-status"));
    assert(!dc2.$('[data-panel="ao3"]').hidden && dc2.$$("#ao3-include .ci-chip").length === 1);
    assert.deepStrictEqual(dc2.errors, [], "no JS errors (saved search)");
    console.log("✓ Discover: exclusions (slash, pairing rules main/side), AO3 search with exclusions in the URL, chip → rule, not interested, saved search, FF.net filters + main pairing");

    // ================= 12) pairing: a different server only after confirmation in the popup =================
    const EVIL = "http://127.0.0.1:9";
    const fetchBefore = ext.bw.fetch;
    ext.bw.fetch = async (url, opts) => String(url).startsWith(EVIL)          // a foreign program pretends to be Fanshelf
      ? new Response(JSON.stringify({ ok: true, version: "9.9.9", settings: { language: "de" } }), { status: 200 }) : fetchBefore(url, opts);
    const pageSender = { url: EVIL + "/", tab: { id: 999 } };
    const fromPopup = msg => ext.bgSend(msg);            // sender: popup (extension page, not a tab)
    assert.strictEqual(await ext.bgDirect({ type: "pair", server: EVIL, token: "evil" }, pageSender), false, "not taken over silently");
    assert.strictEqual(ext.bg.state.server, server.base);
    assert(ext.notifications.some(n => n.title === "Fanshelf: neue Verbindung bestätigen"), "notification");
    let pop = await fromPopup({ type: "popup" });
    assert.strictEqual(pop.pendingPair.server, EVIL);
    assert.strictEqual(await ext.bgDirect({ type: "pairConfirm", accept: true }, pageSender), false, "a web page cannot confirm itself");
    assert.strictEqual(ext.bg.state.server, server.base);
    await fromPopup({ type: "pairConfirm", accept: false });
    assert.strictEqual(ext.bg.state.server, server.base, "declined");
    assert.strictEqual((await fromPopup({ type: "popup" })).pendingPair, null);
    await ext.bgDirect({ type: "pair", server: EVIL, token: "evil" }, pageSender);
    assert.strictEqual(await fromPopup({ type: "pairConfirm", accept: true }), true);
    assert.strictEqual(ext.bg.state.server, EVIL, "connected after confirmation");
    // back to the real server (also with confirmation)
    await ext.bgDirect({ type: "pair", server: server.base, token: server.token }, { url: server.base + "/" });
    await fromPopup({ type: "pairConfirm", accept: true });
    assert.strictEqual(ext.bg.state.server, server.base);
    ext.bw.fetch = fetchBefore;
    console.log("✓ Pairing: a different server only after confirmation in the popup, a web page cannot confirm itself");

    // ================= 13) other pages: widget only with an active queue =================
    const tK = await ext.openTab(`${AO3}/tags/Something/works`, "<html><body></body></html>");
    await sleep(100);
    assert.strictEqual(tK.ui(), null, "no widget without reason");
    console.log("✓ No widget on other pages without running downloads");
    // ================= 14) reader: another device read on, own progress with its origin =================
    const multi = (await server.api("GET", "/api/stories")).find(x => x.chapter_count >= 2);
    await server.api("PATCH", `/api/stories/${multi.id}`, { progress_chapter: 1, progress_pos: 0.4, device: "KOReader (Pixel)" });
    const rd = await ext.openLibrary(`/read?id=${multi.id}`);
    await until(() => !rd.$("#r-sync").hidden, 3000, "notice about another device");
    assert(rd.text("#r-sync").includes("Zuletzt gelesen auf KOReader (Pixel)"), rd.text("#r-sync"));
    assert.strictEqual(JSON.parse(rd.w.localStorage.getItem(`fs-pos-${multi.id}`)).ch, 1, "state when opening remembered");
    rd.w.dispatchEvent(new rd.w.Event("scroll"));
    await sleep(150);
    const saved = await server.api("GET", `/api/stories/${multi.id}`);
    assert.strictEqual(saved.progress_device, "Fanshelf", "own progress with its origin");
    assert(saved.progress_at > 0);
    assert.deepStrictEqual(rd.errors, []);
    rd.close();
    console.log("✓ Reader: \"another device\" notice, progress saved with its origin");
    // ================= 15) reader: "Whole story" view (endless) and back =================
    const longRoad = (await server.api("GET", "/api/stories")).sort((a, b) => b.chapter_count - a.chapter_count)[0];
    assert(longRoad.chapter_count >= 3, "test story with several chapters");
    const er = await ext.openLibrary(`/read?id=${longRoad.id}&ch=3`);
    await until(() => er.$("#r-content .chaptitle"), 3000, "chapter view");
    assert.strictEqual(er.$$("#r-content section.chap").length, 0);
    er.$("#r-mode-btn").click();
    // without layout (jsdom) everything counts as "near the edge" → all chapters are loaded one by one
    await until(() => er.$$("#r-content section.chap").length === longRoad.chapter_count, 5000, "all chapters one below the other");
    const idxs = er.$$("#r-content section.chap").map(x => +x.dataset.idx);
    assert.deepStrictEqual(idxs, [...Array(longRoad.chapter_count).keys()], "order, loaded at the top and the bottom");
    assert.strictEqual(er.$$("#r-content .chap-sep").length, longRoad.chapter_count - 1, "dividers between the chapters");
    assert(er.text("#r-content section.chap:nth-child(3) .chap-no").includes(`Kapitel 3 von ${longRoad.chapter_count}`));
    assert(er.$("#r-mode-btn").classList.contains("on") && er.w.document.body.classList.contains("mode-scroll"));
    assert.strictEqual(JSON.parse(er.w.localStorage.getItem("fs-reader")).mode, "scroll", "view remembered");
    er.$("#r-mode-btn").click();
    await until(() => er.$$("#r-content section.chap").length === 0 && er.$("#r-content .chaptitle"), 3000, "back to the chapter view");
    assert(!er.w.document.body.classList.contains("mode-scroll"));
    // the switch is in the "Aa" menu too
    er.$$("#s-mode button").find(b => b.dataset.v === "scroll").click();
    await until(() => er.$$("#r-content section.chap").length > 0, 3000, "view via the Aa menu");
    assert.deepStrictEqual(er.errors, []);
    er.close();
    console.log("✓ Reader: \"Whole story\" view with chapter dividers, loading more, switching, remembered");
    // ================= 16) designs: picker in the library, reader segment, remembered, fonts served =================
    const dl = await ext.openLibrary("/");
    await until(() => dl.$(".card"), 3000, "library");
    const doc = dl.w.document.documentElement;
    assert.strictEqual(doc.dataset.design, "classic", "classic is the default");
    assert(!dl.$("body > .fx"), "no effects layer in the classic design");
    dl.$("#theme-toggle").click();
    await until(() => dl.$(".look-pop:not([hidden]) .look-tile"), 2000, "design popover");
    assert.deepStrictEqual(dl.$$(".look-tile").map(b => b.dataset.preview), ["classic", "arcane", "starlight"]);
    dl.$$(".look-tile").find(b => b.dataset.preview === "arcane").click();
    assert.strictEqual(doc.dataset.design, "arcane");
    assert.strictEqual(dl.w.localStorage.getItem("fs-design"), "arcane", "design remembered");
    assert.strictEqual(dl.$$("body > .fx i").length, 16, "effects layer with particles");
    assert(dl.$(".look-tile.on[data-preview='arcane']"), "active tile marked");
    dl.$(".look-pop input[type=checkbox]").click();
    assert.strictEqual(doc.dataset.effects, "off");
    assert(!dl.$("body > .fx"), "effects switched off");
    dl.$(".look-pop input[type=checkbox]").click();
    assert(dl.$("body > .fx"), "effects back on");
    dl.$$(".look-pop .seg button")[2].click();
    assert.strictEqual(doc.dataset.theme, "dark", "theme from the popover");
    dl.w.document.body.click();
    assert(dl.$(".look-pop").hidden, "closes on an outside click");
    assert.deepStrictEqual(dl.errors, []);
    // a new page starts from what the library stored (jsdom windows don't share localStorage)
    const stored = Object.fromEntries(["fs-design", "fs-theme", "fs-effects"].map(k => [k, dl.w.localStorage.getItem(k)]));
    dl.close();
    const dr = await ext.openLibrary(`/read?id=${longRoad.id}&ch=0`, { storage: stored });
    await until(() => dr.$("#r-content .chaptitle"), 3000, "reader");
    const rdoc = dr.w.document.documentElement;
    assert.strictEqual(rdoc.dataset.design, "arcane", "the stored design is applied on the next page");
    assert.strictEqual(rdoc.dataset.theme, "dark");
    assert(dr.$("#s-design button.on[data-v='arcane']") && dr.$("#s-fx button.on[data-v='on']"), "Aa menu shows design and effects");
    dr.$$("#s-design button").find(b => b.dataset.v === "starlight").click();
    assert.strictEqual(rdoc.dataset.design, "starlight");
    assert(dr.$("#s-design button.on[data-v='starlight']"));
    dr.$$("#s-fx button").find(b => b.dataset.v === "off").click();
    assert(!dr.$("body > .fx") && dr.w.localStorage.getItem("fs-effects") === "off");
    assert.deepStrictEqual(dr.errors, []);
    dr.close();
    for (const f of ["designs.css", "early.js", "fonts/cinzel-latin-700-normal.woff2", "fonts/outfit-latin-400-normal.woff2"]) {
      const r = await fetch(`${server.base}/static/${f}`);
      assert.strictEqual(r.status, 200, f);
      if (f.endsWith(".woff2")) assert.strictEqual(r.headers.get("content-type"), "font/woff2");
    }
    assert.strictEqual((await fetch(`${server.base}/static/fonts/.hidden.woff2`)).status, 404, "no dot files");
    assert.strictEqual((await fetch(`${server.base}/static/sub/app.css`)).status, 404, "only the fonts subfolder");
    console.log("✓ Designs: picker (classic/arcane/starlight), theme + effects, remembered, reader Aa menu, fonts served");

    // ================= 16b) library search → also on the web (AO3 + FF.net) =================
    const lq = await ext.openLibrary("/");
    await until(() => lq.text("#count"), 4000, "library loaded");
    const type = v => { lq.$("#q").value = v; lq.$("#q").dispatchEvent(new lq.w.Event("input")); };
    const enter = () => lq.$("#q").dispatchEvent(new lq.w.KeyboardEvent("keydown", { key: "Enter" }));
    type("Drachen");
    assert(lq.text("#online-box").includes("„Drachen“ auch auf AO3 und FF.net suchen"), lq.text("#online-box"));
    assert(!log.some(e => e.url.includes("/works/search") || e.url.includes("/search/?")), "nothing sent while typing");
    enter();
    await until(() => lq.$$("#online-box .online-title").length >= 3, 8000, "online results: " + lq.text("#online-box"));
    assert(log.some(e => e.url.startsWith(`${AO3}/works/search?work_search%5Bquery%5D=Drachen`)), "AO3 search address");
    assert(log.some(e => e.url.startsWith(`${FFN}/search/?ready=1&keywords=Drachen&type=story`)), "FF.net search address");
    const found = lq.$$("#online-box > .on-panel > .online-list .online-title").map(a => a.textContent);
    assert.deepStrictEqual(found, ["Drachenfeuer", "Drache Ffn Eins", "Drache Ffn Zwei"], "each site's best first, without what you have");
    assert(lq.text("#online-box .on-head").includes("3 neu · 1 hast du schon · 1 ausgeblendet"), lq.text("#online-box .on-head"));
    assert(lq.text("#online-box details summary").includes("1 durch deine Ausschlüsse ausgeblendet"));
    assert.strictEqual(lq.$$("#online-box .online-title")[1].getAttribute("href"), "/read?site=ffnet&sid=7301", "the title opens the reader");
    const getBtn = lq.$$("#online-box .online-card")[0].querySelector(".oc-head button.primary");
    getBtn.click();
    await until(() => getBtn.textContent.includes("eingereiht"), 3000, "queued from the search");
    await ext.bg.queue.whenIdle();
    assert((await server.api("GET", "/api/stories")).some(x => x.sid === "9301"), "downloaded from the web search");
    // a link or ID opens the reader
    const opened = [];
    lq.w.open = u => { opened.push(u); return null; };
    type("https://www.fanfiction.net/s/7201/1/Vorschau");
    assert(lq.text("#online-box").includes("Story 7201 von FF.net zum Lesen öffnen"), lq.text("#online-box"));
    enter();
    type("ao3:9201"); enter();
    assert.deepStrictEqual(opened, ["/read?site=ffnet&sid=7201", "/read?site=ao3&sid=9201"]);
    type("");
    assert(lq.$("#online-box").hidden, "empty search → nothing offered");
    // the logo removes every filter (the sort order stays)
    lq.$("#f-site").value = "ao3"; lq.$("#f-site").dispatchEvent(new lq.w.Event("change"));
    lq.$("#f-fav").checked = true; lq.$("#f-fav").dispatchEvent(new lq.w.Event("change"));
    lq.$("#sort").value = "title"; lq.$("#sort").dispatchEvent(new lq.w.Event("change"));
    type("Drachen");
    lq.$(".topbar .brand").dispatchEvent(new lq.w.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    assert.deepStrictEqual([lq.$("#q").value, lq.$("#f-site").value, lq.$("#f-fav").checked, lq.$("#sort").value], ["", "", false, "title"]);
    assert(lq.$("#online-box").hidden, "web search offer closed");
    // filters sit in a folding panel; active ones show as chips next to the button
    assert(lq.$("#f-panel").hidden, "panel closed by default");
    lq.$("#f-toggle").click();
    assert(!lq.$("#f-panel").hidden && lq.$("#f-toggle").getAttribute("aria-expanded") === "true");
    lq.$("#f-site").value = "ffnet"; lq.$("#f-site").dispatchEvent(new lq.w.Event("change"));
    assert.deepStrictEqual(lq.$$("#f-chips .f-chip").map(c => c.textContent.replace("✕", "").trim()), ["FanFiction.net"]);
    assert.strictEqual(lq.text("#f-count"), "1");
    lq.$("#f-status").value = "removed"; lq.$("#f-status").dispatchEvent(new lq.w.Event("change"));
    assert(lq.text("#list .no-match").includes("Keine Geschichte passt"), "nothing left → a message with the way back");
    lq.$$("#f-chips .f-chip")[0].click();
    assert.strictEqual(lq.$("#f-site").value, "", "chip ✕ removes that filter");
    lq.$("#list .no-match button").click();
    assert.strictEqual(lq.$("#f-status").value, "", "\"Show everything\"");
    assert(lq.$("#f-count").hidden);
    lq.$("#f-toggle").click();
    const kept = JSON.parse(lq.w.localStorage.getItem("fs-lib-filters"));
    assert.deepStrictEqual([kept.q, kept["f-site"], kept["f-fav"]], ["", "", false], "remembered without filters");
    assert.deepStrictEqual(lq.errors, []);
    await sleep(300);
    lq.close();
    console.log("✓ Library search → also on the web: only on Enter, AO3 + FF.net interleaved, without owned ones, exclusions folded, read/download, links open the reader");

    // ================= 17) read before saving (preview) =================
    const ffnLog = () => log.map(e => e.url).filter(u => u.includes("/s/7201/"));
    const pr = await ext.openLibrary("/read?site=ffnet&sid=7201");
    await until(() => pr.text("#r-content").includes("Vorschau Ffn Kapitel 1"), 6000, "chapter 1 loaded through the extension: " + pr.text("#r-content"));
    assert(!pr.$("#r-new").hidden && pr.text("#r-new").includes("Noch nicht gespeichert"), pr.text("#r-new"));
    assert(!pr.$("#r-save").hidden && pr.$("#r-marks-btn").hidden, "save button instead of bookmarks");
    assert.deepStrictEqual(pr.$$("#r-chapter option").map(o => o.textContent), ["Kap 1", "Kap 2", "Kap 3"]);
    await until(async () => (await server.api("GET", "/api/previews")).some(p => p.sid === "7201" && p.cached === 2), 6000, "next chapter loaded in advance");
    assert.deepStrictEqual(ffnLog(), [`${FFN}/s/7201/1/`, `${FFN}/s/7201/2/`], "chapter by chapter, nothing more");
    pr.$("#r-next").click();
    await until(() => pr.text("#r-content").includes("Vorschau Ffn Kapitel 2"), 4000, "chapter 2");
    assert(pr.w.location.search.includes("site=ffnet&sid=7201&ch=2"), pr.w.location.search);
    pr.w.dispatchEvent(new pr.w.Event("scroll"));
    await until(async () => (await server.api("GET", "/api/previews/ffnet/7201")).progress_chapter === 1, 3000, "position kept with the preview");
    assert(!(await server.api("GET", "/api/stories")).some(x => x.sid === "7201"), "not in the library");
    const lr = await ext.openLibrary("/");
    await until(() => !lr.$("#preview-row").hidden && lr.text("#preview-row").includes("Vorschau Ffn"), 4000, "library row");
    assert(lr.text("#preview-row").includes("Kapitel 2 von 3"), lr.text("#preview-row"));
    // save: only the missing chapter 3 comes from FF.net, the new story starts where you were
    pr.$("#r-save").click();
    await until(async () => (await server.api("GET", "/api/stories")).some(x => x.sid === "7201"), 8000, "saved from the reader");
    await ext.bg.queue.whenIdle();
    const pvStory = (await server.api("GET", "/api/stories")).find(x => x.sid === "7201");
    assert.strictEqual(pvStory.chapter_count, 3);
    // chapters 1–2 from the preview; the last one is always loaded again (it carries the current metadata)
    assert.deepStrictEqual(ffnLog().filter(u => !u.endsWith("/3/")), [`${FFN}/s/7201/1/`, `${FFN}/s/7201/2/`], "chapters read before are taken over");
    assert.strictEqual((await server.api("GET", `/api/stories/${pvStory.id}`)).progress_chapter, 1, "reading position taken over");
    assert.deepStrictEqual(await server.api("GET", "/api/previews/ffnet/7201"), { saved_id: pvStory.id });
    await until(() => lr.$("#preview-row").hidden, 3000, "the saved story leaves the row");
    assert.deepStrictEqual(pr.errors, []); assert.deepStrictEqual(lr.errors, []);
    await sleep(100);
    pr.close(); lr.close();
    // AO3: the whole work in one request, further chapters without asking AO3 again
    const pa = await ext.openLibrary("/read?site=ao3&sid=9201&ch=2");
    await until(() => pa.text("#r-content").includes("Vorschau AO3 – Text 2"), 6000, "AO3 chapter 2");
    pa.$("#r-next").click();
    await until(() => pa.text("#r-content").includes("Vorschau AO3 – Text 3"), 3000, "AO3 chapter 3");
    assert.strictEqual(log.filter(e => e.url.includes("/works/9201")).length, 1, "one AO3 request");
    assert.deepStrictEqual(pa.errors, []);
    pa.close();
    console.log("✓ Read before saving: FF.net chapter by chapter + one ahead, AO3 at once, position kept, library row, saving takes over chapters and position");

    // ================= 18) home server: "to fetch later", pairing only from the chosen server =================
    await server.api("POST", "/api/wishlist", { url: "https://archiveofourown.org/works/9201", source: "add" });
    await ext.bg.processWishlist();
    await until(async () => (await server.api("GET", "/api/stories")).some(x => x.sid === "9201"), 8000, "fetched from the list");
    await ext.bg.queue.whenIdle();
    assert.deepStrictEqual(await server.api("GET", "/api/wishlist"), [], "the server's list is empty again");
    assert.strictEqual(ext.bg.queue.snapshot().jobs.find(j => j.sid === "9201").source, "wishlist");
    const remote = "http://192.168.2.42:7341";
    const pairMsg = { type: "pair", server: remote, token: server.token };
    assert.strictEqual(await ext.bgDirect(pairMsg, { url: remote + "/" }), false, "an unknown address may not pair");
    await assert.rejects(ext.bgSend({ type: "setRemote", origin: remote }), /no_permission/);
    ext.granted.add("http://192.168.2.42/*");                          // Firefox: patterns without port
    assert.strictEqual(await ext.bgSend({ type: "setRemote", origin: remote }), true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ext.registered.at(-1).matches)), ["http://192.168.2.42/*"], "pair.js registered for the server (pattern without port)");
    assert.strictEqual(await ext.bgDirect({ ...pairMsg, server: "http://evil.example" }, { url: remote + "/" }), false, "only its own origin");
    assert.strictEqual(ext.bg.state.remote, remote);
    await ext.bgSend({ type: "setRemote", origin: server.base });       // back to the test server (127.0.0.1)
    assert.strictEqual(ext.bg.state.remote, null);
    const devices = (await server.api("GET", "/api/devices")).devices;
    assert(devices.length && devices[0].version === require("../manifest.json").version, JSON.stringify(devices));
    console.log("✓ Home server: links to fetch later downloaded by the extension, pairing only from the chosen server, device list");
  } finally {
    server.kill();
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
