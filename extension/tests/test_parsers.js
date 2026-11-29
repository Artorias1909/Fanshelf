// Parser tests against rebuilt AO3/FF.net pages.
// Run: npm install && npm test
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { JSDOM } = require("jsdom");

const src = fs.readFileSync(path.join(__dirname, "../lib/parsers.js"), "utf8");
// FANSHELF_DOM=linkedom: run the same tests with linkedom – the DOM the Chrome build bundles for its
// service worker (no DOMParser there) – instead of jsdom
const LINKEDOM = process.env.FANSHELF_DOM === "linkedom";
function load(html, url) {
  if (LINKEDOM) {
    const vm = require("vm");
    const { DOMParser } = require("linkedom");
    const ctx = vm.createContext({ DOMParser, URL, URLSearchParams, Response, setTimeout, clearTimeout, console, AbortController });
    vm.runInContext(src, ctx);
    return { hooks: ctx.FanshelfParsers, doc: new DOMParser().parseFromString(html, "text/html"), win: ctx };
  }
  const dom = new JSDOM(html, { url, runScripts: "outside-only" });
  dom.window.eval(src);
  return { hooks: dom.window.FanshelfParsers, doc: dom.window.document, win: dom.window };
}
if (LINKEDOM && require.main === module) console.log("(DOM: linkedom)");
module.exports = { load };
if (require.main !== module) return;

// ---------- AO3, several chapters ----------
const ao3Multi = `<!DOCTYPE html><html><body><div id="main">
<dl class="work meta group">
 <dt class="rating tags">Rating:</dt><dd class="rating tags"><ul class="commas"><li><a class="tag" href="/tags/T">Teen And Up Audiences</a></li></ul></dd>
 <dt class="warning tags">Archive Warning:</dt><dd class="warning tags"><ul><li><a class="tag">No Archive Warnings Apply</a></li></ul></dd>
 <dt class="category tags">Category:</dt><dd class="category tags"><ul><li><a class="tag">M/M</a></li></ul></dd>
 <dt class="fandom tags">Fandom:</dt><dd class="fandom tags"><ul><li><a class="tag">Harry Potter - J. K. Rowling</a></li></ul></dd>
 <dt class="relationship tags">Relationship:</dt><dd class="relationship tags"><ul><li><a class="tag">Harry Potter/Draco Malfoy</a></li></ul></dd>
 <dt class="character tags">Characters:</dt><dd class="character tags"><ul><li><a class="tag">Harry Potter</a></li><li><a class="tag">Draco Malfoy</a></li></ul></dd>
 <dt class="freeform tags">Additional Tags:</dt><dd class="freeform tags"><ul><li><a class="tag">Slow Burn</a></li></ul></dd>
 <dt class="language">Language:</dt><dd class="language" lang="en">English</dd>
 <dt class="series">Series:</dt><dd class="series"><span class="series"><span class="position">Part 1 of <a href="/series/1">Phantom</a></span></span></dd>
 <dt class="stats">Stats:</dt><dd class="stats"><dl class="stats">
   <dt class="published">Published:</dt><dd class="published">2025-03-01</dd>
   <dt class="status">Updated:</dt><dd class="status">2026-11-20</dd>
   <dt class="words">Words:</dt><dd class="words">12,345</dd>
   <dt class="chapters">Chapters:</dt><dd class="chapters"><a href="/works/1/chapters/2">2</a>/5</dd>
 </dl></dd>
</dl>
<div id="workskin">
 <div class="preface group">
   <h2 class="title heading">
      The Phantom Test
   </h2>
   <h3 class="byline heading"><a rel="author" href="/users/Musterautor/pseuds/Musterautor">Musterautor</a></h3>
   <div class="summary module"><h3 class="heading">Summary:</h3><blockquote class="userstuff"><p>A <em>summary</em>.</p></blockquote></div>
   <div class="notes module"><h3 class="heading">Notes:</h3><blockquote class="userstuff"><p>Work note</p></blockquote></div>
 </div>
 <div id="chapters" role="article">
  <div class="chapter" id="chapter-1" role="complementary">
    <div class="chapter preface group" role="complementary">
      <h3 class="title"><a href="/works/1/chapters/1">Chapter 1</a>: The Beginning</h3>
      <div id="notes" class="notes module" role="complementary"><h3 class="heading">Notes:</h3><blockquote class="userstuff"><p>Ch1 note</p></blockquote></div>
    </div>
    <div class="userstuff module" role="article"><h3 class="landmark heading" id="work">Chapter Text</h3><p>Hello <a href="/works/99">link</a></p><img src="/images/x.png"></div>
    <div class="chapter preface group" role="complementary"><div id="chapter_1_endnotes" class="end notes module"><h3 class="heading">Notes:</h3><blockquote class="userstuff"><p>End1</p></blockquote></div></div>
  </div>
  <div class="chapter" id="chapter-2" role="complementary">
    <div class="chapter preface group" role="complementary"><h3 class="title"><a href="/works/1/chapters/2">Chapter 2</a></h3></div>
    <div class="userstuff module" role="article"><h3 class="landmark heading">Chapter Text</h3><p>Second</p></div>
  </div>
 </div>
 <div class="afterword preface group"><div id="work_endnotes" class="end notes module"><h3 class="heading">Notes:</h3><blockquote class="userstuff"><p>Bye</p></blockquote></div></div>
</div></div></body></html>`;

