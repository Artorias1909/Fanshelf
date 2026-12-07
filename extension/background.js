"use strict";
/**
 * Fanshelf – background script (Firefox: persistent background page; Chrome: service worker via background-sw.js).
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
  const c = await browser.storage.local.get(["server", "token", "lang", "lastReport", "pausedUntil", "pendingPair",
                                             "remote", "deviceId", "expectPair"]);
  Object.assign(state, { server: c.server || null, token: c.token || null, lang: c.lang || "de", pendingPair: c.pendingPair || null,
                         remote: c.remote || null, deviceId: c.deviceId || null, expectPair: c.expectPair || null });
  if (!state.deviceId) {                       // random id of this installation (the server lists devices by it)
    state.deviceId = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    await browser.storage.local.set({ deviceId: state.deviceId });
  }
  t = FanshelfI18n.make(state.lang);
  crawler.restore(c);
  if (state.remote) await registerRemote(state.remote).catch(e => console.warn("[fanshelf] content script", e));
}

// ---------------------------------------------------------------- a Fanshelf server on another computer
/**
 * Home server (network mode): the library isn't on 127.0.0.1 but e.g. on http://192.168.2.42:7341. The popup's
 * "Connect to a server" page asks for the address and the browser's permission for it (optional host
 * permission); here pair.js is registered for that address, so the library pages there pair the extension
 * (after logging in) like the local ones do. Firefox re-registers on every start, Chrome keeps it.
 */
/** Match pattern for a server origin. Without the port: Firefox ignores host permissions, content scripts and
 * tab queries whose pattern names a port (requests then fail with "CORS Missing Allow Origin"). */
