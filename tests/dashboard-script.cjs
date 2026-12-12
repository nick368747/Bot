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
for (const [i, match] of scripts.entries()) {
  const scriptBody = match[1].trim();
  if (!scriptBody) continue;
  try { new Function(scriptBody); }
  catch (error) { throw new Error("Dashboard inline script " + (i + 1) + ": " + error.message); }
}
if (!html.includes("fr-settings") || !html.includes("desktopReady")) throw new Error("Desktop navigation/settings script missing from dashboard");

for (const feature of ["fr-config-form", "DISCORD_TOKEN", "DISCORD_CLIENT_ID", "MC_HOST", "DISCORD_GUILD_ID", "fr-terminal-output", "Befehlszeile", "lastChatSignature", "lastEventSignature"]) {
  if (!html.includes(feature)) throw new Error("FrozenRun desktop feature missing: " + feature);
}
const desktopMain = fs.readFileSync(path.join(__dirname, "..", "desktop", "main.cjs"), "utf8");
const configAllowlist = desktopMain.match(/const BOT_CONFIG_KEYS = \[([\s\S]*?)\];/);
if (!configAllowlist) throw new Error("Desktop encrypted config allowlist is missing.");
for (const key of ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_GUILD_ID", "MC_HOST", "MC_PORT", "MC_USERNAME"]) {
  if (!configAllowlist[1].includes('"' + key + '"')) throw new Error("Encrypted config key missing: " + key);
}
const preload = fs.readFileSync(path.join(__dirname, "..", "desktop", "preload.cjs"), "utf8");
for (const api of ["getBotConfigStatus", "saveBotConfig", "restartApp"]) {
  if (!preload.includes(api)) throw new Error("Secure desktop bridge method missing: " + api);
}

console.log("Dashboard and desktop UI scripts valid (" + scripts.length + ").");

const desktopHtml = fs.readFileSync(path.join(__dirname, "..", "desktop", "ui", "index.html"), "utf8");
const desktopScripts = [...desktopHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
if (!desktopScripts.length) throw new Error("Desktop UI scripts missing");
for (const [i, match] of desktopScripts.entries()) {
  try { new Function(match[1]); }
  catch (error) { throw new Error("Desktop UI script " + (i + 1) + ": " + error.message); }
}
for (const feature of ["settingsPanel", "settingsNav", "themeSetting", "densitySetting", "soundSetting", "world3dToggle"]) {
  if (!desktopHtml.includes(feature)) throw new Error("Desktop UI feature missing: " + feature);
}

