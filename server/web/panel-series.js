"use strict";
/**
 * Series panel in the library: appears when a specific series is filtered.
 * Shows all parts in AO3 order – saved ones with "Read", missing ones with a link to AO3.
 *
 * @param {object} ctx  context from library.js: { stories, seriesList, setSeriesFilter }
 */
const SeriesPanel = (ctx) => {
  const { h } = FS;
  const panel = document.getElementById("series-panel");
  const ao3Work = sid => `https://archiveofourown.org/works/${sid}`;

  /** @param {string} id  chosen series ("" = none, "__any" = all series) */
  function render(id) {
    const ser = id && id !== "__any" ? ctx.seriesList.find(x => x.id === id) : null;
    panel.hidden = !ser;
    if (!ser) return;
    const byId = new Map(ctx.stories.map(s => [s.id, s]));
    panel.replaceChildren(...[
      h("div", { class: "series-head" },
        h("div", {},
          h("div", { class: "muted small" }, t("ser.label")),
          h("h2", {}, ser.name),
          h("div", { class: "muted" },
            ser.total ? t("ser.saved", { saved: ser.saved, total: ser.total }) : "",
            ser.fetched_at ? ` · ${ser.complete ? t("ser.complete") : t("ser.ongoing")}` : "")),
        h("div", { class: "series-actions" },
          // placeholder series ("name:…", not loaded by the crawler yet) have no AO3 page
          /^\d+$/.test(ser.id) ? h("a", { class: "btn ghost", href: `https://archiveofourown.org/series/${ser.id}`,
            target: "_blank", rel: "noopener" }, t("ser.onAo3")) : null,
          h("button", { class: "btn ghost", onclick: () => ctx.setSeriesFilter("") }, t("ser.close")))),
      ser.fetched_at ? null : h("p", { class: "muted small" }, t("ser.noInfo")),
      h("ol", { class: "series-parts" }, ser.works.map(w => {
        const st = w.story_id && byId.get(w.story_id);
        return h("li", { class: st ? "have" : "missing" },
          h("span", { class: "part-no" }, w.part ? t("ser.part", { n: w.part }) : "–"),
          h("span", { class: "part-title" }, (st && st.title) || w.title || t("ser.notListed")),
          st ? h("a", { class: "btn primary small", href: `/read?id=${st.id}` },
                 st.read_state === "unread" ? t("ser.read") : t("card.continue", { n: st.progress_chapter + 1 }))
             : (w.sid ? h("a", { class: "btn small", href: ao3Work(w.sid), target: "_blank", rel: "noopener" }, t("ser.missing")) : null));
      })),
    ].filter(Boolean));
  }

  return { render };
};