{
  const { hooks, doc } = load(ao3Multi, "https://archiveofourown.org/works/1/chapters/2");
  assert.deepStrictEqual({ ...hooks.detect({ hostname: "archiveofourown.org", pathname: "/works/1/chapters/2" }) }, { site: "ao3", sid: "1" });
  const s = hooks.parseAo3(doc, "1", "https://archiveofourown.org");
  assert.strictEqual(s.title, "The Phantom Test");
  assert.strictEqual(s.author, "Musterautor");
  assert.strictEqual(s.author_url, "https://archiveofourown.org/users/Musterautor/pseuds/Musterautor");
  assert.strictEqual(s.rating, "Teen And Up Audiences");
  assert.deepStrictEqual([...s.fandoms], ["Harry Potter - J. K. Rowling"]);
  assert.deepStrictEqual([...s.tags.characters], ["Harry Potter", "Draco Malfoy"]);
  assert.deepStrictEqual([...s.tags.series], ["Part 1 of Phantom"]);
  assert.strictEqual(s.language, "English");
  assert.strictEqual(s.words, 12345);
  assert.strictEqual(s.chapters_total, 5);
  assert.strictEqual(s.status, "in_progress");
  assert.strictEqual(s.updated, "2026-11-20");
  assert.strictEqual(s.chapters.length, 2);
  assert.strictEqual(s.chapters[0].title, "Chapter 1: The Beginning");
  const c1 = s.chapters[0].html;
  assert(!c1.includes("Chapter Text"), "landmark removed");
  assert(c1.includes("Work note") && c1.includes("Ch1 note") && c1.includes("End1"), "notes included");
  assert(c1.includes('href="https://archiveofourown.org/works/99"') && c1.includes('src="https://archiveofourown.org/images/x.png"'), "URLs absolute");
  assert(s.chapters[1].html.includes("Bye") && s.chapters[1].html.includes("Second"));
  assert.strictEqual(hooks.ao3ChapterCountOnPage(doc), 2);
  assert(s.summary.includes("<em>summary</em>"));
  console.log("✓ AO3 multi-chapter");
}

// ---------- AO3, oneshot, complete ----------
const ao3One = `<html><body><dl class="work meta group"><dd class="fandom tags"><a class="tag">Naruto</a></dd>
<dd class="stats"><dl class="stats"><dt class="published">Published:</dt><dd class="published">2024-01-01</dd>
<dd class="words">800</dd><dd class="chapters">1/1</dd></dl></dd></dl>
<div id="workskin"><div class="preface group"><h2 class="title heading">Oneshot</h2><h3 class="byline heading">Anonymous</h3></div>
<div id="chapters" role="article"><h3 class="landmark heading" id="work">Work Text:</h3><div class="userstuff"><p>Text</p></div></div></div></body></html>`;
{
  const { hooks, doc } = load(ao3One, "https://archiveofourown.org/works/7");
  const s = hooks.parseAo3(doc, "7", "https://archiveofourown.org");
  assert.strictEqual(s.author, "Anonymous");
  assert.strictEqual(s.status, "complete");
  assert.strictEqual(s.chapters.length, 1);
  assert.strictEqual(s.chapters[0].title, "Oneshot");
  assert(s.chapters[0].html.includes("Text"));
  assert.strictEqual(s.updated, "2024-01-01");
  console.log("✓ AO3 Oneshot");
}

// ---------- AO3, login required ----------
{
  const { hooks, doc } = load(`<html><body><div id="signin">Log in</div></body></html>`, "https://archiveofourown.org/works/9");
  assert.throws(() => hooks.parseAo3(doc, "9", "https://archiveofourown.org"), e => e.kind === "login");
  console.log("✓ AO3 login notice");
}

