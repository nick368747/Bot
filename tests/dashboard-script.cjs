"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const server = read("index.js");
const dashboardSecurityUi = read("desktop/ui/index.html");
const terminalUi = read("desktop/ui/terminal.html");
if (/\.innerHTML\s*=/.test(terminalUi) || !terminalUi.includes("box.replaceChildren()") || !terminalUi.includes("message.textContent=String(event.message??\"\")")) {
  throw new Error("Terminal event output must use safe DOM text nodes, not an HTML parser");
}
if (/\.innerHTML\s*=/.test(dashboardSecurityUi)) {
  throw new Error("Desktop dashboard must not parse dynamic event or Discord data as HTML");
}
for (const token of ["list.replaceChildren()", "message.textContent=String(event.message??\"\")", "container.replaceChildren()", "title.textContent=labels[key]||String(channel.label||\"Discord-Kanal\")", "button.dataset.discordTest=key"]) {
  if (!dashboardSecurityUi.includes(token)) throw new Error("Safe dashboard DOM rendering is missing: " + token);
}
if (!server.includes('const HOST = "127.0.0.1"')) throw new Error("Desktop server must bind to loopback only");
for (const removed of ["PUBLIC_URL", "RENDER_EXTERNAL_URL", "/api/guest/status", 'url === "/gast"', 'setName("webseite")']) {
  if (server.includes(removed)) throw new Error("Legacy public hosting feature remains: " + removed);
}
for (const route of ['/terminal', '/chat', '/developer', '/remote-access']) {
  if (!server.includes('url === "' + route + '"')) throw new Error("Missing desktop route: " + route);
}
if (!server.includes("const windowLinks=[['/chat','▤ Minecraft-Chat'],['/terminal','⌁ Bot-Terminal'],['/developer','⌘ Zugangsdaten'],['/world','🌍 3D-Welt'],['/remote-access','📱 Android-Fernzugriff']]")) {
  throw new Error("Desktop sidebar must expose every standalone window");
}
for (const token of ["fr-accent","fr-sidebar-width","fr-font-scale","fr-radius","frozenrun.accent","frozenrun.sidebarWidth","frozenrun.fontScale","frozenrun.radius","matchMedia('(prefers-color-scheme: light)')"]) {
  if (!server.includes(token)) throw new Error("Customizable desktop appearance is missing: " + token);
}
for (const [file, required] of [
  ["desktop/ui/index.html", ["/terminal", "/developer", "/world", "/remote-access", "settingsNav", "eventSearch", "eventTypeFilter", "applyEventFilters", "metricsPollTimer", "startMetricsPolling", "accentSetting", "sidebarWidthSetting", "fontScaleSetting", "radiusSetting"]],
  ["desktop/ui/chat.html", ["lastChatSignature", "wasNearBottom", "/terminal", "/developer", "/world", "/remote-access", "fr-global-nav"]],
  ["desktop/ui/developer.html", ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "MC_HOST", "saveBotConfig", "/terminal", "/world", "/remote-access", "fr-global-nav"]],
  ["desktop/ui/terminal.html", ["LIVE BOT-KONSOLE", "/api/minecraft/command", "/api/minecraft/start", "/api/minecraft/stop", "/api/status", "/world", "/remote-access", "fr-global-nav"]],
  ["desktop/ui/world.html", ["3D Weltansicht", "/api/view", "/remote-access", "fr-global-nav"]],
  ["desktop/ui/remote-access.html", ["getRemoteAccessInfo", "/world", "/chat", "fr-global-nav", "aria-current"]]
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
if (!desktopMain.includes("app.requestSingleInstanceLock()") || !desktopMain.includes('app.on("second-instance"')) {
  throw new Error("Desktop must enforce a single running instance and focus it on a second launch");
}
const trayIconMatch = desktopMain.match(/const TRAY_ICON_PNG_BASE64 = "([^"]+)";/);
if (!trayIconMatch || !Buffer.from(trayIconMatch[1], "base64").subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
  throw new Error("Windows tray icon must be a valid embedded PNG, not an unsupported SVG");
}
if (!desktopMain.includes("nativeImage.createFromBuffer")) {
  throw new Error("Windows tray icon must be loaded from a PNG buffer");
}
const allowlist = desktopMain.match(/const BOT_CONFIG_KEYS = \[([\s\S]*?)\];/);
if (!allowlist) throw new Error("Encrypted desktop config allowlist missing");
for (const key of ["DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_GUILD_ID", "MC_HOST", "MC_PORT", "MC_USERNAME"]) {
  if (!allowlist[1].includes('"' + key + '"')) throw new Error("Encrypted config key missing: " + key);
}
const hasAndroidBuild = fs.existsSync(path.join(root, "android/app/build.gradle.kts"));
const hasAndroidWorkflow = fs.existsSync(path.join(root, ".github/workflows/android.yml"));
if (hasAndroidBuild !== hasAndroidWorkflow) {
  throw new Error("Android build source and workflow must either both be present or both be absent");
}
if (hasAndroidBuild) {
const androidBuild = read("android/app/build.gradle.kts");
const androidWorkflow = read(".github/workflows/android.yml");
if (!androidBuild.includes('providers.gradleProperty("versionCode").orElse("1").get().toInt()') ||
    !androidWorkflow.includes('-PversionCode=${{ github.run_number }}')) {
  throw new Error("Android CI builds must use a monotonically increasing versionCode");
}

for (const token of [
  'val releaseSigningConfigured',
  'create("release")',
  'signingConfig = signingConfigs.getByName("release")',
  'ANDROID_KEYSTORE_PATH',
  'ANDROID_KEYSTORE_PASSWORD',
  'ANDROID_KEY_ALIAS',
  'ANDROID_KEY_PASSWORD'
]) {
  if (!androidBuild.includes(token)) throw new Error("Android release signing configuration missing: " + token);
}
for (const token of [
  'ANDROID_KEYSTORE_BASE64',
  'assembleRelease',
  'apksigner',
  'FrozenRun-Remote-Android-${{ steps.release_version.outputs.version }}.apk',
  'retention-days: 30'
]) {
  if (!androidWorkflow.includes(token)) throw new Error("Signed Android release workflow missing: " + token);
}
}

