"use strict";
/**
 * Download queue in the dashboard: icon with counter at the top right, a click opens the list.
 * The state comes live from the extension (Ext.on("queue")); actions go back via Ext.call.
 *
 * @param {object} ctx  context from library.js: { qstate, toast }
 */
const QueuePopover = (ctx) => {
  const { h } = FS;
  const btn = document.getElementById("queue-btn");
  const badge = document.getElementById("queue-badge");
  const pop = document.getElementById("queue-pop");
  const ORDER = { running: 0, queued: 1, error: 2, cancelled: 3, done: 4, skipped: 5 };
  const ICON = { queued: "•", done: "✓", error: "!", skipped: "–", cancelled: "■" };
  let showBlocked = false;
  /** Extension 4.7.2+ can stop, exclude and empty (it sends the list of excluded stories along). */
  const canStop = () => Array.isArray(ctx.qstate.blocked);

  const call = msg => Ext.call(msg).catch(e => ctx.toast(t("err.generic", { e: e.message })));

  /** Subtitle of a job (step, position, result or error). */
  function subtitle(j) {
    const p = j.progress || {};
    if (j.status === "running") return t("dq.step." + (p.step || "start") + (p.phase === "user" ? "_user" : ""), p);
    if (j.status === "queued") return t("dq.sub.queued", { pos: j.position });
    if (j.status === "done") return t("dq.sub.done", { chapters: (j.result && j.result.chapter_count) || "?" });
    if (j.status === "skipped") return t("dq.sub.skipped");
    if (j.status === "cancelled") return t("dq.sub.cancelled");
    if (j.error === "stalled") return t("dq.stalled");
    return j.errorMsg || j.error || "";
  }

  function item(j) {
    const p = j.progress || {};
    const pct = p.step === "chapter" && p.total ? Math.round(((p.n - 1) / p.total) * 100) : null;
    return h("li", { class: "pop-item " + j.status },
      h("span", { class: "pi" }, j.status === "running" ? h("span", { class: "spin" }) : ICON[j.status]),
      h("div", { class: "pm" },
        h("div", { class: "pt" }, h("span", { class: `qtag site-${j.site}` }, j.site === "ao3" ? "AO3" : "FFN"), j.title || `#${j.sid}`),
        h("div", { class: "ps" }, subtitle(j)),
        j.status === "running" ? h("div", { class: "pbar" + (pct === null ? " indet" : "") }, h("i", { style: `width:${pct || 0}%` })) : null),
      h("span", { class: "pa" },
        j.status === "queued" ? h("button", { class: "qbtn", title: t("dq.remove"), onclick: () => call({ type: "queueRemove", id: j.id }) }, "✕") : null,
        j.status === "running" && canStop() ? h("button", { class: "qbtn", title: t("dq.stop"), onclick: () => call({ type: "queueStop", id: j.id }) }, "■") : null,
        j.status === "error" || j.status === "cancelled" ? h("button", { class: "qbtn", title: t("dq.retry"), onclick: () => call({ type: "queueRetry", id: j.id }) }, "↻") : null,
        ["queued", "running", "error", "cancelled"].includes(j.status) && canStop()
          ? h("button", { class: "qbtn", title: t("dq.block"), onclick: () => call({ type: "queueBlock", id: j.id }) }, "⊘") : null,
        j.status === "done" && j.result && j.result.id ? h("a", { class: "qbtn", title: t("dq.open"), href: `/read?id=${j.result.id}` }, "↗") : null));
  }

  /** Always update the counter; the list only when it is open. */
  function render() {
    const q = ctx.qstate;
    const active = q.running + q.queued;
    badge.hidden = !active;
    badge.textContent = active;
    btn.classList.toggle("busy", q.running > 0);
    if (pop.hidden) return;
    if (!Ext.available()) return pop.replaceChildren(h("p", { class: "muted small pad" }, t("dq.noExt")));
    const jobs = q.jobs || [];
    const blocked = q.blocked || [];
    const blockedBox = blocked.length ? h("div", { class: "pop-blocked" },
      h("button", { class: "btn small ghost", onclick: e => { e.stopPropagation(); showBlocked = !showBlocked; render(); } },
        (showBlocked ? "▾ " : "▸ ") + t("dq.blocked", { n: blocked.length })),
      showBlocked ? h("p", { class: "muted small" }, t("dq.blockedHint")) : null,
      showBlocked ? h("ul", { class: "pop-list" }, ...blocked.map(b => h("li", { class: "pop-item" },
        h("span", { class: "pi" }, "⊘"),
        h("div", { class: "pm" }, h("div", { class: "pt" }, h("span", { class: `qtag site-${b.site}` }, b.site === "ao3" ? "AO3" : "FFN"), b.title || `#${b.sid}`)),
        h("span", { class: "pa" }, h("button", { class: "qbtn", title: t("dq.unblock"),
          onclick: e => { e.stopPropagation(); call({ type: "queueUnblock", key: b.key }); } }, "↺"))))) : null) : null;
    const extra = blockedBox ? [blockedBox] : [];   // replaceChildren would print "null"
    if (!jobs.length) {
      return pop.replaceChildren(h("div", { class: "pop-head" }, h("b", {}, t("dq.title"))), h("p", { class: "muted small pad" }, t("dq.empty")), ...extra);
    }
    const finished = jobs.filter(j => ORDER[j.status] >= 2);
    const sorted = [...jobs].sort((a, b) => ORDER[a.status] - ORDER[b.status] ||
      (a.status === "queued" ? a.position - b.position || (a.site < b.site ? -1 : 1) : (b.finishedAt || 0) - (a.finishedAt || 0)));
    pop.replaceChildren(
      h("div", { class: "pop-head" }, h("b", {}, t("dq.title")),
        h("span", { class: "muted small" }, active ? t("dq.head", { running: q.running, queued: q.queued }) : t("dq.headIdle", { n: finished.length }))),
      h("ol", { class: "pop-list" }, ...sorted.map(item)),
      h("div", { class: "pop-foot" },
        q.queued > 1 ? h("button", { class: "btn small ghost", onclick: () => call({ type: "queueCancel" }) }, t("dq.cancelAll")) : null,
        finished.length ? h("button", { class: "btn small ghost", onclick: () => call({ type: "queueClear" }) }, t("dq.clear")) : null,
        active && canStop() ? h("button", { class: "btn small danger", onclick: e => { e.stopPropagation();
          if (confirm(t("dq.clearAllAsk"))) call({ type: "queueClearAll" }); } }, t("dq.clearAll")) : null,
        !canStop() && active ? h("span", { class: "muted small" }, t("dq.oldExt")) : null),
      ...extra);
  }

  btn.addEventListener("click", e => { e.stopPropagation(); pop.hidden = !pop.hidden; render(); });
  document.addEventListener("click", e => { if (!pop.hidden && !e.target.closest(".qwrap")) pop.hidden = true; });

  return { render };
};
