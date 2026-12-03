"use strict";
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "..", "index.js"), "utf8");
const start = source.indexOf("const DASHBOARD_HTML = `");
if (start < 0) throw new Error("DASHBOARD_HTML template missing");
const bodyStart = source.indexOf("\n", start);
const end = source.indexOf("</body></html>`;", bodyStart);
if (end < 0) throw new Error("DASHBOARD_HTML template end missing");
const html = source.slice(bodyStart, end);
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
if (!scripts.length) throw new Error("No inline dashboard scripts found");
const desktopScript = scripts[scripts.length - 1][1];
try { new Function(desktopScript); }
catch (error) { console.error("FrozenRun desktop navigation script: " + error.message); process.exitCode = 1; }
if (!html.includes("fr-settings") || !html.includes("desktopReady")) throw new Error("Desktop navigation/settings script missing from dashboard");
for (const feature of ["fr-world-toggle", "fr-world-setting", "fr-sounds", "frozenrun.clickSounds", "/api/world3d", "fr-world-frame"]) { if (!html.includes(feature)) throw new Error("Desktop feature missing: " + feature); }
console.log("Dashboard inline scripts valid (" + scripts.length + ").");