const preload = read("desktop/preload.cjs");
for (const api of ["getBotConfigStatus", "saveBotConfig", "restartApp"]) {
  if (!preload.includes(api)) throw new Error("Secure preload API missing: " + api);
}

const chatUi = read("desktop/ui/chat.html");
if (!chatUi.includes(".app { display: contents; }") || !chatUi.includes("grid-template-columns: 220px minmax(0, 1fr)")) {
  throw new Error("Chat desktop layout must expose header and main as grid items");
}
if (!chatUi.includes('const command = value.startsWith("/") ? value : "/" + value;') || !chatUi.includes('{ message: command }')) {
  throw new Error("Chat input must automatically prefix commands with / and preserve an existing slash");
}

if (/\.innerHTML\s*=/.test(chatUi) || !chatUi.includes("document.createTextNode(segment.text)")) {
  throw new Error("Minecraft chat must render untrusted server text through DOM text nodes, not an HTML parser");
}
const formatterStart = chatUi.indexOf("function formatMinecraftText(value) {");
const formatterEnd = chatUi.indexOf("\n\nfunction render(data) {", formatterStart);
if (formatterStart < 0 || formatterEnd < 0) throw new Error("Minecraft text formatter is missing");
const formatterSource = chatUi.slice(formatterStart, formatterEnd);
const formatMinecraftText = new Function(formatterSource + "; return formatMinecraftText;")();
assert.deepEqual(formatMinecraftText("hello"), [{
  text: "hello", color: null, bold: false, italic: false, under: false, strike: false
}], "plain Minecraft chat text stays plain");
assert.deepEqual(formatMinecraftText("§c<script>alert(1)</script>§l!"), [
  { text: "<script>alert(1)</script>", color: "#FF5555", bold: false, italic: false, under: false, strike: false },
  { text: "!", color: "#FF5555", bold: true, italic: false, under: false, strike: false }
], "Minecraft formatting codes only produce allowlisted style metadata; HTML-looking text remains text");