// ---------- FanFiction.net ----------
const ffn = `<html><body>
<div id="pre_story_links"><span class="lc-left"><a class="xcontrast_txt" href="/book/">Books</a><span class="xcontrast_txt"> > </span><a class="xcontrast_txt" href="/book/Harry-Potter/">Harry Potter</a></span></div>
<div id="profile_top">
  <img class="cimage">
  <b class="xcontrast_txt">The Long Road</b>
  <span class="xcontrast_txt"><div style="height:5px"></div>By:</span> <a class="xcontrast_txt" href="/u/12345/Someone">Someone</a>
  <div style="margin-top:2px" class="xcontrast_txt">Harry goes on a journey. Things happen &amp; more.</div>
  <span class="xgray xcontrast_txt">Rated: <a class="xcontrast_txt">Fiction  T</a> - English - Adventure/Hurt/Comfort - [Harry P., Hermione G.] Luna L. - Chapters: 3 - Words: 45,210 - Reviews: <a>120</a> - Favs: 300 - Follows: 400 - Updated: <span data-xutime="1700000000">Nov 14, 2023</span> - Published: <span data-xutime="1600000000">Sep 13, 2020</span> - Status: Complete - id: 13579 </span>
</div>
<select id="chap_select" name="chapter"><option value="1" selected>1. Departure</option><option value="2">2. The Middle</option><option value="3">3. Arrival</option></select>
<div id="storytext" class="storytext xcontrast_txt nocopy"><p>It began.</p><p style="text-align:center;">***</p></div>
</body></html>`;
{
  const { hooks, doc } = load(ffn, "https://www.fanfiction.net/s/13579/1/The-Long-Road");
  assert.deepStrictEqual({ ...hooks.detect({ hostname: "www.fanfiction.net", pathname: "/s/13579/1/The-Long-Road" }) }, { site: "ffnet", sid: "13579" });
  const s = hooks.parseFfnMeta(doc, "13579", "https://www.fanfiction.net");
  assert.strictEqual(s.title, "The Long Road");
  assert.strictEqual(s.author, "Someone");
  assert.strictEqual(s.author_url, "https://www.fanfiction.net/u/12345/Someone");
  assert.strictEqual(s.rating, "Fiction T");
  assert.strictEqual(s.language, "English");
  assert.deepStrictEqual([...s.tags.genres], ["Adventure", "Hurt/Comfort"]);
  assert.deepStrictEqual([...s.tags.characters], ["[Harry P., Hermione G.] Luna L."]);
  assert.strictEqual(s.words, 45210);
  assert.strictEqual(s._count, 3);
  assert.deepStrictEqual([...s._titles], ["Departure", "The Middle", "Arrival"]);
  assert.strictEqual(s.status, "complete");
  assert.strictEqual(s.updated, "2023-11-14");
  assert.strictEqual(s.published, "2020-09-13");
  assert.deepStrictEqual([...s.fandoms], ["Harry Potter"]);
  assert(s.summary.includes("&amp; more"));
  assert(hooks.ffnChapterHtml(doc, "https://www.fanfiction.net").includes("It began."));
  console.log("✓ FF.net metadata + chapters");
}

