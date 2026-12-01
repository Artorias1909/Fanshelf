"use strict";
// Login page (network mode): password → session cookie → back to where you wanted to go.
(() => {
  applyI18n();
  const $ = id => document.getElementById(id);
  if (document.querySelector('meta[name="fs-nopassword"]').content === "1") {
    $("login-form").hidden = true;
    $("login-nopw").hidden = false;
    return;
  }
  const next = new URLSearchParams(location.search).get("next") || "/";
  $("login-form").addEventListener("submit", async e => {
    e.preventDefault();
    $("login-err").hidden = true;
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({ password: $("pw").value }) });
    if (r.ok) return void location.replace(next.startsWith("/") && !next.startsWith("//") ? next : "/");
    const data = await r.json().catch(() => ({}));
    $("login-err").textContent = t("login.err." + (data.code || "x")) !== "login.err." + (data.code || "x")
      ? t("login.err." + data.code) : (data.error || `HTTP ${r.status}`);
    $("login-err").hidden = false;
    $("pw").select();
  });
})();
