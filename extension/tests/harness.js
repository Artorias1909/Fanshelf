// Test harness: real Fanshelf server + background.js + any number of "tabs" with content.js in jsdom.
// Messages flow as in the browsers: runtime.sendMessage (tab → background), tabs.sendMessage (background → tab);
// listeners get (msg, sender, sendResponse) and answer through sendResponse (works in Firefox and Chrome).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, execFileSync } = require("child_process");
const { JSDOM } = require("jsdom");

const { SERVER_DIR, PYTHON } = require("./env");
const WEB = path.join(SERVER_DIR, "web");
const EXT = path.resolve(__dirname, "..");
const read = f => fs.readFileSync(path.join(EXT, f), "utf8");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clone = x => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

/**
 * Calls an onMessage listener the way Chrome does: the answer only counts through sendResponse, and only
 * if the listener answered synchronously or returned true. A returned Promise is NOT an answer (that only
 * works in Firefox) – so the tests catch listeners that would stay silent in Chrome.
 * Resolves with the raw answer (error markers included), like runtime/tabs.sendMessage.
 */
function deliver(fn, msg, sender) {
  return new Promise(resolve => {
    let answered = false;
    const r = fn(msg, sender, v => { if (!answered) { answered = true; resolve(v); } });
    if (r !== true && !answered) resolve(undefined);
  });
}
const unwrapMsg = v => {
  if (v && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, "__fanshelfError")) throw new Error(v.__fanshelfError);
  return v;
};

/** Shortens pauses (chapter gaps, queue gaps, animations); timeouts for aborts stay. */
function fastTimers(w) {
  const real = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...a) => real(fn, ms === 3000 || ms >= 10000 ? ms : 1, ...a);
  w.setInterval = () => 0;
}

async function startServer(seedPython) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fanshelf-e2e-"));
  execFileSync(PYTHON, ["-c", `
import sys; sys.path.insert(0, ${JSON.stringify(SERVER_DIR)})
from core.db import Library
lib = Library(${JSON.stringify(dataDir + "/library.db")})
ch = lambda n: [dict(title=f"C{i+1}", html=f"<p>{i}</p>") for i in range(n)]
${seedPython}
`]);
  const port = 7000 + Math.floor(Math.random() * 900);
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(PYTHON, [path.join(SERVER_DIR, "fanshelf.py"), "--port", String(port), "--data-dir", dataDir, "--quiet"],
    { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, FANSHELF_UPDATE_URL: "" } });
  for (let i = 0; i < 60; i++) { try { await fetch(base + "/api/health"); break; } catch { await sleep(100); } }
  const token = JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8")).token;
  const api = async (method, p, body) => (await fetch(base + p, { method,
    headers: { "X-Fanshelf-Token": token, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined })).json();
  return { base, token, api, kill: () => proc.kill() };
}

/**
 * site(url) → {status, body} | null : simulated AO3/FF.net responses
 * Returns: bg (background), openTab(url, html), log (all page fetches with their origin)
 */
