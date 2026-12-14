"use strict";
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const server = read("index.js");
if (!server.includes('const HOST = "127.0.0.1"')) throw new Error("Desktop server must bind to loopback only");
for (const removed of ["PUBLIC_URL", "RENDER_EXTERNAL_URL", "/api/guest/status", 'url === "/gast"', 'setName("webseite")']) {
  if (server.includes(removed)) throw new Error("Legacy public hosting feature remains: " + removed);
}
for (const route of ['/terminal', '/chat', '/developer']) {
  if (!server.includes('url === "' + route + '"')) throw new Error("Missing desktop route: " + route);
}
for (const [file, required] of [
  ["desktop/ui/index.html", ["/terminal", "/developer", "settingsNav"]],
  ["desktop/ui/chat.html", ["lastChatSignature", "nearBottom", "/terminal", "/developer", "Nachricht senden", "Minecraft-Befehl gesendet"]],
  ["desktop/ui/developer.html", ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "MC_HOST", "saveBotConfig", "/terminal"]],
  ["desktop/ui/terminal.html", ["LIVE BOT-KONSOLE", "/api/minecraft/command", "/api/minecraft/start", "/api/minecraft/stop", "/api/status", "command", "success"]]
]) {
  const html = read(file);
  if (file === "desktop/ui/index.html" && /guestMode|guest-banner|guestBanner|\/api\/guest/.test(html)) {
    throw new Error("Legacy public guest UI remains");
  }
  for (const token of required) if (!html.includes(token)) throw new Error(file + " is missing " + token);
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const [i, match] of scripts.entries()) {
    if (!match[1].trim()) continue;
    try { new Function(match[1]); }
    catch (error) { throw new Error(file + " inline script " + (i + 1) + ": " + error.message); }
  }
}
const desktopMain = read("desktop/main.cjs");
const allowlist = desktopMain.match(/const BOT_CONFIG_KEYS = \[([\s\S]*?)\];/);
if (!allowlist) throw new Error("Encrypted desktop config allowlist missing");
for (const key of ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_GUILD_ID", "MC_HOST", "MC_PORT", "MC_USERNAME"]) {
  if (!allowlist[1].includes('"' + key + '"')) throw new Error("Encrypted config key missing: " + key);
}
const preload = read("desktop/preload.cjs");
for (const api of ["openView", "getBotConfigStatus", "saveBotConfig", "restartApp"]) {
  if (!preload.includes(api)) throw new Error("Secure preload API missing: " + api);
}
const mainProcess = read("desktop/main.cjs");
if (!mainProcess.includes("validateBotConfigInput") || !mainProcess.includes("clearKeys")) throw new Error("Main process must validate and clear stored configuration fields");
if (!mainProcess.includes("VIEW_WINDOW_ROUTES") || !mainProcess.includes("frozenrun:window:open")) throw new Error("Each sidebar section must have an independent desktop window");
if (!server.includes("commandOutput: commandOutput")) throw new Error("Minecraft command output must be returned to the console API");
const dashboardScript = read("index.js");
if (!dashboardScript.includes("move(events,'events')")) throw new Error("System events must have a dedicated sidebar view");
if (!dashboardScript.includes("deferReply({ ephemeral: true })")) throw new Error("Long-running Discord commands must defer their reply");
if (!dashboardScript.includes("deferUpdate()")) throw new Error("Dashboard buttons must acknowledge component interactions before awaiting Minecraft");
const packageJson = JSON.parse(read("package.json"));
if (packageJson.version !== "3.1.2") throw new Error("Auto-update release version must be newer than the current 3.1.1 build");
if (packageJson.build.publish?.[0]?.provider !== "github" || !packageJson.build.publish?.[0]?.repo) throw new Error("GitHub update provider configuration missing");
console.log("FrozenRun desktop routes, independent windows, secure config validation, command output, Discord acknowledgements and updater configuration valid.");