const originPattern = origin => { const u = new URL(origin); return `${u.protocol}//${u.hostname}/*`; };
const isLocal = origin => /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin || "");
let remoteScript = null;
async function registerRemote(origin) {
  const matches = [originPattern(origin)];
  if (browser.scripting && browser.scripting.registerContentScripts && FanshelfEnv.isServiceWorker) {
    await browser.scripting.unregisterContentScripts({ ids: ["fanshelf-pair"] }).catch(() => {});
    await browser.scripting.registerContentScripts([{ id: "fanshelf-pair", matches, js: ["lib/compat.js", "pair.js"], runAt: "document_idle" }]);
  } else if (browser.contentScripts) {
    if (remoteScript) await remoteScript.unregister().catch(() => {});
    remoteScript = await browser.contentScripts.register({ matches, js: [{ file: "lib/compat.js" }, { file: "pair.js" }], runAt: "document_idle" });
  }
}
async function setRemote(origin) {
  origin = String(origin || "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/.test(origin)) throw new Error("bad_address");
  if (isLocal(origin)) {
    state.remote = null;
    await browser.storage.local.set({ remote: null });
  } else {
    if (!(await browser.permissions.contains({ origins: [originPattern(origin)] }))) throw new Error("no_permission");
    await registerRemote(origin);
    state.remote = origin;
    await browser.storage.local.set({ remote: origin });
  }
  state.expectPair = origin;                    // the next pairing from there is wanted – no question
  await browser.storage.local.set({ expectPair: origin });
  return true;
}

/** Name of this browser for the server's device list, e.g. "Firefox · Linux". */
async function deviceInfo() {
  let name = FanshelfEnv.isChrome ? "Chrome" : "Firefox";
  try { if (browser.runtime.getBrowserInfo) name = (await browser.runtime.getBrowserInfo()).name; } catch { /* ignore */ }
  try { const p = await browser.runtime.getPlatformInfo(); name += " · " + ({ mac: "macOS", win: "Windows", linux: "Linux", cros: "ChromeOS", android: "Android" }[p.os] || p.os); } catch { /* ignore */ }
  return { id: state.deviceId, name, version: VERSION };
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
    const r = await api("POST", "/api/extension/ping", { device: await deviceInfo() }, 3000);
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
  if (state.expectPair && server === state.expectPair) confirmed = true;     // chosen in the "connect" page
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
  state.expectPair = null;
  await browser.storage.local.set({ server, token, pendingPair: null, expectPair: null });
  processWishlist();
  return true;
}

// ---------------------------------------------------------------- tabs
const SITE_TABS = { ao3: ["https://archiveofourown.org/*"], ffnet: ["https://www.fanfiction.net/*"] };
const CONTENT_TABS = ["https://archiveofourown.org/*", "https://www.fanfiction.net/*", "https://fanfiction.net/*"];
const LOCAL_TABS = ["http://127.0.0.1/*", "http://localhost/*"];
const libraryTabs = () => (state.remote ? [...LOCAL_TABS, originPattern(state.remote)] : LOCAL_TABS);

/** All tabs that get live messages: AO3/FF.net + the Fanshelf library. */
async function liveTabs() {
  const [site, local] = await Promise.all([
    browser.tabs.query({ url: CONTENT_TABS }).catch(() => []),
    browser.tabs.query({ url: libraryTabs() }).catch(() => []),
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
        const r = await FanshelfMsg.sendTab(tab.id, { type: "proxyFetch", url });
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

browser.notifications.onClicked.addListener(id => { configReady.then(() => notificationClicked(id)); });
function notificationClicked(id) {
  if (cloudflare.focus(id)) return;                // "confirm Cloudflare" → bring the tab to the front
  if (id === "fs-pair") {                          // confirm a new connection → open the popup as a tab
    browser.tabs.create({ url: browser.runtime.getURL("popup/popup.html") });
    return browser.notifications.clear(id);
  }
  const m = id.match(/^fs-(\d+)-/);
  if (!state.server) return;
  const ms = id.match(/^fs-search-(\d+)-/);
  if (ms) {
    browser.tabs.create({ url: `${state.server}/discover?search=${ms[1]}` });
    return browser.notifications.clear(id);
  }
  browser.tabs.create({ url: m ? `${state.server}/read?id=${m[1]}` : `${state.server}/` });
  browser.notifications.clear(id);
}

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
  if (job.source === "wishlist" && job.status === "error") {   // stays on the server's list; tried again later
    api("POST", `/api/wishlist/${job.site}/${job.sid}/failed`, { error: job.error || "error" }).catch(() => {});
  }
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
  // FF.net chapters already read before saving don't have to be loaded again
  seed: job => (job.site === "ffnet" ? api("GET", `/api/previews/ffnet/${job.sid}/seed`).then(r => r.chapters || []) : Promise.resolve([])),
});

const crawler = FanshelfCrawler.create({
  api, fetchImpl: proxyFetch, queue, getSettings: ping, storage: browser.storage.local, notify, version: VERSION,
  recover: cloudflare.recover,
  // AO3's own comment loader (light pages without the story text); needs the header AO3's script sends
  xhrFetch: url => fetch(url, { credentials: "include", headers: { "X-Requested-With": "XMLHttpRequest", Accept: "text/javascript" } }),
  searches: { load: requests => discover({ requests }, null, { interactive: false }), notify: notifySearch },
  // several devices at one server: only one checks at a time (older servers don't know it → go ahead)
  lease: () => api("POST", "/api/crawl/lease", { device: state.deviceId }).then(r => r.ok !== false, () => true),
});

// ---------------------------------------------------------------- "to fetch later" (links sent from a phone)
/** Put the server's "to fetch later" links into the queue (each tick and after connecting). */
async function processWishlist() {
  let list;
  try { list = await api("GET", "/api/wishlist"); } catch { return; }     // offline / older server
  if (!Array.isArray(list)) return;
  const items = list.filter(w => w && (w.tries || 0) < 5).map(w => ({ site: w.site, sid: w.sid, title: w.title || "" }));
  if (items.length) queue.add(items, { source: "wishlist", bulk: true });
}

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

/** Addresses Discover may load: AO3 tag/search pages, FF.net fandom lists and FF.net's keyword search. */
const DISCOVER_URL = {
  ao3: /^https:\/\/archiveofourown\.org\/(tags\/[^?#]+\/works|works|works\/search)\?/,
  ffnet: /^https:\/\/www\.fanfiction\.net\/((?:[a-z]+\/[A-Za-z0-9._%-]+|[A-Za-z0-9._%-]+-Crossovers\/\d+\/\d+)\/\?|search\/\?)/,
};
const FFN_FANDOM_URL = /^https:\/\/www\.fanfiction\.net\/(?:[a-z]+\/[A-Za-z0-9._%-]+|[A-Za-z0-9._%-]+-Crossovers\/\d+\/\d+)\/$/;
const siteOf = url => (DISCOVER_URL.ao3.test(url) ? "ao3" : DISCOVER_URL.ffnet.test(url) ? "ffnet" : null);

/**
 * Load suggestion lists. msg.requests: [{url, pages}] (from the server's /api/discover/plan) – older pages send
 * msg.urls + msg.pages. Only the addresses in DISCOVER_URL are accepted. → {items, errors}; every item gets
 * `seeds` = indexes of the requests that found it. Progress as scanProgress (key = "discover").
 * On a Cloudflare check: one attempt to clear it (interactive when the page asked, silent for the crawler).
 */
async function discover(msg, sender, opts = {}) {
  work.discover++;
  try { return await discoverLists(msg, sender, opts); } finally { work.discover--; }
}
async function discoverLists(msg, sender, { interactive = true } = {}) {
  const reqs = (msg.requests || (msg.urls || []).map(url => ({ url, pages: msg.pages })))
    .filter(r => r && typeof r.url === "string" && siteOf(r.url)).slice(0, 8);
  const tabId = sender && sender.tab && sender.tab.id;
  const items = new Map(), errors = [];
  const load = (r, site) => {
    const pages = Math.max(1, Math.min(5, parseInt(r.pages, 10) || 1));
    const opts = { fetchImpl: proxyFetch, retries: 2, maxPages: pages };
    return site === "ao3" ? P.collectAo3List(r.url, opts) : P.collectFfnList(r.url, opts);
  };
  for (const [i, r] of reqs.entries()) {
    if (tabId != null) browser.tabs.sendMessage(tabId, { type: "scanProgress", key: "discover", page: i + 1, pages: reqs.length, found: items.size }).catch(() => {});
    const site = siteOf(r.url);
    try {
      let list;
      try {
        list = await load(r, site);
      } catch (e) {
        if (!e || e.kind !== "cloudflare" || !(await cloudflare.recover(site, r.url, { interactive }))) throw e;
        list = await load(r, site);
      }
      for (const it of list) {
        const key = `${it.site}:${it.sid}`, prev = items.get(key);
        items.set(key, prev ? { ...prev, seeds: [...prev.seeds, i] } : { ...it, seeds: [i] });
      }
    } catch (e) {
      errors.push({ url: r.url, site, error: (e && e.kind) || "error", message: String((e && e.message) || e) });
    }
  }
  return { items: [...items.values()], errors };
}

// ---------------------------------------------------------------- read before saving (previews)
const previewLanes = { ao3: Promise.resolve(), ffnet: Promise.resolve() };
let lastFfnPreview = 0;
const PREVIEW_META = ["url", "title", "author", "author_url", "summary", "fandoms", "rating", "language", "status",
                      "words", "chapters_total", "published", "updated", "tags"];

/**
 * Load a story for the reader without saving it: msg {site, sid, index (0-based chapter)} → the server's
 * preview state {chapter_count, cached}. AO3: the whole work (one page, like a download). FF.net: only the chapter
 * asked for – its page also has the metadata and all chapter titles. One request at a time per site, FF.net
 * pages at least 1.5 s apart (the reader preloads the next chapter). Errors: the kind ("login", "not_found",
 * "cloudflare", …) as the message.
 */
function preview(msg) {
  const site = msg && msg.site, sid = String((msg && msg.sid) || "");
  if (!Object.prototype.hasOwnProperty.call(previewLanes, site) || !/^\d+$/.test(sid)) throw new Error("bad_story");
  const idx = Math.max(0, parseInt(msg.index, 10) || 0);
  const run = previewLanes[site].then(() => loadPreview(site, sid, idx, msg.interactive !== false));
  previewLanes[site] = run.catch(() => {});
  return run;
}

async function loadPreview(site, sid, idx, interactive) {
  work.preview++;
  try {
    // loaded meanwhile (the reader asked twice, a second tab)?
    const have = await api("GET", `/api/previews/${site}/${sid}/chapters/${idx}`).then(() => true, () => false);
    if (have) return { cached: true };
    const opts = { fetchImpl: proxyFetch, retries: 2, labels: t.labels };
    const url = site === "ao3" ? `${P.AO3_ORIGIN}/works/${sid}?view_adult=true` : `${P.FFN_ORIGIN}/s/${sid}/${idx + 1}/`;
    const pick = m => Object.fromEntries(PREVIEW_META.filter(k => k in m).map(k => [k, m[k]]));
    const load = async () => {
      if (site === "ao3") {
        const st = await P.downloadAo3(sid, opts);
        return { ...pick(st), chapter_titles: st.chapters.map(c => c.title), chapter_count: st.chapters.length,
                 chapters: st.chapters.map((c, i) => ({ index: i, title: c.title, html: c.html })) };
      }
      const wait = lastFfnPreview + 1500 - Date.now();
      if (wait > 0) await P.sleep(wait);
      lastFfnPreview = Date.now();
      const doc = await P.fetchDoc(url, opts);
      const m = P.parseFfnMeta(doc, sid);
      const n = Math.min(idx, m._count - 1);
      return { ...pick(m), chapter_titles: m._titles, chapter_count: m._count,
               chapters: [{ index: n, title: m._titles[n] || "", html: P.ffnChapterHtml(doc) }] };
    };
    let data;
    try {
      data = await load();
    } catch (e) {
      if (!e || e.kind !== "cloudflare" || !(await cloudflare.recover(site, url, { interactive }))) throw e;
      data = await load();
    }
    return await api("PUT", `/api/previews/${site}/${sid}`, data, 60000);
  } catch (e) {
    throw new Error((e && e.kind) || String((e && e.message) || e));
  } finally {
    work.preview--;
  }
}

/** FF.net fandom of a saved story (msg.sid) → {name, url}: the address the FF.net search starts from. */
async function ffnFandom(msg) {
  const sid = String(msg.sid || "");
  if (!/^\d+$/.test(sid)) throw new Error("bad sid");
  const info = P.ffnStoryFandom(await P.fetchDoc(`${P.FFN_ORIGIN}/s/${sid}/1/`, { fetchImpl: proxyFetch, retries: 2 }));
  if (!info || !FFN_FANDOM_URL.test(info.url)) throw new Error("no fandom found");
  return info;
}

/** Filter choices of an FF.net fandom page (msg.url) → see P.parseFfnFilters. */
async function ffnFilters(msg) {
  let url = String(msg.url || "").trim();
  if (url && !url.endsWith("/")) url += "/";
  if (!FFN_FANDOM_URL.test(url)) throw new Error("not an FF.net fandom address");
  return { url, ...P.parseFfnFilters(await P.fetchDoc(url, { fetchImpl: proxyFetch, retries: 2 })) };
}

/** AO3's tag autocomplete (msg.kind: tag|fandom|character|relationship|freeform, msg.term) → ["name", …]. */
async function ao3Autocomplete(msg) {
  const kind = ["tag", "fandom", "character", "relationship", "freeform"].includes(msg.kind) ? msg.kind : "tag";
  const term = String(msg.term || "").trim().slice(0, 60);
  if (term.length < 2) return [];
  const r = await proxyFetch(`${P.AO3_ORIGIN}/autocomplete/${kind}.json?term=${encodeURIComponent(term)}`);
  if (!r.ok) return [];
  try {
    const data = JSON.parse(await r.text());
    return (Array.isArray(data) ? data : []).map(x => String((x && (x.name || x.id)) || "")).filter(Boolean).slice(0, 20);
  } catch { return []; }
}

/** Saved searches with "report new hits": the crawler checks one per run (lib/crawler.js). */
function notifySearch(search, n) {
  browser.notifications.create(`fs-search-${search.id}-${Date.now()}`, {
    type: "basic", iconUrl: ICON(), title: t("n.searchTitle", { n }), message: t("n.searchMsg", { name: search.name, n }),
  });
}

// ---------------------------------------------------------------- messages
const serverInfo = settings => ({ serverVersion: state.serverVersion, minServer: MIN_SERVER,
  serverOld: !!settings && !newerOrEqual(state.serverVersion, MIN_SERVER) });

/** Messages from content.js, pair.js (library) and the popup. Return value = answer (Promise). */
const MESSAGES = {
  /** Pairing – only from Fanshelf pages on this computer. */
  pair(msg, sender) {
    const from = sender.url ? new URL(sender.url).origin : "";
    if (!isLocal(from) && from !== state.remote) return false;   // only Fanshelf pages here or on the chosen server
    if (msg.server !== from) return false;
    if (msg.server === state.server && msg.token === state.token) return ping().then(Boolean);
    return pair(msg.server, msg.token);
  },
  /** Connection state for the button. */
  async status() {
    const settings = await ping();
    return { connected: !!settings, lang: state.lang, server: state.server, version: VERSION, ...serverInfo(settings) };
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
  ffnFandom,
  ffnFilters,
  ao3Autocomplete,
  preview,
  /** Reader → "load comments": all comments/reviews of a saved story (msg {id, site, sid}) to the server. */
  async comments(msg) {
    const id = parseInt(msg && msg.id, 10), sid = String((msg && msg.sid) || "");
    if (!id || !["ao3", "ffnet"].includes(msg.site) || !/^\d+$/.test(sid)) throw new Error("bad_story");
    const settings = await ping();
    work.comments++;
    try {
      return await crawler.loadComments({ id, site: msg.site, sid },
        { maxPages: (settings && settings.reception_max_pages) || 40, interactive: true });
    } catch (e) {
      throw new Error((e && e.kind) || String((e && e.message) || e));
    } finally {
      work.comments--;
    }
  },
  /** Everything for the popup in one call. */
  async popup() {
    const settings = await ping();
    const status = settings ? await api("GET", "/api/crawl/status").catch(() => null) : null;
    return { connected: !!settings, server: state.server, lang: state.lang, settings, status, ...serverInfo(settings),
             pendingPair: state.pendingPair ? { server: state.pendingPair.server } : null,
             ...crawler.status(), queue: queue.snapshot() };
  },
  crawlNow: () => (crawler.run({ manual: true }), true),
  /** From the "connect to a server" page (after the browser granted access to the address). */
  setRemote: msg => setRemote(msg.origin),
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

// ---------------------------------------------------------------- start
// In Chrome the background is a service worker: it is started for an event and stopped when idle. So the
// configuration is loaded on every start, listeners are registered right away (synchronously), and messages
// that arrive before the configuration is loaded wait for it.
let configLoaded = false;
const configReady = loadConfig().then(() => { configLoaded = true; }, e => { configLoaded = true; console.warn("[fanshelf] config", e); });

FanshelfMsg.listen((msg, sender) => {
  const handler = msg && Object.prototype.hasOwnProperty.call(MESSAGES, msg.type) && MESSAGES[msg.type];
  if (!handler) return undefined;                  // not for us → other listeners may answer
  // call synchronously once loaded (e.g. a job is in the queue right away)
  return configLoaded ? handler(msg, sender) : configReady.then(() => handler(msg, sender));
});

browser.alarms.onAlarm.addListener(a => {
  if (a.name === "crawl") configReady.then(() => { processWishlist(); crawler.run(); });
});
configReady.then(async () => {
  // create the alarm only if it doesn't exist: re-creating it on every service-worker start would postpone it
  const existing = browser.alarms.get ? await Promise.resolve(browser.alarms.get("crawl")).catch(() => null) : null;
  if (!existing) browser.alarms.create("crawl", { delayInMinutes: 1, periodInMinutes: TICK_MINUTES });
  queue.load();   // resume interrupted downloads (e.g. after a restart)
});

/**
 * Chrome stops an idle service worker after ~30 s. While downloads, a crawler run or a Discover search are
 * going on, a cheap extension call every 20 s keeps it alive (Firefox's background page doesn't need this).
 */
const work = { discover: 0, preview: 0, comments: 0 };
if (FanshelfEnv.isServiceWorker) {
  setInterval(() => {
    if (queue.busy() || crawler.status().running || work.discover > 0 || work.preview > 0 || work.comments > 0) browser.runtime.getPlatformInfo().catch(() => {});
  }, 20000);
}

// for tests
globalThis.__fanshelfBg = { state, crawl: o => crawler.run(o), pair, checkItem: crawler.checkItem, loadConfig, queue, proxyFetch, crawler,
                            processWishlist, setRemote,
                            cloudflare, configReady, work };
