"use strict";
/**
 * Fanshelf – background script (persistent).
 *
 * Responsibilities:
 *   - connection to the local Fanshelf server (server URL + token from the pairing, see pair.js)
 *   - download queue (lib/queue.js): one lane per site (AO3 and FF.net in parallel, each one after another);
 *     the state goes throttled and live to all AO3/FF.net tabs, the library and the popup
 *   - crawler (lib/crawler.js): alarm every 5 minutes; the server decides what is due
 *   - page fetching through open AO3/FF.net tabs (proxyFetch) – so cookies and the Cloudflare clearance apply
 *   - Cloudflare recovery (lib/cfrecover.js): reload the page in a background tab, then continue
 *   - authors' work lists for the app's author profile, import lists and Discover
 *
 * Message protocol (runtime.onMessage): see MESSAGES below and docs/ARCHITECTURE.md.
 */
const P = globalThis.FanshelfParsers;
const VERSION = browser.runtime.getManifest().version;
const TICK_MINUTES = 5;
const MIN_SERVER = "2.5.0";       // older servers don't know all features of this version
const ICON = () => browser.runtime.getURL("icons/icon-96.png");

/** Version comparison "a >= b" for "x.y.z". */
const newerOrEqual = (a, b) => {
  const pa = String(a || "0").split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); }
  return true;
};

const state = { server: null, token: null, lang: "de", serverVersion: null, pendingPair: null };
let t = FanshelfI18n.make("de");

// ---------------------------------------------------------------- server
async function loadConfig() {
  const c = await browser.storage.local.get(["server", "token", "lang", "lastReport", "pausedUntil", "pendingPair"]);
  Object.assign(state, { server: c.server || null, token: c.token || null, lang: c.lang || "de", pendingPair: c.pendingPair || null });
  t = FanshelfI18n.make(state.lang);
  crawler.restore(c);
}

/**
 * JSON call to the server with the token. Throws Error(<server's error text>) on HTTP errors
 * and Error("not_paired") as long as there is no pairing.
 */