// ---------- FF.net oneshot, crossover, without genre ----------
{
  const html = `<html><body><div id="pre_story_links"><span class="lc-left"><a href="/crossovers/">Crossover</a> > <a href="/x">Harry Potter + Naruto Crossover</a></span></div>
  <div id="profile_top"><b class="xcontrast_txt">Short</b> By: <a class="xcontrast_txt" href="/u/1/A">A</a><div class="xcontrast_txt">Sum</div>
  <span class="xgray xcontrast_txt">Rated: Fiction  K+ - Deutsch - Words: 900 - Published: <span data-xutime="1600000000">x</span> - Status: Complete - id: 2</span></div>
  <div id="storytext"><p>Hi</p></div></body></html>`;
  const { hooks, doc } = load(html, "https://www.fanfiction.net/s/2/1/");
  const s = hooks.parseFfnMeta(doc, "2", "https://www.fanfiction.net");
  assert.strictEqual(s.rating, "Fiction K+");
  assert.strictEqual(s.language, "Deutsch");
  assert.strictEqual(s._count, 1);
  assert.deepStrictEqual([...s._titles], ["Short"]);
  assert.deepStrictEqual([...s.fandoms], ["Harry Potter", "Naruto"]);
  assert.strictEqual(s.published, "2020-09-13");
  assert.strictEqual(hooks.ffnChapterCountOnPage(doc), 1);
  console.log("✓ FF.net Oneshot/Crossover");
}
// ---------- lists: author (AO3 + FF.net), page detection ----------
{
  const { hooks } = load("<html></html>", "https://archiveofourown.org/");
  const d = (host, path) => hooks.detectList({ hostname: host, pathname: path });
  assert.strictEqual(JSON.stringify(d("archiveofourown.org", "/users/astolat/works")),
    JSON.stringify({ kind: "author", site: "ao3", name: "astolat", url: "https://archiveofourown.org/users/astolat/works" }));
  assert.strictEqual(d("archiveofourown.org", "/users/a/pseuds/Other%20Name/works").url, "https://archiveofourown.org/users/a/pseuds/Other%20Name/works");
  assert.strictEqual(d("archiveofourown.org", "/users/motswolo").kind, "author");
  assert.strictEqual(d("archiveofourown.org", "/series/3084219").id, "3084219");
  assert.strictEqual(d("www.fanfiction.net", "/u/2269863/Less-Wrong").id, "2269863");
  assert.strictEqual(d("archiveofourown.org", "/works/1"), null);

  const blurb = (id, title, ch) => `<li id="work_${id}" class="work blurb group" role="article"><div class="header module">
    <h4 class="heading"><a href="/works/${id}">${title}</a> by <!-- do not cache --> <a rel="author" href="/users/astolat/pseuds/astolat">astolat</a></h4>
    <h5 class="fandoms heading"><a class="tag" href="/tags/x">Harry Potter - J. K. Rowling</a></h5>
    <ul class="required-tags"><li><a class="help symbol question modal" title="Symbols key"><span class="rating-teen rating" title="Teen And Up Audiences"><span class="text">Teen And Up Audiences</span></span></a></li>
      <li><span class="warning-no warnings" title="No Archive Warnings Apply"><span class="text">No Archive Warnings Apply</span></span></li></ul>
    <p class="datetime">20 Nov 2026</p></div>
    <h6 class="landmark heading">Tags</h6>
    <ul class="tags commas"><li class="warnings"><strong><a class="tag" href="/t">Graphic Depictions Of Violence</a></strong></li>
      <li class="relationships"><a class="tag" href="/t">Hermione Granger/Harry Potter</a></li>
      <li class="characters"><a class="tag" href="/t">Harry Potter</a></li><li class="characters"><a class="tag" href="/t">Hermione Granger</a></li>
      <li class="freeforms"><a class="tag" href="/t">Time Travel</a></li><li class="freeforms"><a class="tag" href="/t">Slow Burn</a></li></ul>
    <h6 class="landmark heading">Summary</h6>
    <blockquote class="userstuff summary"><p>Erster Absatz &amp; mehr.</p><p>Zweiter <b>Absatz</b>.</p></blockquote>
    <dl class="stats"><dt class="language">Language:</dt><dd class="language" lang="en">English</dd>
      <dt class="words">Words:</dt><dd class="words">12,345</dd>
      <dt class="chapters">Chapters:</dt><dd class="chapters"><a href="/works/${id}/chapters/1">${ch}</a>/${id === 2 ? ch : "?"}</dd></dl></li>`;
  const page = (ids, next, total) => `<html><body><div id="main"><h2 class="heading">1 - 20 of ${total} Works by astolat</h2>
    <ol class="work index group">${ids.map(i => blurb(i, "Werk " + i, i % 7 + 1)).join("")}</ol>
    ${next ? `<ol class="pagination actions"><li class="next"><a href="${next}">Next →</a></li></ol>` : ""}</div></body></html>`;
  const docs = { "https://archiveofourown.org/users/astolat/works": page([1, 2], "/users/astolat/works?page=2", 3),
                 "https://archiveofourown.org/users/astolat/works?page=2": page([3], null, 3) };
  const blurbs = hooks.parseAo3Blurbs(load(docs["https://archiveofourown.org/users/astolat/works"], "https://archiveofourown.org/").doc);
  assert.strictEqual(JSON.stringify(blurbs[0]), JSON.stringify({ site: "ao3", sid: "1", title: "Werk 1", author: "astolat",
    fandoms: ["Harry Potter - J. K. Rowling"], chapters: 2, preview: {
      rating: "Teen And Up Audiences", categories: [], kudos: null, hits: null,
      warnings: ["Graphic Depictions Of Violence"], relationships: ["Hermione Granger/Harry Potter"],
      characters: ["Harry Potter", "Hermione Granger"], genres: ["Time Travel", "Slow Burn"],
      summary: ["Erster Absatz & mehr.", "Zweiter Absatz."], words: 12345, complete: false, updated: "2026-11-20", language: "English" } }));
  assert.strictEqual(blurbs[1].preview.complete, true, "3/3 = complete");

  const { win } = load("<html></html>", "https://archiveofourown.org/");
  win.setTimeout = fn => setTimeout(fn, 0);
  const seen = [];
  win.FanshelfParsers.collectAo3List("https://archiveofourown.org/users/astolat/works", {
    fetchImpl: async url => new Response(docs[url], { status: docs[url] ? 200 : 404 }), progress: p => seen.push(p.page + "/" + p.pages),
  }).then(all => {
    assert.strictEqual(JSON.stringify(all.map(w => w.sid)), '["1","2","3"]');
    assert.strictEqual(JSON.stringify(seen), '["1/1","2/1"]'.replace('"2/1"', '"2/1"'));
    console.log("✓ AO3 author list with pagination and preview (rating, warnings, pairings, tags, summary)");
  }).catch(e => { console.error(e); process.exit(1); });

  const ffn = `<html><head><title>Less Wrong | FanFiction</title></head><body>
    <div class="z-list mystories" data-category="Harry Potter" data-storyid="5782108" data-title="Harry Potter and the Methods of Rationality" data-chapters="122" data-statusid="2" data-wordcount="660000" data-dateupdate="1426777200" data-datesubmit="1267138800">
      <a class="stitle" href="/s/5782108/1/Harry-Potter-and-the-Methods-of-Rationality">Harry Potter and the Methods of Rationality</a>
      <div class="z-indent z-padtop">Petunia married a biochemist.<div class="z-padtop2 xgray">Harry Potter - Rated: T - English - Drama/Humor - Chapters: 122 - Words: 661,619 - Reviews: 36,000 - Favs: 20,000 - Follows: 15,000 - Updated: 3/14/2015 - Published: 2/28/2010 - [Harry P., Hermione G.] Draco M. - Complete</div></div></div>
    <div class="z-list favstories" data-storyid="1" data-title="Fremde Geschichte"><a class="stitle" href="/s/1/1/x">x</a></div></body></html>`;
  const fs_ = hooks.ffnAuthorStories(load(ffn, "https://www.fanfiction.net/u/2269863/Less-Wrong").doc);
  assert.strictEqual(JSON.stringify(fs_), JSON.stringify([{ site: "ffnet", sid: "5782108", title: "Harry Potter and the Methods of Rationality",
    author: "Less Wrong", fandoms: ["Harry Potter"], chapters: 122, preview: {
      rating: "T", warnings: [], categories: [], favs: 20000, follows: 15000, relationships: ["Harry P./Hermione G."], characters: ["Harry P.", "Hermione G.", "Draco M."],
      genres: ["Drama", "Humor"], summary: ["Petunia married a biochemist."], words: 660000, complete: true,
      updated: "2015-03-19", language: "English" } }]));
  assert.strictEqual(JSON.stringify(hooks.ffnCharacters("Harry P., Ginny W.")), JSON.stringify({ relationships: [], characters: ["Harry P.", "Ginny W."] }));
  assert.strictEqual(JSON.stringify(hooks.ffnCharacters("[Harry P., Ginny W.] [Ron W., Hermione G.]").relationships), '["Harry P./Ginny W.","Ron W./Hermione G."]');
  console.log("✓ FF.net author page (own stories only, no favorites, preview with pairings)");
}

