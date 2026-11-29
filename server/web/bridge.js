"use strict";
// Connection to the Fanshelf extension (through its content script pair.js, via window.postMessage).
// Without the extension available() stays false and call() fails after a timeout.
// Also: whenReady(), version(), atLeast(a, b) for version checks, item(work) for the queue, storyRef(text).
const Ext = (() => {
  let ready = false, seq = 0;
  const pending = new Map(), listeners = {};

  window.addEventListener("message", ev => {
    if (ev.source !== window || ev.origin !== location.origin || typeof ev.data !== "string") return;
    let d;
    try { d = JSON.parse(ev.data); } catch { return; }
    if (!d || d.source !== "fanshelf-ext") return;
    if (d.reply) {
      const p = pending.get(d.reply);
      if (p) { pending.delete(d.reply); clearTimeout(p.timer); d.error ? p.reject(new Error(d.error)) : p.resolve(d.res); }
      return;
    }
    if (d.push === "ready") ready = true;
    (listeners[d.push] || []).forEach(fn => { try { fn(d.data); } catch (e) { console.error(e); } });
  });

  function call(msg, timeout = 15000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error("timeout")); }, timeout);
      pending.set(id, { resolve, reject, timer });
      window.postMessage(JSON.stringify({ source: "fanshelf-app", id, msg }), location.origin);
    });
  }
  const on = (type, fn) => (listeners[type] = listeners[type] || []).push(fn);
  const available = () => ready || document.documentElement.dataset.fsExtension === "1";

  /** Wait for the extension: it announces itself shortly after the page loads. → Promise<boolean> */
  function whenReady(ms = 10000) {
    if (available()) return Promise.resolve(true);
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(available()), ms);
      on("ready", () => { clearTimeout(timer); resolve(true); });
    });
  }

  /** "a" ≥ "b" for versions "x.y.z" (missing parts count as 0). */
  function atLeast(a, b) {
    const x = String(a || "0").split(".").map(Number), y = String(b || "0").split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return true;
  }

  let versionPromise = null;
  /** Version of the connected extension (asked once per page) – or null (none, or too old to say). */
  function version() {
    if (!versionPromise) {
      versionPromise = whenReady().then(ok => (ok ? call({ type: "status" }, 10000).then(s => (s && s.version) || null, () => null) : null));
    }
    return versionPromise;
  }

  /** The fields of a work the download queue needs (from a list entry or preview). */
  const item = ({ site, sid, title, author, fandoms, chapters }) => ({ site, sid, title, author, fandoms, chapters });

  /** A story link or ID → {site, sid}: AO3 works/…, FF.net s/… (also m.fanfiction.net), "ao3:123", "ffn:123". */
  function storyRef(text) {
    const s = String(text || "").trim();
    let m = s.match(/archiveofourown\.org\/(?:collections\/[^/]+\/)?works\/(\d+)/i) || s.match(/^ao3[:\s#]*(\d+)$/i);
    if (m) return { site: "ao3", sid: m[1] };
    m = s.match(/fanfiction\.net\/s\/(\d+)/i) || s.match(/^(?:ffn|ff\.net|ffnet)[:\s#]*(\d+)$/i);
    if (m) return { site: "ffnet", sid: m[1] };
    return null;
  }

  return { call, on, available, whenReady, atLeast, version, item, storyRef };
})();
