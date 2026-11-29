/* Fanshelf – applies theme, design and effects before the first paint (loaded in <head>, no defer).
 * The CSP forbids inline scripts, so this tiny file avoids a flash of the wrong design.
 * common.js owns these settings afterwards (FS.setTheme / FS.setDesign / FS.setEffects). */
(function () {
  "use strict";
  const root = document.documentElement;
  const read = (key, allowed, fallback) => {
    try { const v = localStorage.getItem(key); return allowed.includes(v) ? v : fallback; } catch { return fallback; }
  };
  root.dataset.theme = read("fs-theme", ["light", "sepia", "dark"], "light");
  root.dataset.design = read("fs-design", ["classic", "arcane", "starlight"], "classic");
  root.dataset.effects = read("fs-effects", ["on", "off"], "on");
})();
