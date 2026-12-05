// The app's author logic with real data shapes from the library. Run: node tests/test_authors.js
const assert = require("assert");
const A = require("../web/authors.js");
const st = (id, site, author, author_url, extra = {}) => ({ id, site, sid: String(id), title: "T" + id, author, author_url,
  fandoms: ["Harry Potter"], words: 1000, chapter_count: 3, status: "complete", read_state: "unread", series: [], aliases: [], ...extra });
const stories = [
  st(1, "ao3", "ProfessorQuill", "https://archiveofourown.org/users/ProfessorQuill/pseuds/ProfessorQuill"),
  st(2, "ao3", "ProfessorQuill", "https://archiveofourown.org/users/ProfessorQuill/pseuds/ProfessorQuill", { read_state: "read" }),
  st(3, "ao3", "CatsAreCool (Rachel500), Rachel500", "https://archiveofourown.org/users/Rachel500/pseuds/CatsAreCool"),
  st(4, "ao3", "CatsAreCool (Rachel500)", "https://archiveofourown.org/users/Rachel500/pseuds/CatsAreCool", { status: "in_progress" }),
  st(5, "ffnet", "missmusicluver", "https://www.fanfiction.net/u/3380788/missmusicluver"),
  st(6, "ao3", "Missmusicluver", "https://archiveofourown.org/users/Missmusicluver/pseuds/Missmusicluver"),
  st(7, "ffnet", "Darkened Void", "https://www.fanfiction.net/u/2313938/Darkened-Void"),
  st(8, "ao3", "Anonymous", ""),
  st(9, "ao3", "Writer A, Writer B", "https://archiveofourown.org/users/WriterA/pseuds/Writer%20A"),
];
assert.deepStrictEqual(A.parse(stories[2]).map(a => [a.key, a.name, a.pseud]), [["rachel500", "Rachel500", "CatsAreCool"]]);
assert.deepStrictEqual(A.parse(stories[8]).map(a => a.name), ["WriterA", "Writer B"]);
const map = A.build(stories);
const r = map.get("rachel500");
assert.strictEqual(r.name, "Rachel500"); assert.deepStrictEqual(r.pseuds, ["CatsAreCool"]);
assert.deepStrictEqual(r.stories.map(s => s.id), [3, 4]);
assert.strictEqual(r.profiles.ao3, "https://archiveofourown.org/users/Rachel500");
const m = map.get("missmusicluver");
assert.deepStrictEqual(m.stories.map(s => s.id), [5, 6], "both sites = one person");
assert.deepStrictEqual(Object.keys(m.profiles).sort(), ["ao3", "ffnet"]);
assert.strictEqual(map.get("darkenedvoid").profiles.ffnet, "https://www.fanfiction.net/u/2313938/Darkened-Void");
assert.strictEqual(map.get("anonymous").anonymous, true); assert.strictEqual(map.get("anonymous").profiles.ao3, undefined);
const s = A.stats(map.get("professorquill"));
assert.deepStrictEqual([s.count, s.words, s.read, s.complete], [2, 2000, 1, 2]);
// matching an online list: existing, missing, more chapters, crosspost by title
const online = [{ site: "ao3", sid: "1", title: "T1", chapters: 3 }, { site: "ao3", sid: "2", title: "T2", chapters: 5 },
                { site: "ao3", sid: "77", title: "Ganz neu", chapters: 1 }, { site: "ffnet", sid: "88", title: "The T1", chapters: 3 }];
const c = A.compare(map.get("professorquill"), online, stories);
assert.deepStrictEqual(c.missing.map(x => x.sid), ["77"]);
assert.deepStrictEqual(c.updates.map(x => x.sid), ["2"]);
assert.deepStrictEqual(c.have.map(x => x.sid), ["1", "88"]);

