"use strict";
/**
 * Fanshelf – the same code in Firefox and Chrome.
 *
 * - `browser.*`: Firefox has it; Chrome only has `chrome.*` (with Promises in Manifest V3) → alias.
 * - Messages: Firefox lets an onMessage listener return a Promise as the answer, Chrome doesn't (the answer has
 *   to go through `sendResponse`, and the listener returns `true`). `FanshelfMsg.listen(handler)` works in
 *   both: handler(msg, sender) → value | Promise | undefined (= "not for me", other listeners may answer).
 *   Errors travel as `{__fanshelfError: "…"}` and are thrown again by `FanshelfMsg.send` / `sendTab`.
 * Loaded first everywhere: background (page or service worker), content scripts, popup.
 */
(function (g) {
  if (typeof g.browser === "undefined" && typeof g.chrome !== "undefined") g.browser = g.chrome;
  const ERR = "__fanshelfError";
  const errText = e => String((e && e.message) || e);

  function listen(handler) {
    g.browser.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      let res;
      try {
        res = handler(msg, sender);
      } catch (e) {
        sendResponse({ [ERR]: errText(e) });
        return false;
      }
      if (res === undefined) return false;
      Promise.resolve(res).then(v => sendResponse(v === undefined ? null : v), e => sendResponse({ [ERR]: errText(e) }));
      return true;                    // the answer comes asynchronously
    });
  }

  const unwrap = v => {
    if (v && typeof v === "object" && Object.prototype.hasOwnProperty.call(v, ERR)) throw new Error(v[ERR]);
    return v;
  };
  const send = msg => Promise.resolve(g.browser.runtime.sendMessage(msg)).then(unwrap);
  const sendTab = (tabId, msg) => Promise.resolve(g.browser.tabs.sendMessage(tabId, msg)).then(unwrap);

  /** Running as a Chrome service worker (no DOM, may be stopped when idle)? */
  const isServiceWorker = typeof g.document === "undefined" && typeof g.importScripts === "function";

  g.FanshelfMsg = { listen, send, sendTab, unwrap, ERR };
  g.FanshelfEnv = { isServiceWorker, isChrome: typeof g.chrome !== "undefined" && !!(g.chrome.runtime && g.chrome.runtime.id) && typeof g.browser.runtime.getBrowserInfo !== "function" };
})(globalThis);
