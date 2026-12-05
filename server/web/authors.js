"use strict";
// Derive authors from the saved stories.
// - AO3 pseuds ("CatsAreCool (Rachel500)") belong to the account (Rachel500)
// - several authors ("A, B") are counted individually
// - the same name on AO3 and FF.net (ignoring case, spaces and special characters) = the same person
const Authors = (() => {
  const key = s => (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const NO_PROFILE = new Set(["anonymous", "orphanaccount", ""]);
  const titleKey = s => key(s).replace(/^(the|a|an|der|die|das)(?=[a-z0-9])/, "");

  /** → [{key, name, pseud, site, url}] (without duplicates) */
  function parse(story) {
    const out = [];
    if (story.site === "ao3") {
      const m = (story.author_url || "").match(/\/users\/([^/?#]+)/);
      const firstUser = m ? decodeURIComponent(m[1]) : null;
      const parts = (story.author || "").split(/,\s+/).map(x => x.trim()).filter(Boolean);
      parts.forEach((p, i) => {
        const mm = p.match(/^(.*\S)\s+\(([^()]+)\)$/);          // "Pseud (Account)"
        let user = mm ? mm[2] : p;
        if (!mm && i === 0 && firstUser) user = firstUser;   // account name from the URL (pseud without parentheses)
        const pseud = mm ? mm[1] : (user !== p ? p : null);
        out.push({ key: key(user), name: user, pseud: pseud && key(pseud) !== key(user) ? pseud : null, site: "ao3",
                   url: NO_PROFILE.has(key(user)) ? null : `https://archiveofourown.org/users/${encodeURIComponent(user)}` });
      });
    } else if (story.author) {
      out.push({ key: key(story.author), name: story.author, pseud: null, site: story.site,
                 url: story.author_url || null });
    }
    return out.filter((a, i) => a.key && out.findIndex(b => b.key === a.key) === i);
  }

  /** All authors: Map key → {key, name, pseuds[], profiles{ao3, ffnet}, stories[]} */
  function build(stories) {
    const map = new Map();
    for (const s of stories) {
      for (const a of parse(s)) {
        let au = map.get(a.key);
        if (!au) map.set(a.key, au = { key: a.key, names: new Map(), pseuds: new Set(), profiles: {}, stories: [] });
        au.names.set(a.name, (au.names.get(a.name) || 0) + 1);
        if (a.pseud) au.pseuds.add(a.pseud);
        if (a.url && !au.profiles[a.site]) au.profiles[a.site] = a.url;
        if (!au.stories.includes(s)) au.stories.push(s);
      }
    }
    for (const au of map.values()) {
      au.name = [...au.names].sort((x, y) => y[1] - x[1])[0][0];
      au.pseuds = [...au.pseuds].filter(p => key(p) !== au.key);
      au.anonymous = NO_PROFILE.has(au.key);
      delete au.names;
    }
    return map;
  }

  // merge "Harry Potter - J. K. Rowling" (AO3) and "Harry Potter" (FF.net)
  const fandomBase = f => f.split(/\s[-–]\s|\s\(/)[0].trim();

  /** Normalize a pairing: "Hermione Granger/Harry Potter" = "Harry Potter/Hermione Granger". */
  function pairing(rel) {
    const sep = rel.includes("/") ? "/" : (rel.includes(" & ") ? " & " : null);
    return sep ? rel.split(sep).map(x => x.trim()).filter(Boolean).sort((a, b) => a.localeCompare(b)).join(sep) : rel.trim();
  }

  /** Pairings from FF.net characters: groups in [square brackets] → "A/B". */
  function ffnPairings(chars) {
    return [...String(chars || "").matchAll(/\[([^\]]+)\]/g)]
      .map(m => m[1].split(/,\s*/).map(x => x.trim()).filter(Boolean)).filter(g => g.length > 1).map(g => g.join("/"));
  }

  /**
   * Fandoms, pairings, genres and characters of a work – a saved story or an online entry with `preview`.
   * Genres: FF.net genres or AO3's freeform tags (AO3 has no fixed genres).
   */
  function workTags(w) {
    let pairings, genres, characters;
    if (w.preview) {
      pairings = w.preview.relationships || [];
      genres = w.preview.genres || [];
      characters = w.preview.characters || [];
    } else {
      const t = w.tags || {};
      pairings = w.site === "ao3" ? (t.relationships || []) : (t.characters || []).flatMap(ffnPairings);
      genres = w.site === "ao3" ? (t.freeform || []) : (t.genres || []);
      // FF.net: "[Harry P., Hermione G.] Ron W." → individual names
      characters = w.site === "ao3" ? (t.characters || [])
        : (t.characters || []).flatMap(c => c.replace(/[[\]]/g, ",").split(/,\s*/)).map(x => x.trim()).filter(Boolean);
    }
    return { fandoms: [...new Set((w.fandoms || []).map(fandomBase))], pairings: [...new Set(pairings.map(pairing))],
             genres: [...new Set(genres)], characters: [...new Set(characters)] };
  }

  /**
   * FF.net abbreviates names ("Harry P.", "N. Tonks"), AO3 doesn't ("Harry Potter", "Nymphadora Tonks"). So the same
   * character or pairing isn't counted twice, short names are mapped to the full AO3 name – but only if exactly one
   * full name of the library fits – or one clearly dominates (first name + initial of the last name, or initial + last name).
   * → {character(name), pairing(p)}
   */
  function expander(stories) {
    const forms = full => {
      const w = full.replace(/\s*\([^)]*\)\s*$/, "").split(/\s+/).filter(Boolean);   // "Natasha Romanov (Marvel)"
      if (w.length < 2) return [];
      const last = w[w.length - 1];
      return [`${w[0]} ${last[0]}.`, `${w[0][0]}. ${last}`, ...(w.length > 2 ? [`${w[0]} ${w[1][0]}.`] : [])];
    };
    const candidates = new Map();
    for (const s of stories) {
      if (s.site !== "ao3") continue;
      const tg = workTags(s);
      for (const name of [...tg.characters, ...tg.pairings.flatMap(p => p.split(/\/| & /))])
        for (const k of forms(name.trim())) {
          if (/\.$|^\S\. /.test(name.trim())) continue;                    // an abbreviation itself
          const c = candidates.get(k) || candidates.set(k, new Map()).get(k);
          c.set(name.trim(), (c.get(name.trim()) || 0) + 1);
        }
    }
    // one full name, or one that clearly dominates ("Harry Potter" 1161× vs. "Harry James Potter" 1×)
    const best = new Map();
    for (const [k, c] of candidates) {
      const [top, n] = [...c].sort((a, b) => b[1] - a[1])[0], total = [...c.values()].reduce((a, b) => a + b, 0);
      if (n / total >= 0.9) best.set(k, top);
    }
    const full = n => best.get(n.trim()) || n.trim();
    return {
      character: full,
      pairing: p => pairing(p.includes(" & ") ? p.split(" & ").map(full).join(" & ") : p.split("/").map(full).join("/")),
    };
  }

  /** Pairings of every story, FF.net short names expanded → Map story → [pairing]. */
  function pairingsOf(stories) {
    const names = expander(stories);
    return new Map(stories.map(s => {
      const p = workTags(s).pairings;
      return [s, s.site === "ao3" ? p : [...new Set(p.map(names.pairing))]];
    }));
  }

  /**
   * Weight of a story for "favorites" (statistics) and suggestions (Discover):
   * 1 per story, read +2, reading +1, dropped −0.5, favorite +3,
   * own rating: 5★ +3, 4★ +1.5, 3★ ±0, 2★ −1.5, 1★ −3.
   */
  const weight = s => 1 + (s.favorite ? 3 : 0) + ({ read: 2, reading: 1, dropped: -0.5 }[s.read_state] || 0)
    + (s.my_rating ? (s.my_rating - 3) * 1.5 : 0);

  /** Count frequencies → [[value, count], …] descending (ties alphabetically). */
  function countAll(lists) {
    const m = new Map();
    lists.forEach(list => list.forEach(v => m.set(v, (m.get(v) || 0) + 1)));
    return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  /**
   * Most frequent tags of an author across several works (saved + possibly missing online works).
   * @returns {{works:number, fandoms:Array, pairings:Array, genres:Array}}
   */
  function topTags(works) {
    const tags = works.map(workTags);
    return { works: works.length, fandoms: countAll(tags.map(t => t.fandoms)),
             pairings: countAll(tags.map(t => t.pairings)), genres: countAll(tags.map(t => t.genres)) };
  }

  /** Numbers for the profile */
  function stats(au) {
    const st = au.stories;
    const fandoms = new Map();
    st.forEach(s => new Set(s.fandoms.map(fandomBase)).forEach(f => fandoms.set(f, (fandoms.get(f) || 0) + 1)));
    const series = new Set(st.flatMap(s => (s.series || []).map(x => x.id)));
    const dates = st.map(s => s.updated || s.published).filter(Boolean).sort();
    return {
      count: st.length,
      words: st.reduce((a, s) => a + (s.words || 0), 0),
      chapters: st.reduce((a, s) => a + (s.chapter_count || 0), 0),
      complete: st.filter(s => s.status === "complete").length,
      inProgress: st.filter(s => s.status !== "complete").length,
      read: st.filter(s => s.read_state === "read").length,
      reading: st.filter(s => s.read_state === "reading").length,
      favorites: st.filter(s => s.favorite).length,
      series: series.size,
      sites: [...new Set(st.map(s => s.site))],
      fandoms: [...fandoms].sort((a, b) => b[1] - a[1]),
      lastUpdate: dates.at(-1) || null,
    };
  }

  /** Compare an online work list with the library → {missing, updates, have} */
  function compare(au, items, allStories) {
    const bySite = new Map();
    for (const s of allStories) {
      bySite.set(`${s.site}:${s.sid}`, s);
      for (const al of s.aliases || []) bySite.set(`${al.site}:${al.sid}`, s);
    }
    const ownTitles = new Map(au.stories.map(s => [titleKey(s.title), s]));
    const missing = [], updates = [], have = [];
    for (const it of items) {
      const s = bySite.get(`${it.site}:${it.sid}`) || ownTitles.get(titleKey(it.title));   // crossposts too
      if (!s) missing.push(it);
      else if (it.chapters && it.chapters > s.chapter_count && s.site === it.site) updates.push({ ...it, story: s });
      else have.push({ ...it, story: s });
    }
    return { missing, updates, have };
  }

  return { key, parse, build, stats, compare, topTags, workTags, pairing, expander, pairingsOf, fandomBase, weight };
})();
if (typeof module !== "undefined") module.exports = Authors;