// ---------- import: AO3 history, FF.net favorites/follows ----------
{
  const J = x => JSON.stringify(x);
  const home = `<html><body><div id="header"><div id="greeting"><ul class="user navigation actions"><li class="dropdown">
    <a class="dropdown-toggle" href="/users/Musterautor">Hi, Musterautor!</a></li></ul></div></div></body></html>`;
  const { hooks } = load(home, "https://archiveofourown.org/");
  assert.strictEqual(hooks.ao3Username(load(home, "https://archiveofourown.org/").doc), "Musterautor");
  assert.strictEqual(hooks.ao3Username(load("<html><body><a href='/users/login'>Log In</a></body></html>", "https://archiveofourown.org/").doc), null);
  const reading = (id, title, viewed) => `<li id="work_${id}" class="reading work blurb group" role="article"><div class="header module">
    <h4 class="heading"><a href="/works/${id}">${title}</a> by <a rel="author" href="/users/x/pseuds/x">x</a></h4>
    <h5 class="fandoms heading"><a class="tag" href="/t">Harry Potter - J. K. Rowling</a></h5></div>
    <dl class="stats"><dd class="chapters">3/3</dd></dl>
    <div class="user module group"><h4 class="viewed heading"><span>Last visited:</span> ${viewed}</h4></div></li>`;
  const readings = `<html><body><div id="main"><h2 class="heading">1 - 2 of 2 Readings by Musterautor</h2><ol class="reading work index group">
    ${reading(11, "Eins", "20 Nov 2026 (Update available.) Visited 3 times")}
    ${reading(12, "Zwei", "03 Jan 2025 (Marked for Later.) Visited once")}
    <li class="deleted reading work blurb group"><h4 class="heading">This has been deleted, sorry!</h4></li></ol></div></body></html>`;
  const r = hooks.parseAo3Readings(load(readings, "https://archiveofourown.org/users/Musterautor/readings").doc);
  assert.strictEqual(J(r.map(x => [x.sid, x.title, x.last_visited, x.visits, x.update_available, x.marked_later])),
    J([["11", "Eins", Date.parse("2026-11-20T12:00:00Z") / 1000, 3, true, false], ["12", "Zwei", Date.parse("2025-01-03T12:00:00Z") / 1000, 1, false, true]]),
    "date, visits, update, marked for later; deleted works are dropped");
  // FF.net lists (table form) with page change
  const ffnPage = (rows, next) => `<html><body><table id="gui_table1i">${rows.map(([sid, title, au]) =>
    `<tr><td><a href="/s/${sid}/1/${title.replace(/ /g, "-")}">${title}</a> <a href="/s/${sid}/12/">12</a> by <a href="/u/9/${au}">${au}</a></td></tr>`).join("")}</table>
    ${next ? `<center><a href="/favorites/story.php?p=2">Next »</a></center>` : ""}</body></html>`;
  const p1 = load(ffnPage([["101", "Erste Geschichte", "Alpha"], ["102", "Zweite", "Beta"]], true), "https://www.fanfiction.net/favorites/story.php");
  assert.strictEqual(J(hooks.ffnUserList(p1.doc)), J([
    { site: "ffnet", sid: "101", title: "Erste Geschichte", author: "Alpha", fandoms: [], chapters: null },
    { site: "ffnet", sid: "102", title: "Zweite", author: "Beta", fandoms: [], chapters: null }]), "chapter links skipped, author from the row");
  assert.strictEqual(hooks.ffnNextPage(p1.doc, "https://www.fanfiction.net/favorites/story.php"), "https://www.fanfiction.net/favorites/story.php?p=2");
  // collectImport: complete flows with page change and "not logged in"
  const pages = {
    "https://archiveofourown.org/": home,
    "https://archiveofourown.org/users/Musterautor/readings": readings,
    "https://www.fanfiction.net/favorites/story.php": ffnPage([["101", "Erste Geschichte", "Alpha"]], true),
    "https://www.fanfiction.net/favorites/story.php?p=2": ffnPage([["103", "Dritte", "Gamma"], ["101", "Erste Geschichte", "Alpha"]], false),
    "https://www.fanfiction.net/alert/story.php": `<html><body><form action="/login.php"><input type="password"></form></body></html>`,
  };
  const { win: w2 } = load("<html></html>", "https://archiveofourown.org/");
  w2.setTimeout = fn => setTimeout(fn, 0);
  const fetchImpl = async url => new Response(pages[url] || "nope", { status: pages[url] ? 200 : 404 });
  Promise.all([
    w2.FanshelfParsers.collectImport("ao3-history", { fetchImpl }),
    w2.FanshelfParsers.collectImport("ffn-favorites", { fetchImpl }),
    w2.FanshelfParsers.collectImport("ffn-follows", { fetchImpl }).then(() => "no error", e => e.kind),
  ]).then(([hist, fav, follows]) => {
    assert.strictEqual(hist.user, "Musterautor"); assert.strictEqual(J(hist.items.map(x => x.sid)), J(["11", "12"]));
    assert.strictEqual(J(fav.items.map(x => x.sid)), J(["101", "103"]), "two pages, without duplicates");
    assert.strictEqual(follows, "login", "login page recognized");
    console.log("✓ Import: AO3 account, history (date, visits, marked for later), FF.net lists with page change, not logged in");
  }).catch(e => { console.error(e); process.exit(1); });
}

