// Runs all tests one after the other (npm test). Works without a Unix shell, so also on Windows.
const { spawnSync } = require("child_process");
const path = require("path");
const { SERVER_DIR } = require("./env");

// [file, extra environment]: the parser tests run twice – with jsdom (like Firefox) and with linkedom (the
// DOM the Chrome build bundles for its service worker)
const tests = [["test_parsers.js"], ["test_parsers.js", { FANSHELF_DOM: "linkedom" }], ["test_reception.js"], ["test_reception.js", { FANSHELF_DOM: "linkedom" }], ["test_crawler.js"], ["test_cloudflare.js"],
               ["test_e2e.js"], ["test_chrome.js"]].map(([f, env]) => [path.join(__dirname, f), env])
  .concat([[path.join(SERVER_DIR, "tests", "test_authors.js")]]);
for (const [file, env] of tests) {
  const r = spawnSync(process.execPath, [file], { stdio: "inherit", env: { ...process.env, ...(env || {}) } });
  if (r.status !== 0) {
    console.error(`✗ ${path.basename(file)} failed (exit ${r.status})`);
    process.exit(r.status || 1);
  }
}
