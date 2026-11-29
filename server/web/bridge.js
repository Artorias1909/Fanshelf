"use strict";
// Connection to the Fanshelf extension (through its content script pair.js, via window.postMessage).
// Without the extension available() stays false and call() fails after a timeout.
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

  return { call, on, available };
})();