// ---------- Discover: FF.net fandom list + search, filter choices, story fandom, AO3 extras ----------
{
  const zItem = (sid, gray, title = `Story ${sid}`) => `<div class="z-list zhover zpointer "><a class="stitle" href="/s/${sid}/1/X"><img class="lazy cimage" src="/image/1/75/">${title}</a>
    <a href="/s/${sid}/13/X"><span class="icon-chevron-right"></span></a> by <a href="/u/16741263/AelDoh">AelDoh</a> <a class="reviews" href="/r/${sid}/">reviews</a>
    <div class="z-indent z-padtop">Agatha notices discrepancies. HP/DM slash!<div class="z-padtop2 xgray">${gray}</div></div></div>`;
  const browse = `<html><head><title>Harry Potter FanFiction Archive | FanFiction</title></head><body>
    <div id="content_wrapper_inner"><a href="/crossovers/Harry-Potter/224/">Crossovers</a>
    <form name="myform">
      <select name="sortid"><option value="1">Sort: Update Date</option><option value="4">Favorites</option></select>
      <select name="censorid"><option value="10">Rating: All</option><option value="-1">(? Ratings Guide)</option><option value="103">Rated K -&gt; T</option><option value="4">Rated M</option></select>
      <select name="timerange"><option value="0">Time Range: All</option><option value="99">-</option><option value="3">Updated within 1 month</option></select>
      <select name="genreid1"><option value="0">Genre (A): All</option><option value="2">Romance</option></select>
      <select name="_genreid1"><option value="0">Genre</option><option value="10">Angst</option></select>
      <select name="characterid1"><option value="0">All Characters (A)</option><option value="1">Harry P.</option><option value="5">Hermione G.</option></select>
      <select name="_characterid1"><option value="0">Character (A)</option><option value="1">Harry P.</option><option value="5">Hermione G.</option></select>
      <select name="verseid1"><option value="0">World: All</option><option value="447">Hogwarts</option></select>
      <input type="checkbox" name="pm" value="1"> <select name="evil"><option value="1">x</option></select>
    </form>
    ${zItem("14586554", 'Rated: T - English - Adventure/Mystery - Chapters: 13 - Words: 44,320 - Reviews: 8 - Favs: 11 - Follows: 14 - Updated: <span data-xutime="1795967038">17m ago</span> - Published: <span data-xutime="1788102577">Aug 30</span> - [Harry P., Hermione G.] Ron W., [Draco M., Ginny W.]')}
    ${zItem("200", 'Rated: M - English - Romance - Chapters: 2 - Words: 3,000 - Favs: 1 - Published: <span data-xutime="1345061780">Aug 15, 2012</span> - Harry P. - Complete')}
    <center><a href="/book/Harry-Potter/?&srt=1&r=103&p=2">2</a> <a href="/book/Harry-Potter/?&srt=1&r=103&p=2">Next &#187;</a></center>
    </div></body></html>`;
  const { hooks, doc } = load(browse, "https://www.fanfiction.net/book/Harry-Potter/?&srt=1");
  const list = hooks.parseFfnList(doc, "https://www.fanfiction.net/book/Harry-Potter/?&srt=1");
  assert.strictEqual(list.length, 2);
  const a = list[0];
  assert.deepStrictEqual(JSON.parse(JSON.stringify([a.sid, a.title, a.author, a.chapters, a.fandoms])), ["14586554", "Story 14586554", "AelDoh", 13, ["Harry Potter"]]);
  assert.deepStrictEqual([...a.preview.relationships], ["Harry P./Hermione G.", "Draco M./Ginny W."], "bracket pairings in order (first = main)");
  assert.deepStrictEqual(JSON.parse(JSON.stringify([a.preview.rating, a.preview.words, a.preview.favs, a.preview.follows, a.preview.complete])), ["T", 44320, 11, 14, false]);
  assert.ok(a.preview.summary[0].includes("slash"), "summary without the gray line");
  assert.strictEqual(list[1].preview.complete, true);
  assert.strictEqual(hooks.ffnNextPage(doc, "https://www.fanfiction.net/book/Harry-Potter/?&srt=1"), "https://www.fanfiction.net/book/Harry-Potter/?&srt=1&r=103&p=2");

  const f = hooks.parseFfnFilters(doc);
  assert.strictEqual(f.name, "Harry Potter");
  assert.strictEqual(f.category_id, "224");
  assert.deepStrictEqual([...Object.keys(f.fields)].sort(), ["_g1", "g1", "r", "srt", "t"], "only known selects, characters/worlds separately");
  assert.deepStrictEqual([...f.fields.r.map(o => o.value)], ["10", "103", "4"], "help/separator entries dropped");
  assert.deepStrictEqual([...f.characters.map(o => o.label)], ["Harry P.", "Hermione G."]);
  assert.deepStrictEqual([...f.worlds.map(o => o.value)], ["447"]);
  assert.strictEqual(f.pairing, true);

  // search results: the fandom comes from the gray line; "ppage" pagination
  const search = `<html><head><title>Search | FanFiction</title></head><body>
    ${zItem("8432465", 'Black Butler - Rated: T - English - Chapters: 1 - Words: 772 - Reviews: 7 - Favs: 13 - Published: <span data-xutime="1345061780">Aug 15, 2012</span> - Sebastian M., Ciel P. - Complete', "<b>Time</b> Traveler")}
    ${zItem("9", 'Crossover - Harry Potter &amp; Naruto - Rated: K+ - English - Chapters: 3 - Words: 9,000 - Published: <span data-xutime="1345061780">x</span>')}
    <a href="?ready=1&keywords=time+travel&type=story&ppage=2">Next &#187;</a></body></html>`;
  const s = load(search, "https://www.fanfiction.net/search/?ready=1&keywords=time+travel&type=story");
  const found = s.hooks.parseFfnList(s.doc, "https://www.fanfiction.net/search/?ready=1&keywords=time+travel&type=story");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(found.map(x => [x.sid, x.title, x.fandoms]))), [["8432465", "Time Traveler", ["Black Butler"]], ["9", "Story 9", ["Harry Potter", "Naruto"]]]);
  assert.strictEqual(s.hooks.ffnNextPage(s.doc, "https://www.fanfiction.net/search/?ready=1&keywords=time+travel&type=story"),
    "https://www.fanfiction.net/search/?ready=1&keywords=time+travel&type=story&ppage=2");

  // the fandom of a saved story (breadcrumb)
  const story = load(`<html><body><div id="pre_story_links"><span class="lc-left"><a class="xcontrast_txt" href="/book/">Books</a> » <a class="xcontrast_txt" href="/book/Harry-Potter/">Harry Potter</a></span></div></body></html>`,
    "https://www.fanfiction.net/s/1/1/");
  assert.deepStrictEqual({ ...story.hooks.ffnStoryFandom(story.doc) }, { name: "Harry Potter", url: "https://www.fanfiction.net/book/Harry-Potter/" });
  const cross = load(`<html><body><div id="pre_story_links"><a href="/crossovers/">Crossover</a> » <a href="/Harry-Potter-and-Naruto-Crossovers/224/1402/">Harry Potter + Naruto Crossover</a></div></body></html>`,
    "https://www.fanfiction.net/s/1/1/");
  assert.deepStrictEqual({ ...cross.hooks.ffnStoryFandom(cross.doc) }, { name: "Harry Potter + Naruto", url: "https://www.fanfiction.net/Harry-Potter-and-Naruto-Crossovers/224/1402/" });

  // AO3 blurb: categories, kudos, hits
  const blurb = load(`<html><body><ol><li id="work_77" class="work blurb group"><div class="header module">
    <h4 class="heading"><a href="/works/77">W</a> by <a rel="author" href="/users/x">x</a></h4>
    <h5 class="fandoms heading"><a class="tag">Harry Potter - J. K. Rowling</a></h5>
    <ul class="required-tags"><li><span class="rating-teen rating" title="Teen And Up Audiences"><span class="text">Teen</span></span></li>
      <li><span class="category-multi category" title="F/M, M/M"><span class="text">F/M, M/M</span></span></li></ul></div>
    <ul class="tags commas"><li class="relationships"><a class="tag">Harry Potter/Hermione Granger</a></li></ul>
    <dl class="stats"><dd class="words">50,000</dd><dd class="chapters">10/10</dd><dd class="kudos"><a>1,234</a></dd><dd class="hits">56,789</dd></dl></li></ol></body></html>`,
    "https://archiveofourown.org/tags/x/works");
  const [w] = blurb.hooks.parseAo3Blurbs(blurb.doc);
  assert.deepStrictEqual(JSON.parse(JSON.stringify([w.preview.categories, w.preview.kudos, w.preview.hits])), [["F/M", "M/M"], 1234, 56789]);
  console.log("✓ Discover: FF.net fandom list + search (pairings, fandoms, pages), filter choices, story fandom, AO3 categories/kudos");
}

