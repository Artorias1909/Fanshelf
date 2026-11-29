"use strict";
/**
 * Fanshelf – Cloudflare recovery (runs in the background script).
 *
 * Cloudflare is NOT bypassed. The same happens as you would do by hand: the page is loaded in a real
 * Firefox tab, Firefox solves the check like on any normal visit, and the new clearance cookie then
 * applies to all requests to the site.
 *
 * `recover(site, url)`:
 *   1. Open the affected page in its own background tab (the user's open tabs are never touched –
 *      otherwise e.g. the reading position would be lost).
 *   2. Wait until the tab has loaded and no longer shows a challenge page (title "Just a moment…" or
 *      similar), then check with a real fetch through this tab whether the site is reachable again.
 *   3. If the check doesn't resolve by itself (Cloudflare wants a click), the user gets a
 *      notification; clicking it brings the tab to the front. Waiting continues.
 *   4. Finally the tab is closed – unless the user brought it to the front.
 *
 * Concurrent requests for the same site share one recovery.
 */
(function (global) {
  const P = global.FanshelfParsers;
  /** Titles of the Cloudflare challenge page (several languages). */
  const CHALLENGE_TITLE = /just a moment|nur einen moment|un instant|un momento|attention required|einen moment/i;
  const DEFAULTS = {
    pollMs: 2000,           // how often to look
    autoMs: 45000,          // how long Firefox may solve the check alone before the user is asked
    userMs: 5 * 60000,      // how long to wait for the user in total
  };

  /**
   * @param {object} deps
   * @param {object} deps.tabs            browser.tabs
   * @param {object} [deps.windows]       browser.windows (to focus)
   * @param {object} [deps.notifications] browser.notifications
   * @param {() => Function} deps.getT    current translation function
   * @param {string} [deps.iconUrl]
   * @param {object} [deps.timing]        override timings (tests)
   */
  function create({ tabs, windows, notifications, getT, iconUrl, timing = {} }) {
    const T = { ...DEFAULTS, ...timing };
    const inflight = {};                  // site → running recovery (Promise)
    const waitingTabs = new Map();        // notification ID → tab ID

    /** Is the site reachable again through this tab? (a real fetch with the tab's cookies) */
    async function reachable(tabId, url) {
      try {
        const r = await tabs.sendMessage(tabId, { type: "proxyFetch", url });
        return !!r && r.status === 200 && !P.isCloudflare(403, r.body);
      } catch { return false; }       // content script not there yet (page loading) → try again later
    }

    /** "Please confirm" notification; a click brings the tab to the front (see focus). */
    function askUser(site, tabId) {
      if (!notifications) return null;
      const t = getT();
      const id = `fs-cf-${tabId}`;
      waitingTabs.set(id, tabId);
      notifications.create(id, { type: "basic", iconUrl, title: t("n.cfTitle", { site: P.SITE_NAMES[site] || site }),
        message: t("n.cfMsg") }).catch(() => {});
      return id;
    }

    /** Click on the notification: bring tab and window to the front. @returns {boolean} it was ours */
    function focus(notificationId) {
      const tabId = waitingTabs.get(notificationId);
      if (tabId == null) return false;
      tabs.update(tabId, { active: true }).then(tab => windows && tab && windows.update(tab.windowId, { focused: true })).catch(() => {});
      return true;
    }

    async function run(site, url, { onState = () => {}, interactive = true }) {
      const started = Date.now();
      let tab, noteId = null, userSawTab = false;
      try {
        tab = await tabs.create({ url, active: false });
        onState({ phase: "auto" });
        for (;;) {
          await P.sleep(T.pollMs);
          let cur;
          try { cur = await tabs.get(tab.id); } catch { tab = null; return false; }   // tab closed by the user
          if (cur.active) userSawTab = true;
          const passed = cur.status === "complete" && !CHALLENGE_TITLE.test(cur.title || "");
          if (passed && await reachable(tab.id, url)) return true;
          const waited = Date.now() - started;
          if (!noteId && waited > T.autoMs) {
            if (!interactive) return false;
            noteId = askUser(site, tab.id);
            onState({ phase: "user" });
          }
          if (waited > T.autoMs + T.userMs) return false;
        }
      } catch (e) {
        console.warn("[fanshelf] Cloudflare-Wiederherstellung fehlgeschlagen", e);
        return false;
      } finally {
        if (noteId) { waitingTabs.delete(noteId); notifications.clear(noteId).catch(() => {}); }
        // close the tab – unless the user is looking at it right now (then it belongs to them)
        if (tab) {
          const cur = await tabs.get(tab.id).catch(() => null);
          if (cur && !(userSawTab && cur.active)) await tabs.remove(tab.id).catch(() => {});
        }
      }
    }

    /**
     * Restore access to a site.
     * @param {"ao3"|"ffnet"} site
     * @param {string} url  the page that was just blocked (opened and fetched to check)
     * @param {{onState?: (s:{phase:"auto"|"user"}) => void, interactive?: boolean}} [opts]
     *   interactive=false: don't ask the user (background crawler), give up after `autoMs`
     * @returns {Promise<boolean>} true = site reachable again
     */
    function recover(site, url, opts = {}) {
      if (!inflight[site]) {
        inflight[site] = run(site, url, opts).finally(() => { delete inflight[site]; });
      } else if (opts.onState) {
        opts.onState({ phase: "auto" });
      }
      return inflight[site];
    }

    return { recover, focus, busy: site => !!inflight[site] };
  }

  global.FanshelfCloudflare = { create, CHALLENGE_TITLE, DEFAULTS };
})(globalThis);