// frequent tags: saved stories (AO3 + FF.net, real tag shapes) and online works with preview
const works = [
  { site: "ao3", fandoms: ["Harry Potter - J. K. Rowling"], tags: { relationships: ["Hermione Granger/Harry Potter"], freeform: ["Time Travel", "Fluff"] } },
  { site: "ao3", fandoms: ["Harry Potter - J. K. Rowling", "Percy Jackson and the Olympians - Rick Riordan"],
    tags: { relationships: ["Harry Potter/Hermione Granger", "Harry Potter & Ron Weasley"], freeform: ["Time Travel"] } },
  { site: "ffnet", fandoms: ["Harry Potter"], tags: { characters: ["[Harry P., Hermione G.] Ron W."], genres: ["Romance", "Humor"] } },
  { site: "ffnet", fandoms: ["Harry Potter"], tags: { characters: ["Annabeth C., Percy J."], genres: ["Romance"] } },
  { site: "ao3", sid: "77", fandoms: ["Harry Potter - J. K. Rowling"], preview: { relationships: ["Hermione Granger/Harry Potter"], genres: ["Fluff"] } },
];
const top = A.topTags(works);
assert.strictEqual(top.works, 5);
assert.deepStrictEqual(top.fandoms, [["Harry Potter", 5], ["Percy Jackson and the Olympians", 1]]);
assert.deepStrictEqual(top.pairings, [["Harry Potter/Hermione Granger", 3], ["Harry P./Hermione G.", 1], ["Harry Potter & Ron Weasley", 1]],
  "A/B = B/A, FF.net pairings only from [brackets], counted once per work");
assert.deepStrictEqual(top.genres, [["Fluff", 2], ["Romance", 2], ["Time Travel", 2], ["Humor", 1]]);
assert.deepStrictEqual(A.workTags(works[3]).pairings, [], "no pairing without brackets");
// pairings for the library filter: FF.net short names → the full AO3 names of the library
const lib = [
  { site: "ao3", fandoms: [], tags: { relationships: ["Hermione Granger/Harry Potter"], characters: ["Harry Potter", "Nymphadora Tonks"] } },
  { site: "ao3", fandoms: [], tags: { relationships: ["Daphne Greengrass/Draco Malfoy", "Daphne Gray/Draco Malfoy"], characters: [] } },
  { site: "ao3", fandoms: [], tags: { relationships: ["Harry Potter/Ginny Weasley"], characters: ["Harry Potter"] } },
  { site: "ffnet", fandoms: [], tags: { characters: ["[Harry P., Hermione G.] N. Tonks"] } },
  { site: "ffnet", fandoms: [], tags: { characters: ["[Harry P., N. Tonks, Arya]"] } },
  { site: "ffnet", fandoms: [], tags: { characters: ["Harry P., Hermione G."] } },
  { site: "ffnet", fandoms: [], tags: { characters: ["[Daphne G., Draco M.]"] } },
];
assert.deepStrictEqual([...A.pairingsOf(lib).values()], [["Harry Potter/Hermione Granger"], ["Daphne Greengrass/Draco Malfoy", "Daphne Gray/Draco Malfoy"],
  ["Ginny Weasley/Harry Potter"], ["Harry Potter/Hermione Granger"], ["Arya/Harry Potter/Nymphadora Tonks"], [], ["Daphne G./Draco Malfoy"]],
  "short names expanded, ambiguous ones (Daphne Greengrass/Gray) stay, A/B = B/A, no pairing without brackets");
// a clearly dominant full name wins ("Harry Potter" 9× vs. "Harry James Potter" 1×)
const many = [...Array(9)].map(() => ({ site: "ao3", fandoms: [], tags: { relationships: [], characters: ["Harry Potter"] } }));
assert.strictEqual(A.expander([...many, { site: "ao3", fandoms: [], tags: { relationships: [], characters: ["Harry James Potter"] } }]).character("Harry P."), "Harry Potter");
console.log("✓ Authors: pseuds, co-authors, both sites, Anonymous, numbers, online matching, frequent tags, pairings");
