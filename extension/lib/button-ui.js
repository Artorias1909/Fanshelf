"use strict";
// The floating Fanshelf button (Shadow DOM, so page CSS doesn't interfere).
(function (global) {
  const ICONS = {
    book: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="M12 7v6M9 10l3 3 3-3"/></svg>',
    refresh: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    check: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path class="draw" d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    clock: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    users: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    layers: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 2 7l10 5 10-5-10-5z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/></svg>',
    alert: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9.5"/><path d="M12 7v6M12 16.5v.01"/></svg>',
  };

  // create the icons once from static SVG markup and clone them when needed
  const iconCache = {};
  function iconNode(name) {
    if (!iconCache[name]) {
      if (name === "spinner") {
        const sp = document.createElement("span"); sp.className = "spinner"; iconCache[name] = sp;
      } else {
        const doc = new DOMParser().parseFromString(ICONS[name], "image/svg+xml");
        iconCache[name] = document.importNode(doc.documentElement, true);
      }
    }
    return iconCache[name].cloneNode(true);
  }

  const CSS = `
    :host { all: initial; }
    [hidden] { display: none !important; }
    * { box-sizing: border-box; }
    .box { position: relative; font: 14px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif; color: #26221d; background: #fffdf9;
      border: 1px solid #e4ddd1; border-radius: 16px; padding: 6px; display: flex; flex-direction: column; gap: 0;
      box-shadow: 0 2px 4px rgba(0,0,0,.06), 0 10px 30px rgba(40,25,15,.18); min-width: 300px; max-width: 380px;
      animation: enter .45s cubic-bezier(.2,.9,.3,1.15); transition: box-shadow .2s; }
    .box:hover { box-shadow: 0 2px 4px rgba(0,0,0,.08), 0 14px 36px rgba(40,25,15,.24); }
    @keyframes enter { from { opacity: 0; transform: translateY(16px) scale(.96); } }
    .row { display: flex; align-items: center; gap: 6px; }

    .main { position: relative; overflow: hidden; flex: 1 0 auto; min-width: 210px; display: flex; align-items: center; gap: 9px;
      min-height: 40px; padding: 0 14px; border: 0; border-radius: 11px; cursor: pointer; text-align: left;
      font: 600 14px/1.2 inherit; font-family: inherit; color: #fff; background: #7a2e2e;
      transition: background-color .3s, transform .12s; }
    .main:hover { background: #8c3535; }
    .main:active { transform: scale(.975); }
    .main:disabled { cursor: progress; }
    .main.busy { background: #5e2424; }
    .main.done { background: #3f7d4e; cursor: default; }
    .main.error { background: #9b2c22; }
    .main.saved { background: #fff; color: #3f7d4e; box-shadow: inset 0 0 0 1px #cfe3d4; }
    .main.saved:hover { background: #f3faf5; }
    .main.update { background: #2a4b8d; }
    .main.update:hover { background: #33599f; }
    .main.queued { background: #efe7dc; color: #6f5a43; cursor: default; box-shadow: inset 0 0 0 1px #e0d3c1; }
    .main.queued .icon { animation: tick 2s ease-in-out infinite; }
    @keyframes tick { 50% { transform: rotate(20deg); } }
    .main.bulk { background: #4a3a6b; }
    .main.bulk:hover { background: #57457c; }

    .fill { position: absolute; inset: 0 auto 0 0; width: 0; z-index: 0;
      background: linear-gradient(90deg, #a2432f, #cf6b3d); transition: width .6s cubic-bezier(.3,.7,.2,1); }
    .fill::after { content: ""; position: absolute; inset: 0;
      background: linear-gradient(90deg, transparent, rgba(255,255,255,.28), transparent);
      transform: translateX(-100%); animation: shine 1.6s ease-in-out infinite; }
    .main:not(.busy) .fill { opacity: 0; transition: opacity .15s, width .6s; }
    /* indeterminate: moving stripes. The stripes sit on a wider layer that is shifted with transform
       (one stripe period = 28.28px) – the compositor moves it without repainting every frame. */
    .main.indet .fill { width: 100% !important; background: #8f3a2e; overflow: hidden; }
    .main.indet .fill::before { content: ""; position: absolute; top: 0; bottom: 0; left: -28.28px; right: 0;
      background: repeating-linear-gradient(-45deg, #8f3a2e 0 10px, #a8472f 10px 20px);
      animation: stripes .7s linear infinite; }
    .main.indet .fill::after { display: none; }
    @keyframes stripes { to { transform: translateX(28.28px); } }
    @keyframes shine { to { transform: translateX(100%); } }
    .main > :not(.fill) { position: relative; z-index: 1; }

    .icon { width: 18px; height: 18px; flex: none; display: grid; place-items: center; }
    .icon svg { display: block; }
    .main.done .icon, .main.saved .icon { animation: pop .5s cubic-bezier(.2,.9,.3,1.6); }
    .draw { stroke-dasharray: 24; stroke-dashoffset: 24; animation: draw .45s .1s ease-out forwards; }
    @keyframes pop { 0% { transform: scale(0) rotate(-20deg); } 100% { transform: scale(1); } }
    @keyframes draw { to { stroke-dashoffset: 0; } }
    .spinner { width: 16px; height: 16px; border-radius: 50%; border: 2.2px solid rgba(255,255,255,.3);
      border-top-color: #fff; animation: spin .75s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }

    .label { flex: 1; white-space: nowrap; }
    .pct { font: 600 12px/1 ui-monospace, "SF Mono", Menlo, monospace; opacity: .9; font-variant-numeric: tabular-nums; }

    .side { border: 1px solid #e4ddd1; background: #fff; color: #7a2e2e; border-radius: 11px; min-height: 40px;
      padding: 0 12px; font: 600 13px/1 inherit; font-family: inherit; cursor: pointer; text-decoration: none;
      display: inline-flex; align-items: center; transition: background .2s, border-color .2s; }
    .side:hover { background: #faf3ec; border-color: #d8c9b6; }
    .x { border: 0; background: none; color: #a59a8c; cursor: pointer; width: 26px; height: 26px; border-radius: 8px;
      font-size: 14px; line-height: 1; }
    .x:hover { background: #f1ebe1; color: #26221d; }

    .pick { display: flex; align-items: center; gap: 6px; padding: 7px 8px 2px; font-size: 13px; color: #5b5147; }
    .pick select { flex: 1; min-width: 0; font: inherit; color: #26221d; background: #fff; border: 1px solid #d9cfc0;
      border-radius: 8px; padding: 4px 6px; }
    .info { overflow: hidden; max-height: 0; opacity: 0; transition: max-height .35s ease, opacity .3s, padding .35s;
      padding: 0 8px; font-size: 12.5px; color: #6f665c; display: flex; justify-content: space-between; gap: 8px; }
    .info.show { max-height: 90px; opacity: 1; padding: 7px 8px 3px; }
    .info.err { color: #9b2c22; }
    .info .right { font-variant-numeric: tabular-nums; white-space: nowrap; }

    .queue { margin-top: 6px; border-top: 1px solid #efe7dc; }
    .qhead { all: unset; box-sizing: border-box; width: 100%; display: flex; align-items: center; gap: 8px; cursor: pointer;
      padding: 8px 8px 4px; font: 600 12.5px/1.2 system-ui, sans-serif; color: #6f665c; }
    .qhead:hover { color: #26221d; }
    .qhead .chev { margin-left: auto; transition: transform .25s; }
    .queue.open .qhead .chev { transform: rotate(180deg); }
    .qdot { width: 8px; height: 8px; border-radius: 50%; background: #cf6b3d; animation: pulse 1.4s ease-in-out infinite; }
    .qdot.idle { background: #3f7d4e; animation: none; }
    @keyframes pulse { 50% { opacity: .35; transform: scale(.8); } }
    .qmini { height: 3px; border-radius: 3px; background: #efe7dc; overflow: hidden; margin: 2px 8px 4px; }
    .qmini > i { display: block; height: 100%; width: 0; background: linear-gradient(90deg, #a2432f, #cf6b3d); transition: width .5s; }
    .queue.open .qmini { display: none; }
    .qbody { max-height: 0; overflow: hidden; transition: max-height .35s ease; }
    .queue.open .qbody { max-height: 320px; overflow-y: auto; }
    .qlist { list-style: none; margin: 0; padding: 2px 4px 4px; display: grid; gap: 2px; }
    .qitem { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 6px 6px;
      border-radius: 8px; font-size: 12.5px; animation: slidein .3s ease; }
    @keyframes slidein { from { opacity: 0; transform: translateY(-4px); } }
    .qitem.running { background: #faf1e8; }
    .qitem .qi { display: grid; place-items: center; color: #a59a8c; }
    .qitem.running .qi { color: #cf6b3d; } .qitem.done .qi { color: #3f7d4e; } .qitem.error .qi { color: #9b2c22; }
    .qitem.skipped .qi { color: #a59a8c; }
    .qitem .qi .spinner { width: 12px; height: 12px; border-width: 2px; border-color: rgba(207,107,61,.25); border-top-color: #cf6b3d; }
    .qmid { min-width: 0; }
    .qtitle { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #26221d; }
    .qitem.done .qtitle, .qitem.skipped .qtitle { color: #6f665c; }
    .qsub { display: block; font-size: 11px; color: #8a8076; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .qitem.error .qsub { color: #9b2c22; }
    .qbar { height: 3px; background: #efe1d2; border-radius: 3px; margin-top: 4px; overflow: hidden; }
    .qbar > i { display: block; height: 100%; width: 0; background: #cf6b3d; transition: width .5s; }
    .qbar.indet > i { width: 40% !important; animation: indet 1.1s ease-in-out infinite; }
    @keyframes indet { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
    .qtag { font: 600 9.5px/1 system-ui; padding: 2px 4px; border-radius: 4px; color: #fff; margin-right: 5px; vertical-align: 1px; }
    .qtag.ao3 { background: #990000; } .qtag.ffnet { background: #2a4b8d; }
    .qbtn { all: unset; cursor: pointer; color: #a59a8c; padding: 2px 5px; border-radius: 6px; font-size: 12px; }
    .qbtn:hover { background: #f1ebe1; color: #26221d; }
    .qfoot { display: flex; justify-content: flex-end; gap: 4px; padding: 2px 6px 4px; }
    .qfoot .qbtn { font-size: 11.5px; }
    .main.hidden-main { display: none; }

    .box.shake { animation: shake .45s; }
    @keyframes shake { 20%, 60% { transform: translateX(-6px); } 40%, 80% { transform: translateX(6px); } }

    .confetti { position: absolute; width: 6px; height: 6px; border-radius: 2px; pointer-events: none; z-index: 2;
      animation: burst .9s cubic-bezier(.2,.7,.4,1) forwards; }
    @keyframes burst { to { transform: translate(var(--dx), var(--dy)) rotate(var(--r)); opacity: 0; } }

    @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation: none !important; transition: none !important; } }
  `;

  function fmtTime(sec) {
    sec = Math.max(1, Math.round(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m ? `${m}:${String(s).padStart(2, "0")} min` : `${s} s`;
  }

  function create({ onClick, onHide }) {
    const host = document.createElement("div");
    host.id = "fanshelf-ext-host";
    host.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:2147483646;";
    const root = host.attachShadow({ mode: global.__fanshelfOpenShadow ? "open" : "closed" }); // open only in tests
    const style = document.createElement("style"); style.textContent = CSS;
    const box = document.createElement("div"); box.className = "box";
    const mk = (tag, cls, attrs = {}) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
      return e;
    };
    const row = mk("div", "row");
    const mainBtn = mk("button", "main", { type: "button" });
    mainBtn.append(mk("span", "fill"), mk("span", "icon"), mk("span", "label"), mk("span", "pct"));
    const openLink = mk("a", "side open", { target: "_blank", rel: "noopener" }); openLink.hidden = true;
    const actionBtn = mk("button", "side action", { type: "button" }); actionBtn.hidden = true;
    const xBtn = mk("button", "x", { type: "button" }); xBtn.textContent = "✕";
    row.append(mainBtn, actionBtn, openLink, xBtn);
    const pickEl = mk("label", "pick"); pickEl.hidden = true;
    pickEl.append(mk("span", "pick-label"), mk("select", "pick-select"));
    const infoEl = mk("div", "info");
    infoEl.append(mk("span", "left"), mk("span", "right"));
    const queueEl = mk("div", "queue"); queueEl.hidden = true;
    const qhead = mk("button", "qhead", { type: "button" });
    qhead.append(mk("span", "qdot"), mk("span", "qlabel"), mk("span", "chev"));
    qhead.querySelector(".chev").textContent = "▾";
    const qmini = mk("div", "qmini"); qmini.append(mk("i"));
    const qbody = mk("div", "qbody"); qbody.append(mk("ol", "qlist"), mk("div", "qfoot"));
    queueEl.append(qhead, qmini, qbody);
    box.append(row, pickEl, infoEl, queueEl);
    root.append(style, box);
    const $ = s => box.querySelector(s);
    const el = { main: $(".main"), fill: $(".fill"), icon: $(".icon"), label: $(".label"), pct: $(".pct"),
                 open: $(".open"), action: $(".action"), x: $(".x"), queue: $(".queue"), qhead: $(".qhead"),
                 qlabel: $(".qlabel"), qdot: $(".qdot"), qmini: $(".qmini > i"), qlist: $(".qlist"), qfoot: $(".qfoot"), info: $(".info"), left: $(".info .left"), right: $(".info .right"),
                 pick: $(".pick"), pickLabel: $(".pick-label"), pickSelect: $(".pick-select") };
    let onPick = null;
    el.pickSelect.addEventListener("change", () => onPick && onPick(el.pickSelect.value));
    el.main.addEventListener("click", () => { if (!el.main.disabled) onClick(); });
    el.x.addEventListener("click", () => { host.remove(); onHide && onHide(); });
    document.body.appendChild(host);

    let started = 0, lastDone = 0, queueOpen = false, onQueueToggle = null;
    el.qhead.addEventListener("click", () => {
      queueOpen = !queueOpen; el.queue.classList.toggle("open", queueOpen);
      if (onQueueToggle) onQueueToggle(queueOpen);
    });

    function look(cls, icon, label, title = "") {
      el.main.className = "main " + cls;
      el.icon.replaceChildren(iconNode(icon));
      el.label.textContent = label;
      el.main.title = title;
    }
    function info(left, right = "", isErr = false) {
      el.left.textContent = left || ""; el.right.textContent = right || "";
      el.info.classList.toggle("show", !!(left || right));
      el.info.classList.toggle("err", isErr);
    }
    function confetti() {
      const colors = ["#cf6b3d", "#3f7d4e", "#e2c48f", "#2a4b8d", "#7a2e2e"];
      const r = el.main.getBoundingClientRect(), b = box.getBoundingClientRect();
      for (let i = 0; i < 16; i++) {
        const c = document.createElement("span");
        c.className = "confetti";
        c.style.left = (r.left - b.left + 20) + "px"; c.style.top = (r.top - b.top + r.height / 2) + "px";
        c.style.background = colors[i % colors.length];
        const a = (Math.PI * 2 * i) / 16;
        c.style.setProperty("--dx", `${Math.cos(a) * (30 + Math.random() * 40)}px`);
        c.style.setProperty("--dy", `${Math.sin(a) * (20 + Math.random() * 30) - 20}px`);
        c.style.setProperty("--r", `${Math.random() * 360}deg`);
        box.appendChild(c);
        setTimeout(() => c.remove(), 1000);
      }
    }

    return {
      host,
      setTexts({ open, hide }) { el.open.textContent = open; el.x.title = hide; },
      setOpen(url) { el.open.hidden = !url; if (url) el.open.href = url; },
      setAction(label, fn) {
        el.action.hidden = !label; el.action.textContent = label || ""; el.action.onclick = fn || null;
      },
      /** Choice under the button (e.g. the fandom on author pages). options [{value, label}], null hides it. */
      choice(label, options, value, onChange) {
        el.pick.hidden = !options;
        onPick = options ? onChange : null;
        if (!options) return;
        el.pickLabel.textContent = label;
        el.pickSelect.replaceChildren(...options.map(o => { const op = mk("option", "", { value: o.value }); op.textContent = o.label; return op; }));
        el.pickSelect.value = value;
      },
      /** Base state without text (e.g. before the bulk view on author/series pages is shown). */
      reset() { this.idle("save", "", "", ""); },
      /** Idle state. variant: save | update | saved (decides color + icon) */
      idle(variant, label, title, msg) {
        el.main.disabled = false; el.pct.textContent = ""; el.fill.style.width = "0";
        look(variant, { save: "book", update: "refresh", saved: "check" }[variant] || "book", label, title);
        info(msg || "");
      },
      start() { started = performance.now(); lastDone = 0; el.main.disabled = true; },
      showMain(show) { el.main.classList.toggle("hidden-main", !show); },
      queued(label, msg) {
        el.main.disabled = true; el.pct.textContent = ""; el.fill.style.width = "0";
        look("queued", "clock", label); info(msg || "");
      },
      bulk(label, msg, icon = "users") {
        el.main.disabled = false; el.pct.textContent = ""; el.fill.style.width = "0";
        look("bulk", icon, label); info(msg || "");
      },
      /** Progress of a background job (startedAt in ms since epoch for the time left) */
      jobProgress(done, total, label, etaFmt, startedAt) {
        el.main.disabled = true;
        look("busy", "spinner", label);
        const pct = total ? Math.round((done / total) * 100) : 0;
        el.fill.style.width = pct + "%";
        el.pct.textContent = pct + " %";
        let eta = "";
        if (done >= 2 && done < total && startedAt) {
          const per = (Date.now() - startedAt) / 1000 / done;
          eta = etaFmt(fmtTime(per * (total - done)));
        }
        info("", eta);
      },
      /** Render the queue. jobs: snapshot jobs; h: {remove, retry, clear, cancel, open, toggle}; tt: translator */
      setQueue(snap, tt, handlers, open) {
        if (open !== undefined && open !== queueOpen) { queueOpen = open; el.queue.classList.toggle("open", open); }
        onQueueToggle = handlers.toggle;
        const jobs = snap.jobs || [];
        el.queue.hidden = jobs.length === 0;
        if (!jobs.length) return;
        // two lanes run in parallel – the mini bar prefers the download of this site
        const here = /fanfiction\.net$/.test(location.hostname) ? "ffnet" : "ao3";
        const runningAll = jobs.filter(j => j.status === "running");
        const running = runningAll.find(j => j.site === here) || runningAll[0];
        const fin = jobs.filter(j => ["done", "error", "skipped", "cancelled"].includes(j.status));
        el.qdot.classList.toggle("idle", !running && !snap.queued);
        el.qlabel.textContent = running || snap.queued
          ? tt("q.headActive", { running: runningAll.length, queued: snap.queued })
          : tt("q.headIdle", { n: fin.length });
        const p = running && running.progress;
        el.qmini.style.width = p && p.step === "chapter" && p.total ? Math.round(((p.n - 1) / p.total) * 100) + "%" : running ? "15%" : "0";

        const order = { running: 0, queued: 1, error: 2, cancelled: 3, done: 4, skipped: 5 };
        const sorted = [...jobs].sort((a, b) => order[a.status] - order[b.status] ||
          (a.status === "queued" ? a.position - b.position || (a.site < b.site ? -1 : 1) : (b.finishedAt || 0) - (a.finishedAt || 0)));
        el.qlist.replaceChildren(...sorted.map(j => {
          const li = mk("li", "qitem " + j.status);
          const ic = mk("span", "qi");
          ic.append(j.status === "running" ? Object.assign(mk("span", "spinner")) :
            document.createTextNode({ queued: "•", done: "✓", error: "!", skipped: "–", cancelled: "■" }[j.status]));
          const mid = mk("div", "qmid");
          const ttl = mk("div", "qtitle");
          const tag = mk("span", "qtag " + j.site); tag.textContent = j.site === "ao3" ? "AO3" : "FFN";
          ttl.append(tag, document.createTextNode(j.title || `#${j.sid}`));
          ttl.title = j.title || "";
          const sub = mk("span", "qsub");
          sub.textContent = tt("q.sub." + j.status, {
            pos: j.position, n: j.progress && j.progress.n, total: j.progress && j.progress.total,
            step: j.progress ? tt("q.step." + j.progress.step + (j.progress.phase === "user" ? "_user" : ""), j.progress) : "", err: tt("err." + j.error) !== "err." + j.error ? tt("err." + j.error) : (j.errorMsg || ""),
            new: j.result && j.result.new_chapters, chapters: j.result && j.result.chapter_count,
            reason: j.result ? tt("q.reason." + j.result.reason) : "" });
          mid.append(ttl, sub);
          if (j.status === "running") {
            const jp = j.progress;
            const bar = mk("div", "qbar" + (jp && jp.step === "chapter" ? "" : " indet")); bar.append(mk("i"));
            if (jp && jp.step === "chapter" && jp.total) bar.firstChild.style.width = Math.round(((jp.n - 1) / jp.total) * 100) + "%";
            mid.append(bar);
          }
          const act = mk("span", "");
          const btn = (label, title, fn) => { const b = mk("button", "qbtn", { type: "button", title }); b.textContent = label; b.onclick = fn; return b; };
          if (j.status === "queued") act.append(btn("✕", tt("q.remove"), () => handlers.remove(j.id)));
          if (j.status === "running") act.append(btn("■", tt("q.stop"), () => handlers.remove(j.id)));
          if (j.status === "error" || j.status === "cancelled") act.append(btn("↻", tt("q.retry"), () => handlers.retry(j.id)));
          if (["queued", "running", "error", "cancelled"].includes(j.status)) act.append(btn("⊘", tt("q.block"), () => handlers.block(j.id)));
          if ((j.status === "done" || j.status === "skipped") && j.result && j.result.id) act.append(btn("↗", tt("q.open"), () => handlers.open(j.result.id)));
          li.append(ic, mid, act);
          return li;
        }));
        const foot = [];
        const fbtn = (label, fn) => { const b = mk("button", "qbtn", { type: "button" }); b.textContent = label; b.onclick = fn; return b; };
        if (snap.queued > 1) foot.push(fbtn(tt("q.cancelAll"), handlers.cancel));
        if (fin.length) foot.push(fbtn(tt("q.clear"), handlers.clear));
        if (snap.queued + snap.running > 0) foot.push(fbtn(tt("q.clearAll"), handlers.clearAll));
        el.qfoot.replaceChildren(...foot);
      },
      indeterminate(label, msg) {
        look("busy indet", "spinner", label); el.pct.textContent = ""; info(msg || "");
      },
      progress(done, total, label, etaFmt) {
        look("busy", "spinner", label);
        const pct = total ? Math.round((done / total) * 100) : 0;
        el.fill.style.width = pct + "%";
        el.pct.textContent = pct + " %";
        let eta = "";
        if (done > lastDone) lastDone = done;
        if (done >= 2 && done < total) {
          const per = (performance.now() - started) / 1000 / done;
          eta = etaFmt(fmtTime(per * (total - done)));
        }
        info("", eta);
      },
      done(label, msg) {
        el.fill.style.width = "100%"; el.pct.textContent = "";
        look("done", "check", label); info(msg);
        confetti();
      },
      error(label, msg) {
        el.main.disabled = false; el.pct.textContent = "";
        look("error", "alert", label); info(msg, "", true);
        box.classList.remove("shake"); void box.offsetWidth; box.classList.add("shake");
      },
    };
  }

  global.FanshelfButton = { create, fmtTime };
})(typeof window !== "undefined" ? window : globalThis);