// ---------- AO3 series ----------
{
  const work = `<html><body><dl class="work meta group"><dd class="series">
    <span class="series"><a class="previous" href="/works/1">← Previous Work</a><span class="position">Part 2 of <a href="/series/3084219">The Cadence Opus</a></span><a class="next" href="/works/3">Next Work →</a></span>
    <span class="series"><span class="position">Part 11 of <a href="/series/77">Drabbles</a></span></span></dd></dl></body></html>`;
  const { hooks, doc } = load(work, "https://archiveofourown.org/works/2");
  assert.strictEqual(JSON.stringify(hooks.parseAo3Series(doc)),
    JSON.stringify([{ id: "3084219", name: "The Cadence Opus", part: 2 }, { id: "77", name: "Drabbles", part: 11 }]));

  const seriesPage = (works, next) => `<html><body><h2 class="heading">The Cadence Opus</h2>
    <dl class="series meta group"><dt>Stats:</dt><dd><dl class="stats"><dt class="words">Words:</dt><dd class="words">1,012,957</dd>
    <dt class="works">Works:</dt><dd class="works">22</dd><dt>Complete:</dt><dd>No</dd></dl></dd></dl>
    <ul class="series work index group">${works.map(n => `<li id="work_${n}" class="work blurb group"><div class="header module">
      <h4 class="heading"><a href="/works/${n}">Work ${n}</a> by <a rel="author" href="/users/m">motswolo</a></h4></div></li>`).join("")}</ul>
    ${next ? `<ol class="pagination actions"><li class="next"><a rel="next" href="${next}">Next →</a></li></ol>` : ""}</body></html>`;
  const s1 = hooks.parseSeriesPage(load(seriesPage([10, 11], "/series/3084219?page=2"), "https://archiveofourown.org/series/3084219").doc, "3084219");
  assert.strictEqual(s1.name, "The Cadence Opus"); assert.strictEqual(s1.total, 22); assert.strictEqual(s1.complete, false);
  assert.strictEqual(s1.next, "/series/3084219?page=2");
  assert.strictEqual(JSON.stringify(s1.works[0]), JSON.stringify({ sid: "10", title: "Work 10", author: "motswolo", chapters: null, fandoms: [] }));

  // fetchSeries follows the pagination and numbers the parts
  const { win } = load("<html></html>", "https://archiveofourown.org/");
  const pages = { "https://archiveofourown.org/series/3084219": seriesPage([10, 11], "/series/3084219?page=2"),
                  "https://archiveofourown.org/series/3084219?page=2": seriesPage([12], null) };
  win.setTimeout = (fn) => setTimeout(fn, 0);
  const fetchImpl = async url => new Response(pages[url], { status: pages[url] ? 200 : 404 });
  win.FanshelfParsers.fetchSeries("3084219", { fetchImpl }).then(all => {
    assert.strictEqual(JSON.stringify(all.works.map(w => [w.sid, w.part])), JSON.stringify([["10", 1], ["11", 2], ["12", 3]]));
    assert.strictEqual(all.next, undefined);
    console.log("✓ AO3 series (work page, series page, pagination)");
    console.log("All parser tests passed.");
  }).catch(e => { console.error(e); process.exit(1); });
}
