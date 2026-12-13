"use strict";
// Runs on http://127.0.0.1/* and http://localhost/*.
// 1. Recognizes the Fanshelf library and connects the extension automatically (server URL + token).
// 2. Bridge between app and extension: show/control the queue, load authors' work lists, import, discover.
(function () {
  const app = document.querySelector('meta[name="fs-app"]');
  const token = document.querySelector('meta[name="fs-token"]');
  if (!app || app.content !== "fanshelf" || !token || !token.content) return;

  // only these commands may the app send to the extension
  const ALLOWED = new Set(["queueState", "enqueue", "queueRemove", "queueRetry", "queueClear", "queueCancel", "queueStop", "queueBlock", "queueUnblock", "queueClearAll",
                           "authorWorks", "importSource", "discover", "status",
                           "ffnFandom", "ffnFilters", "ao3Autocomplete", "preview"]);
  const toPage = payload => window.postMessage(JSON.stringify({ source: "fanshelf-ext", ...payload }), location.origin);

  window.addEventListener("message", async ev => {
    if (ev.source !== window || ev.origin !== location.origin || typeof ev.data !== "string") return;
    let d;
    try { d = JSON.parse(ev.data); } catch { return; }
    if (!d || d.source !== "fanshelf-app" || !ALLOWED.has(d.msg && d.msg.type)) return;
    try {
      const res = await FanshelfMsg.send(d.msg);
      toPage({ reply: d.id, res });
    } catch (e) {
      toPage({ reply: d.id, error: String((e && e.message) || e) });
    }
  });

  // pass live messages from the background on to the app
  FanshelfMsg.listen(msg => {
    if (msg && (msg.type === "queue" || msg.type === "lang" || msg.type === "scanProgress")) toPage({ push: msg.type, data: msg });
    return undefined;
  });

  FanshelfMsg.send({ type: "pair", server: location.origin, token: token.content })
    .then(ok => {
      if (!ok) return;
      document.documentElement.dataset.fsExtension = "1";
      document.dispatchEvent(new CustomEvent("fanshelf-extension"));
      toPage({ push: "ready" });
    })
    .catch(() => {});
})();
