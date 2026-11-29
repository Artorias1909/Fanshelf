// Runs all tests one after the other (npm test). Works without a Unix shell, so also on Windows.
const { spawnSync } = require("child_process");
const path = require("path");
const { SERVER_DIR } = require("./env");

const tests = ["test_parsers.js", "test_crawler.js", "test_cloudflare.js", "test_e2e.js"].map(f => path.join(__dirname, f))
  .concat(path.join(SERVER_DIR, "tests", "test_authors.js"));
for (const file of tests) {
  const r = spawnSync(process.execPath, [file], { stdio: "inherit" });
  if (r.status !== 0) {
    console.error(`✗ ${path.basename(file)} failed (exit ${r.status})`);
    process.exit(r.status || 1);
  }
}