async function api(method, path, body, timeoutMs = 10000) {
  if (!state.server || !state.token) throw new Error("not_paired");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(state.server + path, {
      method, signal: ctrl.signal,
      headers: { "Content-Type": "application/json", "X-Fanshelf-Token": state.token },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  } finally { clearTimeout(timer); }
}

/** Take over the language (comes from the server) and switch all open tabs + the popup right away. */
async function setLang(lang) {
  if (!lang || lang === state.lang) return;
  state.lang = lang; t = FanshelfI18n.make(lang);
  await browser.storage.local.set({ lang });
  const msg = { type: "lang", lang };
  sendToTabs(msg);
  browser.runtime.sendMessage(msg).catch(() => {});
}

/** Check the connection; returns the server settings or null (offline/not paired). */
async function ping() {
  try {
    const r = await api("POST", "/api/extension/ping", {}, 3000);
    state.serverVersion = r.version || (await api("GET", "/api/health", undefined, 3000).catch(() => ({}))).version || null;
    await setLang(r.settings.language);
    return r.settings;
  } catch { return null; }
}

/** Is a Fanshelf running at `server` that accepts this token? (without changing our own state) */
async function probe(server, token) {
  try {
    const r = await fetch(server + "/api/extension/ping", { method: "POST", headers: { "Content-Type": "application/json", "X-Fanshelf-Token": token }, body: "{}" });
    const d = await r.json().catch(() => ({}));
    return r.ok && !!d.settings;
  } catch { return false; }
}

/**
 * Take over a new pairing – but only if Fanshelf really runs there and the token fits.
 * The first connection happens automatically. If the extension later wants to connect to a DIFFERENT
 * server (or token), it asks: notification + confirmation in the popup. So a foreign program on
 * localhost pretending to be Fanshelf cannot silently take over the connection.
 */
async function pair(server, token, confirmed = false) {
  if (state.server && state.token && (server !== state.server || token !== state.token) && !confirmed) {
    if (!(await probe(server, token))) return false;
    state.pendingPair = { server, token, at: Date.now() };
    await browser.storage.local.set({ pendingPair: state.pendingPair });
    browser.notifications.create("fs-pair", { type: "basic", iconUrl: ICON(), title: t("n.pairTitle"),
      message: t("n.pairMsg", { server: server.replace(/^https?:\/\//, "") }) });
    return false;
  }
  const old = { server: state.server, token: state.token };
  Object.assign(state, { server, token });
  if (!(await ping())) { Object.assign(state, old); return false; }
  state.pendingPair = null;
  await browser.storage.local.set({ server, token, pendingPair: null });
  return true;
}

// ---------------------------------------------------------------- tabs
const SITE_TABS = { ao3: ["https://archiveofourown.org/*"], ffnet: ["https://www.fanfiction.net/*"] };
const CONTENT_TABS = ["https://archiveofourown.org/*", "https://www.fanfiction.net/*", "https://fanfiction.net/*"];
const LOCAL_TABS = ["http://127.0.0.1/*", "http://localhost/*"];

/** All tabs that get live messages: AO3/FF.net + the Fanshelf library. */
async function liveTabs() {
  const [site, local] = await Promise.all([
    browser.tabs.query({ url: CONTENT_TABS }).catch(() => []),
    browser.tabs.query({ url: LOCAL_TABS }).catch(() => []),
  ]);
  return [...site, ...local.filter(tab => state.server && (tab.url || "").startsWith(state.server + "/"))];
}
function sendToTabs(msg) {
  liveTabs().then(tabs => tabs.forEach(tab => browser.tabs.sendMessage(tab.id, msg).catch(() => {}))).catch(() => {});
}

/**
 * Fetch a page – preferably through an open tab of that site (cookies + Cloudflare clearance),
 * otherwise directly. Always returns a Response object.
 */
async function proxyFetch(url, init) {
  const site = /fanfiction\.net/.test(new URL(url).hostname) ? "ffnet" : "ao3";
  try {
    const tabs = await browser.tabs.query({ url: SITE_TABS[site] });
    tabs.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
    for (const tab of tabs) {
      if (tab.discarded) continue;
      try {
        const r = await browser.tabs.sendMessage(tab.id, { type: "proxyFetch", url });
        if (r && typeof r.status === "number") {
          return new Response(r.body, { status: r.status, headers: r.retryAfter ? { "Retry-After": r.retryAfter } : {} });
        }
      } catch { /* tab without content script (e.g. still loading) → next */ }
    }
  } catch { /* tabs.query not available */ }
  return fetch(url, { credentials: "include", ...(init || {}) });
}

// ---------------------------------------------------------------- notifications
/** Report updates: up to 3 individually, otherwise one summary. A click opens the story or the library. */
function notify(updates) {
  if (updates.length <= 3) {
    for (const u of updates) {
      browser.notifications.create(`fs-${u.id}-${Date.now()}`, {
        type: "basic", iconUrl: ICON(), title: t("n.newTitle", { title: u.title }),
        message: u.downloaded ? t("n.newMsg", { n: u.n }) : t("n.availMsg", { n: u.n }),
      });
    }
  } else {
    browser.notifications.create(`fs-lib-${Date.now()}`, {
      type: "basic", iconUrl: ICON(), title: t("n.manyTitle", { n: updates.length }),
      message: t("n.manyMsg", { titles: updates.slice(0, 5).map(u => `${u.title} (+${u.n})`).join("\n") }),
    });
  }
}

browser.notifications.onClicked.addListener(id => {
  if (cloudflare.focus(id)) return;                // "confirm Cloudflare" → bring the tab to the front
  if (id === "fs-pair") {                          // confirm a new connection → open the popup as a tab
    browser.tabs.create({ url: browser.runtime.getURL("popup/popup.html") });
    return browser.notifications.clear(id);
  }
  const m = id.match(/^fs-(\d+)-/);
  if (!state.server) return;
  browser.tabs.create({ url: m ? `${state.server}/read?id=${m[1]}` : `${state.server}/` });
  browser.notifications.clear(id);
});

// ---------------------------------------------------------------- queue
/** Send the state throttled (at most every 150 ms) to popup + tabs; the newest state always wins. */
let lastBroadcast = 0, broadcastTimer = null, pendingState = null;
function broadcast(snap) {
  pendingState = snap;
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null; lastBroadcast = Date.now();
    const msg = { type: "queue", state: pendingState };
    browser.runtime.sendMessage(msg).catch(() => {});
    sendToTabs(msg);
  }, Math.max(0, 150 - (Date.now() - lastBroadcast)));
}

/** Collect results until the queue is empty → then one single notification. */
const batch = { saved: 0, skipped: 0, errors: 0, crawler: [] };
function onJobFinished(job) {
  if (job.source === "crawler") {
    if (job.status === "done") batch.crawler.push({ id: job.result.id, title: job.title, n: job.result.new_chapters, downloaded: true });
  } else if (job.bulk) {
    if (job.status === "done") batch.saved++;
    else if (job.status === "skipped") batch.skipped++;
    else batch.errors++;
  }
}
async function onQueueIdle() {
  const settings = await ping();
  if (batch.crawler.length && settings && settings.crawl_notify) notify(batch.crawler);
  if (batch.saved + batch.skipped + batch.errors > 0) {
    browser.notifications.create(`fs-lib-${Date.now()}`, {
      type: "basic", iconUrl: ICON(), title: t("n.bulkTitle"),
      message: t("n.bulkMsg", { saved: batch.saved, skipped: batch.skipped, errors: batch.errors }),
    });
  }
  Object.assign(batch, { saved: 0, skipped: 0, errors: 0, crawler: [] });
}

const cloudflare = FanshelfCloudflare.create({
  tabs: browser.tabs, windows: browser.windows, notifications: browser.notifications, getT: () => t, iconUrl: ICON(),
});

const queue = FanshelfQueue.create({
  api, fetchImpl: proxyFetch, getT: () => t, storage: browser.storage.local,
  onChange: broadcast, onFinished: onJobFinished, onIdle: onQueueIdle, recover: cloudflare.recover,
});

const crawler = FanshelfCrawler.create({
  api, fetchImpl: proxyFetch, queue, getSettings: ping, storage: browser.storage.local, notify, version: VERSION,
  recover: cloudflare.recover,
});

// ---------------------------------------------------------------- authors' work lists (for the app)
/**
 * msg.targets: [{site, url}] → {items: [...], errors: [{site, error, message}]}.
 * Progress goes as "scanProgress" to the requesting tab (the library).
 */
async function authorWorks(msg, sender) {
  const items = [], errors = [];
  const tabId = sender && sender.tab && sender.tab.id;
  const report = p => { if (tabId != null) browser.tabs.sendMessage(tabId, { type: "scanProgress", key: msg.key, ...p }).catch(() => {}); };
  for (const target of msg.targets || []) {
    try {
      if (target.site === "ao3" && /^https:\/\/archiveofourown\.org\/users\//.test(target.url)) {
        items.push(...await P.collectAo3List(target.url, { fetchImpl: proxyFetch, retries: 2,
          progress: p => report({ site: "ao3", page: p.page, pages: p.pages, found: p.found }) }));
      } else if (target.site === "ffnet" && /^https:\/\/www\.fanfiction\.net\/u\/\d+/.test(target.url)) {
        report({ site: "ffnet", page: 1, pages: 1, found: 0 });
        items.push(...P.ffnAuthorStories(await P.fetchDoc(target.url, { fetchImpl: proxyFetch, retries: 2 })));
      }
    } catch (e) {
      errors.push({ site: target.site, error: (e && e.kind) || "error", message: String((e && e.message) || e) });
    }
  }
  return { items, errors };
}

// ---------------------------------------------------------------- import and Discover (for the app)
const IMPORT_SOURCES = new Set(["ao3-history", "ao3-later", "ffn-favorites", "ffn-follows"]);

/** Load an own list (AO3 history/Marked for Later, FF.net favorites/follows). Progress as scanProgress (key = source). */
async function importSource(msg, sender) {
  if (!IMPORT_SOURCES.has(msg.source)) throw new Error("unbekannte Quelle");
  const tabId = sender && sender.tab && sender.tab.id;
  const progress = p => { if (tabId != null) browser.tabs.sendMessage(tabId, { type: "scanProgress", key: msg.source, ...p }).catch(() => {}); };
  try {
    return await P.collectImport(msg.source, { fetchImpl: proxyFetch, retries: 2, progress });
  } catch (e) {
    // as a result instead of an exception: the page shows "please log in" or similar accordingly
    return { source: msg.source, items: [], error: (e && e.kind) || "error", message: String((e && e.message) || e) };
  }
}

/**
 * Suggestions: load AO3 lists (tag/search pages). msg.urls: only archiveofourown.org/tags/… or /works?…
 * msg.pages: pages per list (1–3). → {items, errors}; progress as scanProgress (key = "discover").
 */
async function discover(msg, sender) {
  const ok = u => typeof u === "string" && /^https:\/\/archiveofourown\.org\/(tags\/[^?#]+\/works|works)\?/.test(u);
  const urls = (msg.urls || []).filter(ok).slice(0, 8);
  const pages = Math.max(1, Math.min(3, parseInt(msg.pages, 10) || 1));
  const tabId = sender && sender.tab && sender.tab.id;
  const items = new Map(), errors = [];
  for (const [i, url] of urls.entries()) {
    if (tabId != null) browser.tabs.sendMessage(tabId, { type: "scanProgress", key: "discover", page: i + 1, pages: urls.length, found: items.size }).catch(() => {});
    try {
      for (const it of await P.collectAo3List(url, { fetchImpl: proxyFetch, retries: 2, maxPages: pages })) {
        const prev = items.get(it.sid);
        items.set(it.sid, prev ? { ...prev, seeds: [...prev.seeds, i] } : { ...it, seeds: [i] });   // seeds: via which starting points it was found
      }
    } catch (e) {
      errors.push({ url, error: (e && e.kind) || "error", message: String((e && e.message) || e) });
    }
  }
  return { items: [...items.values()], errors };
}

// ---------------------------------------------------------------- messages
const serverInfo = settings => ({ serverVersion: state.serverVersion, minServer: MIN_SERVER,
  serverOld: !!settings && !newerOrEqual(state.serverVersion, MIN_SERVER) });

/** Messages from content.js, pair.js (library) and the popup. Return value = answer (Promise). */
const MESSAGES = {
  /** Pairing – only from Fanshelf pages on this computer. */
  pair(msg, sender) {
    if (!sender.url || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(sender.url)) return false;
    if (msg.server === state.server && msg.token === state.token) return ping().then(Boolean);
    return pair(msg.server, msg.token);
  },
  /** Connection state for the button. */
  async status() {
    const settings = await ping();
    return { connected: !!settings, lang: state.lang, server: state.server, ...serverInfo(settings) };
  },
  /** Is the story already saved (also as a crosspost on the other site)? */
  lookup(msg) {
    const q = new URLSearchParams({ site: msg.site, sid: msg.sid });
    if (msg.meta) {
      q.set("title", msg.meta.title || ""); q.set("author", msg.meta.author || "");
      for (const f of msg.meta.fandoms || []) q.append("fandom", f);
    }
    return api("GET", `/api/lookup?${q}`);
  },
  /** "Same story": link the page as a further version of a saved story. */
  alias: msg => api("POST", `/api/stories/${parseInt(msg.id, 10)}/alias`, { site: msg.site, sid: msg.sid, url: msg.url }),
  bulkLookup: msg => api("POST", "/api/lookup/bulk", { items: msg.items || [] }, 30000),
  enqueue: msg => ({ added: queue.add(msg.items || [], { source: msg.source || "button", bulk: !!msg.bulk }), state: queue.snapshot() }),
  queueState: () => queue.snapshot(),
  queueRemove: msg => (queue.remove(msg.id), true),
  queueRetry: msg => (queue.retry(msg.id), true),
  queueClear: () => (queue.clearFinished(), true),
  queueCancel: () => (queue.cancelQueued(), true),
  authorWorks,
  importSource,
  discover,
  /** Everything for the popup in one call. */
  async popup() {
    const settings = await ping();
    const status = settings ? await api("GET", "/api/crawl/status").catch(() => null) : null;
    return { connected: !!settings, server: state.server, lang: state.lang, settings, status, ...serverInfo(settings),
             pendingPair: state.pendingPair ? { server: state.pendingPair.server } : null,
             ...crawler.status(), queue: queue.snapshot() };
  },
  crawlNow: () => (crawler.run({ manual: true }), true),
  /** Accept/decline a new connection – only from the popup (extension page, not a web page's tab content). */
  async pairConfirm(msg, sender) {
    if (sender.tab && !String(sender.url || "").startsWith(browser.runtime.getURL(""))) return false;
    const p = state.pendingPair;
    state.pendingPair = null;
    await browser.storage.local.set({ pendingPair: null });
    if (!p || !msg.accept) return false;
    return pair(p.server, p.token, true);
  },
};

browser.runtime.onMessage.addListener((msg, sender) => {
  const handler = msg && Object.prototype.hasOwnProperty.call(MESSAGES, msg.type) && MESSAGES[msg.type];
  if (!handler) return undefined;                  // not for us → other listeners may answer
  // call synchronously (e.g. a job is in the queue right away), the result always as a Promise
  try { return Promise.resolve(handler(msg, sender)); } catch (e) { return Promise.reject(e); }
});

// ---------------------------------------------------------------- start
browser.alarms.onAlarm.addListener(a => { if (a.name === "crawl") crawler.run(); });
loadConfig().then(() => {
  browser.alarms.create("crawl", { delayInMinutes: 1, periodInMinutes: TICK_MINUTES });
  queue.load();   // resume interrupted downloads (e.g. after a restart)
});

// for tests
globalThis.__fanshelfBg = { state, crawl: o => crawler.run(o), pair, checkItem: crawler.checkItem, loadConfig, queue, proxyFetch, crawler, cloudflare };
