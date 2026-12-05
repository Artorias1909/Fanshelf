"use strict";
/**
 * Shared helpers for library, reader and the other pages (global `FS`).
 *   api(method, path, body, opts)  JSON call to our own server (with the token from <meta name="fs-token">)
 *   h(tag, attrs, ...kids)         small DOM builder (on… attributes become event listeners)
 *   store/save                     localStorage with JSON and error tolerance
 *   toast, fmtNum, ago             display helpers
 *   get/setTheme, get/setDesign,   look (theme × design × effects); fires window event "fs-look" on change;
 *   get/setEffects, lookPicker     lookPicker(button) turns a button into the design popover
 *   SITE, READ_STATES              fixed labels;  ratingLevel/RATING_LEVELS  unify age ratings
 * Requires i18n.js to be loaded first (t, LANG).
 */
const FS = (() => {
  const token = document.querySelector('meta[name="fs-token"]').content;
  /** Read-only mode (access from the home network): editing is hidden via CSS (.needs-write). */
  const readonly = !!document.querySelector('meta[name="fs-readonly"]');
  /** Home network with sync: pages are read-only, but the reader may save the reading progress. */
  const sync = !!document.querySelector('meta[name="fs-sync"]');
  if (readonly) document.documentElement.classList.add("readonly");

  /**
   * JSON call to our own server; the token comes from the page's <meta> tag. Throws Error(message).
   * Errors with a known `code` (see core/errors.py) get the translated text `err.<code>`.
   * opts.keepalive: let the request finish even while the page unloads (reading progress on leave).
   */
  async function api(method, path, body, opts = {}) {
    const init = { method, headers: {}, keepalive: !!opts.keepalive };
    if (token) init.headers["X-Fanshelf-Token"] = token;   // also for GET (e.g. /api/lan); none on the home network
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const r = await fetch(path, init);
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && data.code === "login") {          // network mode: session expired → log in again
      location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
    }
    if (!r.ok) {
      const key = data.code ? "err." + data.code : null;
      const translated = key && t(key) !== key ? t(key) : null;
      const err = new Error(translated || data.error || `HTTP ${r.status}`);
      err.status = r.status;
      err.code = data.code || null;
      throw err;
    }
    return data;
  }

  // ---------- look: theme × design × effects (global, the reader uses it too; early.js applies it before paint) ----------
  const THEMES = ["light", "sepia", "dark"];
  const DESIGNS = ["classic", "arcane", "starlight"];
  const root = document.documentElement;
  const readKey = (key, allowed, fallback) => {
    try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : fallback; } catch { return fallback; }
  };
  const writeKey = (key, value) => { try { localStorage.setItem(key, value); } catch { /* private mode */ } };
  const changed = () => window.dispatchEvent(new CustomEvent("fs-look"));

  /** Color scheme (light | sepia | dark) – stored in the browser. */
  function getTheme() { return readKey("fs-theme", THEMES, "light"); }
  function setTheme(theme) { root.dataset.theme = theme; writeKey("fs-theme", theme); changed(); }
  /** Design (classic | arcane | starlight): fonts, ornaments, effects; each design has all three themes. */
  function getDesign() { return readKey("fs-design", DESIGNS, "classic"); }
  function setDesign(design) { root.dataset.design = design; writeKey("fs-design", design); buildFx(); changed(); }
  /** Animated background effects on/off (always off with "reduce motion", see designs.css). */
  function getEffects() { return readKey("fs-effects", ["on", "off"], "on") === "on"; }
  function setEffects(on) { root.dataset.effects = on ? "on" : "off"; writeKey("fs-effects", on ? "on" : "off"); buildFx(); changed(); }
  root.dataset.theme = getTheme(); root.dataset.design = getDesign(); root.dataset.effects = getEffects() ? "on" : "off";

  /** Effects layer: a fixed, click-through box of particles; designs.css animates it (transform/opacity only). */
  function buildFx() {
    const old = document.querySelector("body > .fx");
    if (getDesign() === "classic" || !getEffects()) { if (old) old.remove(); return; }
    if (old || !document.body) return;
    const fx = document.createElement("div");
    fx.className = "fx"; fx.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 16; i++) fx.append(document.createElement("i"));
    fx.append(Object.assign(document.createElement("b"), { className: "fx-streak" }));
    document.body.prepend(fx);
  }
  if (document.body) buildFx(); else document.addEventListener("DOMContentLoaded", buildFx);

  /** Popover for picking design, theme and effects; `button` is the opening button (gets aria-expanded). */
  function lookPicker(button) {
    const wrap = h("div", { class: "look-wrap" });
    button.replaceWith(wrap);
    wrap.append(button);
    const pop = h("div", { class: "popover look-pop", hidden: true, role: "dialog", "aria-label": t("look.title") });
    wrap.append(pop);
    const render = () => {
      const tiles = h("div", { class: "look-tiles" }, ...DESIGNS.map(d =>
        h("button", { type: "button", class: "look-tile" + (d === getDesign() ? " on" : ""), "data-preview": d,
                      "aria-pressed": String(d === getDesign()), onclick: () => { setDesign(d); render(); } },
          h("span", { class: "look-swatch", "aria-hidden": "true" }, h("span", { class: "look-aa" }, "Aa"), h("i"), h("i"), h("i")),
          h("strong", {}, t("look." + d)), h("small", { class: "muted" }, t("look." + d + "Hint")))));
      const themes = h("div", { class: "seg" }, ...THEMES.map(th =>
        h("button", { type: "button", class: th === getTheme() ? "on" : "", onclick: () => { setTheme(th); render(); } }, t("r." + th))));
      const fx = h("label", { class: "chk" },
        h("input", { type: "checkbox", checked: getEffects(), onchange: e => setEffects(e.target.checked) }), " ", t("look.effects"));
      pop.replaceChildren(h("h3", {}, t("look.title")), tiles,
        h("div", { class: "row" }, h("span", {}, t("r.theme")), themes), fx);
    };
    const close = () => { pop.hidden = true; button.setAttribute("aria-expanded", "false"); };
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", e => {
      e.stopPropagation();
      if (!pop.hidden) return close();
      render(); pop.hidden = false; button.setAttribute("aria-expanded", "true");
    });
    document.addEventListener("click", e => { if (!pop.hidden && !wrap.contains(e.target)) close(); });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !pop.hidden) { close(); button.focus(); } });
  }

  /** Read a value from localStorage (JSON); on errors/missing → fallback. */
  function store(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  }
  /** Write a value to localStorage (JSON); errors (e.g. private mode) are ignored. */
  function save(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } }

  let toastTimer;
  /** Show a short message at the bottom. */
  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.hidden = true), 2600);
  }

  /** Build DOM nodes without innerHTML for foreign text. */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  const numberFormat = new Intl.NumberFormat(LANG === "en" ? "en-US" : "de-DE");
  const fmtNum = n => numberFormat.format(n || 0);
  const SITE = { ao3: "AO3", ffnet: "FF.net" };
  const READ_STATES = ["unread", "reading", "read", "dropped"];
  /** Unify the age ratings of both sites → level g | t | m | e | n (n = none), from harmless to explicit. */
  const RATING_LEVELS = ["g", "t", "m", "e", "n"];

  /**
   * Own rating as five stars. onSet(n) gets 1–5, or 0 (clicking the current value = remove).
   * Without onSet (or in read-only mode) display only.
   */
  function stars(value, onSet) {
    const editable = onSet && !readonly;
    const box = h("span", { class: "stars" + (editable ? " edit" : ""), title: value ? `${value}/5` : t("rate.none") });
    for (let i = 1; i <= 5; i++) {
      const on = value && i <= value;
      box.append(editable
        ? h("button", { type: "button", class: "star" + (on ? " on" : ""), "aria-label": t("rate.set", { n: i }),
                        onclick: () => onSet(i === value ? 0 : i) }, on ? "★" : "☆")
        : h("span", { class: "star" + (on ? " on" : "") }, on ? "★" : "☆"));
    }
    return box;
  }
  function ratingLevel(r) {
    const s = String(r || "").replace(/^Fiction\s+/, "").trim();
    return /explicit/i.test(s) ? "e" : /mature|^M$/i.test(s) ? "m" : /teen|^T$/i.test(s) ? "t"
         : /general|^K\+?$/i.test(s) ? "g" : "n";
  }

  /** Point in time (seconds since epoch) → "5 min ago" in the interface language. */
  function ago(ts) {
    const s = Math.max(0, Date.now() / 1000 - ts);
    if (s < 60) return t("ago.now");
    if (s < 3600) return t("ago.min", { n: Math.floor(s / 60) });
    if (s < 86400) return t("ago.h", { n: Math.floor(s / 3600) });
    return t("ago.d", { n: Math.floor(s / 86400) });
  }

  /** Dates from AO3/FF.net ("2026-09-21") → local date: 21.09.2026 / Sep 21, 2026. */
  const dateFormat = new Intl.DateTimeFormat(LANG === "en" ? "en-US" : "de-DE",
    LANG === "en" ? { year: "numeric", month: "short", day: "numeric" } : { year: "numeric", month: "2-digit", day: "2-digit" });
  function parseDay(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    return m ? new Date(+m[1], m[2] - 1, +m[3]) : null;
  }
  function fmtDay(iso) { const d = parseDay(iso); return d ? dateFormat.format(d) : (iso || ""); }
  /** Whole days since a site date (null if unknown). */
  function daysSince(iso) {
    const d = parseDay(iso), now = new Date();
    return d ? Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - d) / 86400000) : null;
  }
  /** How long ago: "heute", "gestern", "vor 75 Tagen"; from one year on "vor 2 Jahren und 3 Monaten". */
  function since(iso) {
    const d = parseDay(iso);
    if (!d) return "";
    const now = new Date(), days = daysSince(iso);
    const months = (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth() - (now.getDate() < d.getDate() ? 1 : 0);
    if (days <= 0) return t("age.today");
    if (days === 1) return t("age.yesterday");
    if (months < 12) return t("age.days", { n: days });
    const y = Math.floor(months / 12), m = months % 12;
    const years = t(y === 1 ? "age.yr1" : "age.yrN", { n: y });
    return t("age.ago", { x: m ? years + t("age.and") + t(m === 1 ? "age.mo1" : "age.moN", { n: m }) : years });
  }

  applyI18n();
  // safeguard: the page was served by an old server (placeholders not replaced)
  if (document.documentElement.getAttribute("lang").includes("{{")) {
    document.addEventListener("DOMContentLoaded", () =>
      toast("⚠ Alter Fanshelf-Server läuft noch / Old Fanshelf server still running – pkill -f fanshelf.py"));
  }
  /** Network mode (home server): login, "Log out", "to fetch later" instead of the extension on phones. */
  const network = !!document.querySelector('meta[name="fs-network"]');
  const logout = async () => { await api("POST", "/api/logout").catch(() => {}); location.href = "/login"; };

  return { network, logout, api, getTheme, setTheme, getDesign, setDesign, getEffects, setEffects, lookPicker, DESIGNS, THEMES, store, save, toast, h, fmtNum, SITE, READ_STATES, RATING_LEVELS, ratingLevel, ago, fmtDay, since, daysSince, readonly, sync, stars };
})();