async function createExtension(server, site) {
  const storage = {};
  const tabs = new Map();
  let nextTab = 1, bgListener = null;
  const log = [];
  const notifications = [];
  const granted = new Set(), registered = [];

  const respond = async (url, via) => {
    log.push({ url, via });
    const r = site(url) || { status: 404, body: "not found" };
    if (r.delay) await new Promise(res => setTimeout(res, r.delay));   // a real, non-blocking delay
    return new Response(r.body, { status: r.status, headers: { "Content-Type": "text/html" } });
  };
  const storageApi = {
    get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(k => k in storage).map(k => [k, clone(storage[k])])),
    set: async o => Object.assign(storage, clone(o)),
  };
  // match patterns as in Firefox: without a port in the pattern any port matches
  const matches = (url, patterns) => patterns.some(p =>
    new RegExp("^" + p.replace(/[.?]/g, "\\$&").replace(/\*/g, ".*") + "$").test(url.replace(/^(https?:\/\/[^/:]+):\d+/, "$1")));

  // ---------- background ----------
  const bgDom = new JSDOM("<html></html>", { url: "moz-extension://test/background.html", runScripts: "outside-only" });
  const bw = bgDom.window;
  fastTimers(bw);
  bw.Response = Response;
  bw.fetch = async (url, opts) => (String(url).startsWith(server.base) ? fetch(url, opts) : respond(String(url), "background"));
  bw.browser = {
    runtime: { getManifest: () => ({ version: require("../manifest.json").version }), getURL: p => "moz-extension://test/" + p,
               onMessage: { addListener: fn => (bgListener = fn) }, sendMessage: async () => undefined },
    storage: { local: storageApi },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    // "connect to a server": access to an address the user allowed; registered content scripts
    permissions: { contains: async q => (q.origins || []).every(o => granted.has(o)) },
    contentScripts: { register: async o => { registered.push(o); return { unregister: async () => {} }; } },
    notifications: { create: (id, o) => notifications.push(o), onClicked: { addListener: () => {} }, clear: () => {} },
    tabs: {
      create: () => {},
      query: async q => [...tabs.values()].filter(tb => !q.url || matches(tb.url, q.url)).map(tb => ({ id: tb.id, url: tb.url, active: false, discarded: false })),
      sendMessage: async (id, msg) => {
        const tb = tabs.get(id);
        if (!tb || !tb.listener) throw new Error("no receiver");
        return clone(await deliver(tb.listener, clone(msg), {}));
      },
    },
  };
  for (const f of ["lib/compat.js", "lib/parsers.js", "lib/i18n.js", "lib/queue.js", "lib/crawler.js", "lib/cfrecover.js", "background.js"]) bw.eval(read(f));
  const bg = bw.__fanshelfBg;
  await bg.loadConfig();
  await bg.configReady;
  await deliver(bgListener, { type: "pair", server: server.base, token: server.token }, { url: server.base + "/" });

  // ---------- tabs ----------
  async function openTab(url, html) {
    const dom = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window;
    const tab = { id: nextTab++, url, w, listener: null };
    tabs.set(tab.id, tab);
    fastTimers(w);
    w.Response = Response;
    w.__fanshelfOpenShadow = true;
    w.fetch = async u => respond(new URL(String(u), url).href, "tab");
    w.open = () => null;
    w.browser = {
      runtime: {
        sendMessage: async msg => clone(await deliver(bgListener, clone(msg), { url, tab: { id: tab.id } })),
        onMessage: { addListener: fn => (tab.listener = fn) },
      },
      storage: { local: storageApi },
    };
    for (const f of ["lib/compat.js", "lib/parsers.js", "lib/i18n.js", "lib/button-ui.js", "content.js"]) w.eval(read(f));
    const ui = () => {
      const host = w.document.getElementById("fanshelf-ext-host");
      if (!host) return null;
      const q = s => host.shadowRoot.querySelector(s);
      const qs = s => [...host.shadowRoot.querySelectorAll(s)];
      return { label: q(".label").textContent, info: q(".info .left").textContent, right: q(".info .right").textContent,
               pct: q(".pct").textContent, main: q(".main"), action: q(".action"), open: q(".open"),
               queueHidden: q(".queue").hidden, qhead: q(".qlabel").textContent,
               qitems: qs(".qitem").map(li => ({ cls: li.className.replace("qitem ", ""), title: li.querySelector(".qtitle").textContent,
                                                 sub: li.querySelector(".qsub").textContent, btn: li.querySelector(".qbtn") })),
               qfoot: qs(".qfoot .qbtn"), pickHidden: q(".pick").hidden, pick: q(".pick select"),
               pickOptions: qs(".pick option").map(o => o.textContent) };
    };
    tab.ui = ui;
    tab.close = () => { tabs.delete(tab.id); w.close(); };
    return tab;
  }

  /** Firefox sets sender and origin for postMessage – jsdom doesn't. */
  function firefoxPostMessage(w) {
    w.postMessage = data => setTimeout(() => {
      if (!w.location) return;   // the window was closed in the meantime
      w.dispatchEvent(new w.MessageEvent("message", { data, origin: w.location.origin, source: w }));
    }, 0);
  }

  /**
   * A Fanshelf page (real HTML from the server, e.g. "/", "/import", "/?author=x") with pair.js as the bridge.
   * The page's scripts are read in their order from the HTML and loaded from web/.
   * opts.storage: localStorage entries to set before the scripts run (like an earlier visit).
   */
  async function openLibrary(pathAndQuery = "/", opts = {}) {
    const url = server.base + pathAndQuery;
    const raw = await (await fetch(url)).text();
    const scripts = [...raw.matchAll(/<script src="\/static\/([^"]+)"><\/script>/g)].map(m => m[1]);
    // run the scripts as <script> elements like in the browser (shared global scope)
    const html = raw.replace(/<script\b[^>]*><\/script>/g, "");
    const dom = new JSDOM(html, { url, runScripts: "dangerously", pretendToBeVisual: true });
    const w = dom.window;
    const tab = { id: nextTab++, url, w, listener: null };
    tabs.set(tab.id, tab);
    fastTimers(w);
    firefoxPostMessage(w);
    w.scrollTo = () => {};
    w.confirm = () => true;
    w.fetch = (u, o) => fetch(new URL(String(u), url).href, o);
    w.browser = {
      runtime: {
        sendMessage: async msg => clone(await deliver(bgListener, clone(msg), { url, tab: { id: tab.id } })),
        onMessage: { addListener: fn => (tab.listener = fn) },
      },
    };
    const runScript = code => { const el = w.document.createElement("script"); el.textContent = code; w.document.body.appendChild(el); };
    const errors = [];
    w.addEventListener("error", e => errors.push(e.message));
    for (const [k, v] of Object.entries(opts.storage || {})) w.localStorage.setItem(k, v);
    for (const f of scripts) runScript(fs.readFileSync(path.join(WEB, f), "utf8"));
    w.eval(read("lib/compat.js"));
    w.eval(read("pair.js"));
    tab.errors = errors;
    tab.$ = sel => w.document.querySelector(sel);
    tab.$$ = sel => [...w.document.querySelectorAll(sel)];
    tab.text = sel => (tab.$(sel) ? tab.$(sel).textContent.replace(/\s+/g, " ").trim() : "");
    tab.close = () => { tabs.delete(tab.id); w.close(); };
    return tab;
  }

  async function until(fn, ms = 6000, what = "") {
    const end = Date.now() + ms;
    for (;;) {
      try { const r = await fn(); if (r) return r; } catch (e) { /* keep waiting */ }   // fn may be async
      if (Date.now() > end) throw new Error("timeout: " + (what || fn.toString()));
      await sleep(15);
    }
  }

  return { bg, bw, openTab, openLibrary, log, notifications, storage, until, granted, registered, bgSend: async m => unwrapMsg(await deliver(bgListener, m, { url: "moz-extension://test/popup.html" })),
           /** Message with any sender (e.g. as a web page in a tab) */
           bgDirect: async (m, sender) => unwrapMsg(await deliver(bgListener, clone(m), sender)) };
}

module.exports = { deliver, unwrapMsg, startServer, createExtension, sleep };