if (!chatUi.includes('let lastChatSignature = null;')) {
  throw new Error("Chat must render the empty state on first load");
}
const lengthGuardIndex = chatUi.indexOf('if (command.length > 256)');
const busyLockIndex = chatUi.indexOf('busy = true;');
if (lengthGuardIndex < 0 || busyLockIndex < 0 || lengthGuardIndex > busyLockIndex) {
  throw new Error("Invalid chat commands must be rejected before locking the send controls");
}
if (!server.includes('if (message.startsWith("/")) await sendCommand(message);')) {
  throw new Error("Server must route slash-prefixed chat input through the Minecraft command handler");
}
if (!server.includes('const v=raw.startsWith(\'/\')?raw:\'/\'+raw;') || !server.includes("Befehl ist zu lang (max. 256 Zeichen).")) {
  throw new Error("Dashboard chat input must prefix commands once and reject overlong commands");
}
for (const route of ["/api/remote/status", "/api/remote/metrics", "/api/remote/start", "/api/remote/stop", "/api/remote/reconnect", "/api/remote/chat"]) {
  if (!server.includes(route)) throw new Error("Missing Android remote API route: " + route);
}
if (!server.includes("function requireRemoteToken") || !server.includes("if (!isSecureRequest(req))")) {
  throw new Error("Android remote API must require a bearer key over HTTPS");
}
if (!server.includes("function remotePublicStatus()") || !server.includes('status.events = status.events.filter(event => event.type !== "auth")')) {
  throw new Error("Android status must redact Microsoft authentication events");
}
if (!server.includes("function remoteLoginRateLimited(req)")) {
  throw new Error("Android bearer authentication must have its own rate limit");
}
if (!server.includes('const REMOTE_API_TOKEN = process.env.REMOTE_API_TOKEN || "";')) {
  throw new Error("Android remote API key must be explicitly configured");
}
if (!desktopMain.includes("loadOrCreateRemoteAccessToken") || !desktopMain.includes("safeStorage.encryptString(token)")) {
  throw new Error("Android remote key must be persisted with OS-backed encryption");
}
if (!desktopMain.includes('console.error("Android-Fernzugriff deaktiviert:"')) {
  throw new Error("Failure to access Windows secure storage must not block desktop startup");
}
if (!preload.includes("getRemoteAccessInfo")) throw new Error("Desktop remote pairing info bridge missing");
if (!preload.includes("rotateRemoteAccessToken") || !desktopMain.includes("remote-access:rotate-token")) throw new Error("Remote access key rotation is not wired");
if (!read("desktop/ui/remote-access.html").includes("getRemoteAccessInfo")) {
  throw new Error("Desktop remote access setup page missing");
}

const remotePage = read("desktop/ui/remote-access.html");
if (!remotePage.includes('<script nonce="__FROZENRUN_CSP_NONCE__">')) {
  throw new Error("Remote access inline script must require a per-response CSP nonce");
}
if (!server.includes('const nonce = crypto.randomBytes(18).toString("base64")') ||
    !server.includes('"Content-Security-Policy"') ||
    !server.includes("script-src 'nonce-")) {
  throw new Error("Remote access page must send a nonce-based Content Security Policy");
}
const dashboardUi = read("desktop/ui/index.html");
if (server.includes("authLink').href=d.auth.verificationUri") ||
    server.includes("authLink').href=result.auth.verificationUri") ||
    dashboardUi.includes("authLink.href=a.verificationUri")) {
  throw new Error("Microsoft verification links must use a fixed HTTPS destination, not a server-provided URL");
}

if (!desktopMain.includes("function isTrustedRemoteAccessIpc(event)") ||
    !desktopMain.includes('url.pathname === "/remote-access"') ||
    !desktopMain.includes("frame !== event.sender.mainFrame") ||
    !desktopMain.includes('remote-access:get-info", event => { if (!isTrustedRemoteAccessIpc(event))') ||
    !desktopMain.includes('remote-access:rotate-token", event => { if (!isTrustedRemoteAccessIpc(event))')) {
  throw new Error("Remote access token IPC must be limited to the top-level pairing page");
}

if (!server.includes('if (type !== "auth") void sendDiscordLog(message, type);')) {
  throw new Error("Microsoft authentication events must never be forwarded to Discord");
}
if (!server.includes('addEvent("Microsoft-Anmeldung wartet auf Bestätigung.", "auth");')) {
  throw new Error("Microsoft device codes must not be written into general event messages");
}

console.log("FrozenRun desktop routes, secure config bridge, auth-log isolation, and all desktop UI scripts valid.");
