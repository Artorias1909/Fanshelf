"use strict";
// Reception: how a story is received by its readers (see core/db_reception.py, core/reception_llm.py).
// Reception.badge(story)  small badge for the library card (approval compared with the library)
// Reception.box(story)    folding box in the reader: numbers, history, comments and the LLM evaluation
const Reception = (() => {
  const { api, h, fmtNum, SITE, toast, store, save, fmtDay } = FS;
  const LABEL = { ao3: ["kudos", "hits", "comments", "bookmarks"], ffnet: ["reviews", "favs", "follows"] };
  const pctFmt = new Intl.NumberFormat(LANG === "en" ? "en-US" : "de-DE", { maximumFractionDigits: 1 });

  /** Percentile → "Top 12 %" (upper half) or "untere 20 %" (lower half). */
  const rank = pct => (pct >= 50 ? t("rc.top", { n: Math.max(1, 100 - pct) }) : t("rc.bottom", { n: Math.max(1, pct) }));
  const dayOf = ts => fmtDay(new Date(ts * 1000).toISOString().slice(0, 10));

  /** One figure as text: "4,8 Kudos pro 100 Hits" … */
  function figure(site, key, v) {
    if (v === null || v === undefined) return null;
    if (key === "approval") return t(`rc.fig.approval.${site}`, { v: pctFmt.format(v) });
    if (key === "engagement") return t(`rc.fig.engagement.${site}`, { v: pctFmt.format(v) });
    if (key === "keep") return t("rc.fig.keep", { v: pctFmt.format(v * 100) });
    return t(`rc.fig.popularity.${site}`, { v: fmtNum(v) });
  }

  /** Comparison text: "besser als 88 % deiner AO3-Geschichten mit 6–15 Kapiteln". */
  function compared(r, key) {
    const p = r.pct && r.pct[key];
    if (p === null || p === undefined) return t("rc.fewPeers");
    const group = key === "approval" && r.compared === "group"
      ? (r.site === "ao3" ? t("rc.groupChapters", { g: r.group }) : t("rc.groupStatus." + r.group)) : "";
    return t("rc.better", { p, site: SITE[r.site], group });
  }

  function numbersLine(r) {
    return LABEL[r.site].filter(k => r.stats[k] !== null && r.stats[k] !== undefined)
      .map(k => `${fmtNum(r.stats[k])} ${t("rc.n." + k)}`).join(" · ");
  }

  /** Badge on a library card – or null (no numbers yet). */
  function badge(s) {
    const r = s.reception;
    if (!r) return null;
    const p = r.pct && r.pct.approval;
    const title = [t("rc.badgeTitle"), figure(r.site, "approval", r.figures.approval) + " – " + compared(r, "approval"),
      numbersLine(r)].filter(Boolean).join("\n");
    const cls = p === null || p === undefined ? "" : p >= 80 ? " rc-high" : p < 30 ? " rc-low" : "";
    const label = p === null || p === undefined
      ? (r.figures.approval !== null ? figure(r.site, "approval", r.figures.approval) : numbersLine(r).split(" · ")[0])
      : rank(p);
    return h("span", { class: "badge rc" + cls, title }, "👍 " + label);
  }

  // ---------------------------------------------------------------- reader box
  const MIN_EXT = "4.8.0";
  const SHARE = { many: "●●●", some: "●●○", few: "●○○" };
  const busy = new Set();          // stories whose comments are loading through the extension right now

  function box(story) {
    const body = h("div", { class: "rc-body" }, h("p", { class: "muted" }, t("rc.loading")));
    const el = h("details", { class: "r-details rc-box", open: store("fs-reader-reception", false) },
      h("summary", {}, h("span", { class: "muted" }, "👍 " + t("rc.title")), h("span", { class: "r-more" }, t("r.details"))), body);
    let timer = null, loaded = false;
    const refresh = async () => {
      clearTimeout(timer);
      try {
        const data = await api("GET", `/api/stories/${story.id}/reception`);
        body.replaceChildren(...render(story, data, refresh).filter(x => x !== null && x !== undefined && x !== false));
        const st = data.analysis && data.analysis.status;
        if (el.open && (busy.has(story.id) || ["requested", "queued", "running"].includes(st))) timer = setTimeout(refresh, 8000);
      } catch (e) { body.replaceChildren(h("p", { class: "err" }, t("err.generic", { e: e.message }))); }
    };
    el.addEventListener("toggle", () => {
      save("fs-reader-reception", el.open);
      if (el.open && !loaded) { loaded = true; refresh(); }
      else if (el.open) refresh();
      else clearTimeout(timer);
    });
    if (el.open) { loaded = true; refresh(); }
    return el;
  }

  function render(story, d, refresh) {
    const out = [];
    const r = d.metrics;
    if (!r) out.push(h("p", { class: "muted" }, t("rc.noNumbers")));
    else {
      out.push(h("p", { class: "rc-numbers" }, numbersLine(r),
        h("span", { class: "muted small" }, " · " + t("rc.asOf", { date: dayOf(r.stats.at) }))));
      const rows = ["approval", "engagement", "keep", "popularity"].filter(k => r.figures[k] !== null && r.figures[k] !== undefined)
        .map(k => h("div", { class: "rc-row" }, h("span", { class: "rc-k" }, t("rc.k." + k)),
          h("span", {}, figure(r.site, k, r.figures[k])),
          h("span", { class: "rc-bar", title: compared(r, k) },
            r.pct[k] === null || r.pct[k] === undefined ? h("i", { class: "muted small" }, t("rc.fewPeers"))
              : [h("span", { class: "rc-fill", style: `width:${r.pct[k]}%` }), h("span", { class: "rc-pct" }, rank(r.pct[k]))])));
      out.push(h("div", { class: "rc-grid" }, ...rows));
      const hist = d.history || [];
      if (hist.length > 1) {
        const first = hist[0], last = hist[hist.length - 1];
        const key = r.site === "ao3" ? "kudos" : "favs";
        const diff = (last[key] || 0) - (first[key] || 0);
        if (diff > 0) out.push(h("p", { class: "muted small" }, t("rc.trend", { n: fmtNum(diff), what: t("rc.n." + key), date: dayOf(first.at) })));
      }
      out.push(h("p", { class: "muted small" }, r.site === "ao3" ? t("rc.noteAo3") : t("rc.noteFfn")));
    }
    out.push(h("h4", {}, t("rc.comments")));
    out.push(...analysis(story, d, refresh).filter(Boolean));
    return out;
  }

  /** Ask for an evaluation; with the extension on this device the comments are loaded right away. */
  async function start(story, refresh, action = "request") {
    try {
      await api("POST", `/api/stories/${story.id}/reception`, { action });
      // the extension loads the comments right away – from version 4.8 on (older ones ignore the message)
      const version = action === "request" && await Ext.whenReady(1500) ? await Ext.version() : null;
      if (version && !Ext.atLeast(version, MIN_EXT)) toast(t("rc.extOld", { v: version, min: MIN_EXT }));
      if (version && Ext.atLeast(version, MIN_EXT)) {
        busy.add(story.id);
        refresh();
        Ext.call({ type: "comments", id: story.id, site: story.site, sid: story.sid }, 60 * 60 * 1000)
          .catch(e => toast(t("rc.loadFailed", { e: t("rc.err." + e.message) === "rc.err." + e.message ? e.message : t("rc.err." + e.message) })))
          .finally(() => { busy.delete(story.id); refresh(); });
      } else refresh();
    } catch (e) { toast(t("err.generic", { e: e.message })); }
  }

  function analysis(story, d, refresh) {
    const a = d.analysis, c = d.comments || {};
    const btn = (label, action, cls = "btn small") => h("button", { class: cls + " needs-write", onclick: () => start(story, refresh, action) }, label);
    const stored = c.count ? h("p", { class: "muted small" }, t("rc.stored", { n: fmtNum(c.count), r: fmtNum(c.readers), date: c.fetched_at ? dayOf(c.fetched_at) : "?" })) : null;
    if (busy.has(story.id)) return [h("p", { class: "rc-wait" }, t("rc.loadingComments", { site: SITE[story.site] }))];
    if (!a) {
      return [h("p", { class: "muted" }, t("rc.none")), stored,
        h("p", {}, btn(t("rc.start"), "request", "btn small primary"), c.count ? " " : null, c.count ? btn(t("rc.reanalyze"), "reanalyze") : null),
        !d.llm ? h("p", { class: "muted small" }, t("rc.noLlm")) : null];
    }
    const st = a.status;
    if (st === "requested") return [h("p", { class: "rc-wait" }, t("rc.requested")), stored];
    if (st === "queued") return [h("p", { class: "rc-wait" }, d.llm ? t("rc.queued") : t("rc.queuedNoLlm")), stored];
    if (st === "running") return [h("p", { class: "rc-wait" }, t("rc.running", { p: a.progress || "…" })), stored];
    if (st === "error") {
      const e = a.error || "";
      return [h("p", { class: "err" }, t("rc.error", { e: t("rc.err." + e) === "rc.err." + e ? e : t("rc.err." + e) })), stored,
        h("p", {}, btn(t("rc.retry"), "request"), c.count ? " " : null, c.count ? btn(t("rc.reanalyze"), "reanalyze") : null)];
    }
    const r = a.result || {};
    const list = (items, cls) => items && items.length
      ? h("ul", { class: "rc-list " + cls }, ...items.map(x => h("li", {}, h("span", { class: "rc-share", title: t("rc.share." + x.share) }, SHARE[x.share] || ""), " " + x.point)))
      : h("p", { class: "muted small" }, t("rc.nothing"));
    const mood = r.mood === null || r.mood === undefined ? null : r.mood >= 1.2 ? "great" : r.mood >= 0.4 ? "good" : r.mood > -0.4 ? "mixed" : "bad";
    return [
      r.summary ? h("p", { class: "rc-summary" }, r.summary) : null,
      mood ? h("p", { class: "muted small" }, t("rc.mood." + mood)) : null,
      h("div", { class: "rc-cols" },
        h("div", {}, h("h5", {}, t("rc.pros")), list(r.pros, "pro")),
        h("div", {}, h("h5", {}, t("rc.cons")), list(r.cons, "con"))),
      r.themes && r.themes.length ? h("p", { class: "rc-themes" }, h("b", {}, t("rc.themes") + " "), r.themes.join(" · ")) : null,
      r.audience ? h("p", {}, h("b", {}, t("rc.audience") + " "), r.audience) : null,
      h("p", { class: "muted small" }, t("rc.basis", { used: fmtNum(r.used), total: fmtNum(r.total), short: fmtNum(r.short || 0),
        author: fmtNum(r.by_author || 0), model: a.model || "?", date: a.finished_at ? dayOf(a.finished_at) : "?",
        min: Math.max(1, Math.round((r.seconds || 0) / 60)) })),
      h("p", { class: "muted small" }, t("rc.spoilerNote")),
      h("p", {}, btn(t("rc.update"), "request"), " ", btn(t("rc.reanalyze"), "reanalyze"))];
  }

  return { badge, box };
})();
