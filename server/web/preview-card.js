"use strict";
/**
 * Preview card of an online work (author profile, Discover, web search): site, rating, title (→ Fanshelf's reader), action,
 * key facts, AO3 warnings, pairings, characters, genre & tags and summary (expandable).
 *
 * Input is an entry from the extension's work lists: {site, sid, title, author, fandoms, chapters,
 * preview?: {rating, categories?, warnings, relationships, characters, genres, summary[], words, complete, updated, language,
 * kudos? (AO3), favs? (FF.net)}}.
 * All texts are inserted as text nodes (FS.h) – never as HTML.
 */
const PreviewCard = (() => {
  const { h, fmtNum } = FS;

  /** Fanshelf's reader for a work that isn't saved ("read before saving"). */
  const readUrl = it => `/read?site=${encodeURIComponent(it.site)}&sid=${encodeURIComponent(it.sid)}`;
  const workUrl = it => it.site === "ao3" ? `https://archiveofourown.org/works/${it.sid}` : `https://www.fanfiction.net/s/${it.sid}/1/`;

  /** Rating as a colored badge (level via FS.ratingLevel). */
  function rating(r) {
    const s = String(r || "").replace(/^Fiction\s+/, "").trim();
    const short = { "General Audiences": "General", "Teen And Up Audiences": "Teen" }[s] || s || t("prev.notRated");
    return h("span", { class: `rating r-${FS.ratingLevel(s)}`, title: t("prev.rating") + ": " + (s || t("prev.notRated")) }, short);
  }

  /**
   * Chips (at most `max`, the rest as "+N"). `interactive`: buttons with data-kind/data-value, so a page can
   * offer actions on click (Discover: "always exclude").
   */
  function chips(list, cls, max = 10, interactive = false) {
    return h("span", { class: "prev-chips" }, ...list.slice(0, max).map(x => interactive
      ? h("button", { type: "button", class: "chip act " + cls, "data-kind": cls, "data-value": x, title: t("prev.chipAct") }, x)
      : h("span", { class: "chip static " + cls }, x)),
      list.length > max ? h("span", { class: "muted small" }, ` +${list.length - max}`) : null);
  }

  /**
   * @param {object} it        work (see above)
   * @param {object} opts
   * @param {Node}   opts.action    button/state on the right of the header
   * @param {string} [opts.kind]    CSS class of the card (e.g. "missing", "update")
   * @param {string} [opts.chapters] text instead of "N ch." (e.g. "2 → 4 ch.")
   * @param {Node}   [opts.extra]   extra line below the key facts (e.g. "found via …")
   * @param {boolean} [opts.showAuthor=true] author in the key facts (redundant in the author profile)
   * @param {boolean} [opts.interactive=false] pairings, characters and tags as clickable chips (see chips)
   * @returns {HTMLLIElement}
   */
  function render(it, { action, kind = "", chapters, extra, showAuthor = true, interactive = false } = {}) {
    const p = it.preview;
    const meta = [
      it.fandoms && it.fandoms.length ? [...new Set(it.fandoms.map(Authors.fandomBase))].join(", ") : null,
      showAuthor && it.author ? t("card.by") + " " + it.author : null,
      chapters || (it.chapters ? t("au.chapters", { n: it.chapters }) : null),
      p && p.words ? t("card.words", { n: fmtNum(p.words) }) : null,
      p && p.complete !== null && p.complete !== undefined ? (p.complete ? "✓ " + t("status.complete") : t("status.in_progress")) : null,
      p && p.updated ? t("prev.updated", { date: p.updated }) : null,
      p && p.language ? p.language : null,
      p && p.categories && p.categories.length ? p.categories.join(", ") : null,
      p && p.kudos ? t("prev.kudos", { n: fmtNum(p.kudos) }) : null,
      p && p.favs ? t("prev.favs", { n: fmtNum(p.favs) }) : null,
    ].filter(Boolean).join(" · ");

    const card = h("li", { class: "online-row online-card " + kind },
      h("div", { class: "oc-head" },
        h("span", { class: `qtag site-${it.site}` }, it.site === "ao3" ? "AO3" : "FFN"),
        p ? rating(p.rating) : null,
        // the title opens Fanshelf's reader (without saving; a saved story opens as itself)
        h("a", { class: "online-title", href: readUrl(it), target: "_blank", rel: "noopener", title: t("pv.readTitle") },
          it.title || `#${it.sid}`),
        action || h("span")),
      h("div", { class: "muted small oc-meta" }, meta),
      extra || null);
    if (!p) return card;

    const warnings = (p.warnings || []).filter(w => !/^No Archive Warnings Apply$/i.test(w));
    if (warnings.length) card.append(h("div", { class: "oc-warn small" }, "⚠ " + warnings.join(" · ")));
    if (p.relationships && p.relationships.length) card.append(h("div", { class: "oc-row" }, h("span", { class: "oc-label" }, t("au.tag.pairings")), chips(p.relationships, "pair", 6, interactive)));
    if (p.characters && p.characters.length) card.append(h("div", { class: "oc-row" }, h("span", { class: "oc-label" }, t("prev.characters")),
      interactive ? chips(p.characters, "char", 8, true)
        : h("span", { class: "small" }, p.characters.slice(0, 8).join(", ") + (p.characters.length > 8 ? " …" : ""))));
    if (p.genres && p.genres.length) card.append(h("div", { class: "oc-row" }, h("span", { class: "oc-label" }, t("au.tag.genres")), chips(p.genres, "genre", 12, interactive)));
    const summary = h("div", { class: "oc-summary", title: t("card.expand") },
      ...(p.summary && p.summary.length ? p.summary.map(x => h("p", {}, x)) : [h("p", {}, h("i", {}, t("card.noSummary")))]));
    summary.addEventListener("click", () => summary.classList.toggle("open"));
    card.append(summary);
    return card;
  }

  /** "Download" button: puts the work into the extension's queue, then shows "queued". */
  function downloadButton(it) {
    const btn = h("button", { class: "btn small primary", onclick: async () => {
      btn.disabled = true;
      try { await Ext.call({ type: "enqueue", source: "bulk", items: [Ext.item(it)] }); btn.textContent = t("dc.queued"); }
      catch (e) { btn.disabled = false; FS.toast(t("err.generic", { e: e.message })); }
    } }, t("au.get"));
    return btn;
  }

  return { render, rating, chips, workUrl, readUrl, downloadButton };
})();
