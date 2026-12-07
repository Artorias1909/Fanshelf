// Reception: public numbers on AO3/FF.net pages, comments and reviews (parsers and page-by-page loading).
// Run: npm install && npm test
const assert = require("assert");
const { load } = require("./test_parsers");
// values from the page's window are from another realm → compare as JSON
const same = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);

(async () => {
  // ---------- AO3: numbers from the work page ----------
  const stats = `<dl class="stats"><dt class="published">Published:</dt><dd class="published">2025-01-01</dd>
    <dt class="words">Words:</dt><dd class="words">120,000</dd><dt class="chapters">Chapters:</dt><dd class="chapters">12/12</dd>
    <dt class="comments">Comments:</dt><dd class="comments">1,234</dd><dt class="kudos">Kudos:</dt><dd class="kudos">5,678</dd>
    <dt class="bookmarks">Bookmarks:</dt><dd class="bookmarks"><a href="/works/1/bookmarks">901</a></dd>
    <dt class="hits">Hits:</dt><dd class="hits">123,456</dd></dl>`;
  let { hooks, doc } = load(`<html><body>${stats}</body></html>`, "https://archiveofourown.org/works/1");
  same({ ...hooks.ao3Stats(doc) }, { kudos: 5678, hits: 123456, comments: 1234, bookmarks: 901 });
  // a fresh work without kudos/comments: zeros, not errors
  ({ hooks, doc } = load(`<html><body><dl class="stats"><dd class="hits">3</dd></dl></body></html>`, "https://archiveofourown.org/works/1"));
  same({ ...hooks.ao3Stats(doc) }, { kudos: 0, hits: 3, comments: 0, bookmarks: 0 });

  // ---------- FF.net: numbers from the meta line ----------
  same({ ...hooks.ffnStats("Rated: Fiction T - English - Romance - Chapters: 30 - Words: 200,000 - Reviews: 1,503 - Favs: 4,321 - Follows: 3,210 - Updated: 5/1") },
    { reviews: 1503, favs: 4321, follows: 3210 });
  same({ ...hooks.ffnStats("Rated: K - English - Words: 900") }, { reviews: 0, favs: 0, follows: 0 });
  console.log("✓ Reception: kudos/hits/comments/bookmarks (AO3), reviews/favs/follows (FF.net)");

  // ---------- AO3 comments: threads, replies, guests, chapters, deleted ones ----------
  const comment = (id, who, ch, text, extra = "") => `<li class="odd comment group user-1" id="comment_${id}" role="article">
    <h4 class="heading byline">${who}${ch ? ` <span class="parent">on <a href="/works/1/chapters/9">Chapter ${ch}</a></span>` : ""}
      <span class="posted datetime"><span class="date">01</span> <abbr class="month">Dec</abbr> <span class="year">2026</span></span></h4>
    <div class="icon"></div>${text === null ? "" : `<blockquote class="userstuff"><p>${text}</p><p>Second line</p></blockquote>`}${extra}</li>`;
  const user = (u, p = u) => `<a href="/users/${u}/pseuds/${p}">${p} (${u})</a>`;
  const thread = `<ol class="pagination actions"><li class="previous">← Previous</li><li><span class="current">1</span></li>
      <li><a href="/comments/show_comments?page=2&amp;work_id=1">2</a></li><li><a href="/comments/show_comments?page=3&amp;work_id=1">3</a></li>
      <li class="next"><a rel="next" href="/comments/show_comments?page=2&amp;work_id=1">Next →</a></li></ol>
    <ol class="thread">
      ${comment(11, user("reader"), 3, "Loved the <em>dialogue</em>!")}
      <li><ol class="thread">${comment(12, user("Autorin", "Pseud"), 3, "Thank you!")}
        <li><ol class="thread">${comment(13, user("reader"), 3, "You're welcome")}</ol></li></ol></li>
      ${comment(14, `<span>Gast</span><span class="role"> (Guest)</span>`, 5, "Pacing was slow")}
      ${comment(15, user("x"), 5, null, "<p>(Previous comment deleted.)</p>")}
    </ol>`;
  ({ hooks, doc } = load(`<html><body><div id="comments_placeholder">${thread}</div></body></html>`, "https://archiveofourown.org/works/1"));
  const r = hooks.parseAo3Comments(doc);
  assert.strictEqual(r.comments.length, 4, "deleted comment skipped");
  same(r.comments.map(c => [c.cid, c.parent, c.chapter, c.user]),
    [["11", null, 3, "reader"], ["12", "11", 3, "Autorin"], ["13", "12", 3, "reader"], ["14", null, 5, ""]]);
  assert.strictEqual(r.comments[0].text, "Loved the dialogue!\nSecond line");
  assert.strictEqual(r.comments[3].author, "Gast");
  assert.strictEqual(r.comments[0].posted, "01 Dec 2026");
  same([r.next, r.last], [true, 3]);

  // AO3's JavaScript answer → the same HTML
  const escape = html => html.replace(/\\/g, "\\\\").replace(/<\//g, "<\\/").replace(/\n/g, "\\n").replace(/"/g, '\\"').replace(/'/g, "\\'");
  const js = `$j("#show_comments_link").html("<a>Hide</a>");\n$j("#comments_placeholder").html("${escape('<ol class="pagination"></ol>')}");\n` +
    `$j("#comments_placeholder").append("${escape(thread)}");\n$j("#comments_placeholder").append("</ol>");`;
  const html = hooks.ao3CommentsFromJs(js);
  assert(html.includes('id="comment_13"') && html.includes("You're welcome") && !html.includes("Hide"));

  // page by page: the light variant first; when it fails, the work page; stops at the last page / maxPages
  const { win } = load("<html></html>", "https://archiveofourown.org/");
  const P = win.FanshelfParsers;
  const page = (n, last) => `<ol class="pagination">${last > n ? `<li class="next"><a rel="next" href="?page=${n + 1}">Next</a></li>` : ""}</ol>
    <ol class="thread">${comment(100 + n, user("r" + n), 1, "Comment on page " + n)}</ol>`;
  const asked = [];
  const xhrFetch = async url => { asked.push(url); const n = +new URL(url).searchParams.get("page");
    return new Response(`$j("#comments_placeholder").html("${escape(page(n, 3))}");`, { status: 200 }); };
  let res = await P.fetchAo3Comments("1", { xhrFetch, delayMs: 0 });
  same(res.comments.map(c => c.cid), ["101", "102", "103"]);
  assert.strictEqual(res.complete, true);
  assert(asked[0].endsWith("/comments/show_comments?work_id=1&page=1"));
  // light variant refused → the work page with comments (whole text) from then on
  const pagesAsked = [];
  const fetchImpl = async url => { pagesAsked.push(url); const n = +new URL(url).searchParams.get("page");
    return new Response(`<html><body><div id="workskin"></div><div id="comments_placeholder">${page(n, 5)}</div></body></html>`, { status: 200 }); };
  res = await P.fetchAo3Comments("1", { xhrFetch: async () => new Response("", { status: 422 }), fetchImpl, delayMs: 0, maxPages: 2 });
  same(res.comments.map(c => c.cid), ["101", "102"]);
  assert.strictEqual(res.complete, false, "stopped by maxPages");
  assert(pagesAsked[0].includes("/works/1?show_comments=true&view_full_work=true"));
  console.log("✓ Reception: AO3 comments (threads, replies, guests, deleted ones, JavaScript answer, pages, fallback)");

  // ---------- FF.net reviews ----------
  const review = (who, ch, t, text) => `<tr><td style="padding-top:10px"><img class="round36" src="x">${who}
     <small style="color:gray">chapter ${ch} . <span data-xutime="${t}">Jan 1</span></small><div style="margin-top:5px">${text}</div>
     <div class="reply"></div></td></tr>`;
  const ffnPage = (n, last) => `<html><body><table id="gui_table1i" class="table table-striped"><tbody>
     ${review('<a href="/u/77/Leser">Leser</a>', 2, 1700000000, "Great chapter, " + n)}
     ${review(" Guest Name ", 5, 1700000100, "Too much angst " + n)}</tbody></table>
     ${last > n ? `<a href="/r/5/0/${n + 1}/">Next »</a>` : ""}</body></html>`;
  ({ hooks, doc } = load(ffnPage(1, 2), "https://www.fanfiction.net/r/5/0/1/"));
  const f = hooks.parseFfnReviews(doc);
  same(f.comments.map(c => [c.author, c.user, c.chapter, c.posted]),
    [["Leser", "77", 2, "2023-11-14"], ["Guest Name", "", 5, "2023-11-14"]]);
  assert.strictEqual(f.comments[0].text, "Great chapter, 1");
  assert.strictEqual(f.next, true);
  const ffnAsked = [];
  res = await P.fetchFfnReviews("5", { delayMs: 0, fetchImpl: async url => { ffnAsked.push(url);
    return new Response(ffnPage(+url.match(/\/0\/(\d+)\//)[1], 2), { status: 200 }); } });
  assert.strictEqual(res.comments.length, 4);
  same(ffnAsked, ["https://www.fanfiction.net/r/5/0/1/", "https://www.fanfiction.net/r/5/0/2/"]);
  console.log("✓ Reception: FF.net reviews (users, guests, chapters, pages)");
  console.log("All reception tests passed.");
})().catch(e => { console.error(e); process.exit(1); });
