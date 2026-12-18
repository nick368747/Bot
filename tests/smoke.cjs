"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const port = 18000 + (process.pid % 1000);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "frozenrun-smoke-"));
const password = "ci-smoke-password";
const remoteToken = "ci-remote-token-with-enough-entropy-1234567890";
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["index.js"], {
  cwd: process.cwd(),
  env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", WEB_PASSWORD: password,
    DATA_DIR: temp, MC_PROFILES_FOLDER: path.join(temp, "minecraft"), REMOTE_API_TOKEN: remoteToken,
    DISCORD_TOKEN: "", DISCORD_CLIENT_ID: "", DISCORD_GUILD_ID: "" },
  stdio: ["ignore", "pipe", "pipe"]
});
let logs = "";
child.stdout.on("data", chunk => { logs += chunk.toString(); });
child.stderr.on("data", chunk => { logs += chunk.toString(); });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function request(url, options) { return fetch(base + url, options); }
async function run() {
  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) throw new Error("Server exited early: " + logs);
      try { const r = await request("/login"); if (r.status < 500) { ready = true; break; } } catch {}
      await sleep(250);
    }
    assert.equal(ready, true, "HTTP server starts and serves login");
    assert.match(logs, /Webserver läuft auf http:\/\/127\.0\.0\.1:/, "server binds only to loopback");
    const guestPage = await request("/gast");
    assert.equal(guestPage.status, 404, "public guest page is removed");
    const unauth = await request("/api/status");
    assert.equal(unauth.status, 401, "dashboard API rejects unauthenticated access");
    const remoteNoToken = await request("/api/remote/status", { headers: { "x-forwarded-proto": "https" } });
    assert.equal(remoteNoToken.status, 401, "remote API rejects a missing bearer token");
    const remoteNoHttps = await request("/api/remote/status", { headers: { authorization: "Bearer " + remoteToken } });
    assert.equal(remoteNoHttps.status, 400, "remote API rejects requests without HTTPS forwarding");
    const remoteStatusResponse = await request("/api/remote/status", {
      headers: { authorization: "Bearer " + remoteToken, "x-forwarded-proto": "https" }
    });
    assert.equal(remoteStatusResponse.status, 200, "remote API accepts the configured bearer token over HTTPS");
    const remoteStatus = await remoteStatusResponse.json();
    assert.equal(typeof remoteStatus.online, "boolean", "remote status contains Minecraft state");
    assert.ok(!JSON.stringify(remoteStatus).includes("userCode"), "remote status does not expose Microsoft device codes");
    assert.ok(!JSON.stringify(remoteStatus).includes("verificationUri"), "remote status does not expose Microsoft verification details");
    const remoteMetricsResponse = await request("/api/remote/metrics", {
      headers: { authorization: "Bearer " + remoteToken, "x-forwarded-proto": "https" }
    });
    assert.equal(remoteMetricsResponse.status, 200, "remote metrics endpoint accepts a valid HTTPS bearer request");
    const remoteMetrics = await remoteMetricsResponse.json();
    assert.equal(typeof remoteMetrics.cpu.cores, "number", "remote metrics contain CPU core count");
    assert.equal(typeof remoteMetrics.memory.systemTotalBytes, "number", "remote metrics contain total system memory");
    const remoteUnknown = await request("/api/remote/not-allowed", {
      method: "POST",
      headers: { authorization: "Bearer " + remoteToken, "x-forwarded-proto": "https", "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(remoteUnknown.status, 404, "remote API rejects routes outside the allowlist");
    for (const route of ["/api/minecraft/start", "/api/minecraft/stop", "/api/minecraft/reconnect",
      "/api/minecraft/home", "/api/minecraft/run", "/api/minecraft/stoprun", "/api/minecraft/auth",
      "/api/minecraft/chat", "/api/minecraft/pay", "/api/minecraft/command", "/api/discord/test", "/api/world3d", "/api/ui-settings", "/api/system/metrics"]) {
      const protectedResponse = await request(route, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal(protectedResponse.status, 401, route + " rejects unauthenticated requests");
    }
    const guestStatus = await request("/api/guest/status");
    assert.equal(guestStatus.status, 404, "public guest status endpoint is removed");
    const guestDiscord = await request("/api/guest/discord/status");
    assert.equal(guestDiscord.status, 404, "public guest Discord endpoint is removed");
    const login = await request("/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
    assert.equal(login.status, 200, "valid login succeeds");
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    assert.match(cookie, /^frozenrun_session=/, "login creates session cookie");
    const authHeaders = { cookie };
    const remotePageResponse = await request("/remote-access", { headers: authHeaders });
    assert.equal(remotePageResponse.status, 200, "authenticated desktop session can open remote access setup");
    const remotePageHtml = await remotePageResponse.text();
    const remoteCsp = remotePageResponse.headers.get("content-security-policy") || "";
    const nonceMatch = remoteCsp.match(/script-src 'nonce-([^']+)'/);
    assert.ok(nonceMatch, "remote access response sends a nonce-based script policy");
    assert.ok(remotePageHtml.includes('<script nonce="' + nonceMatch[1] + '">'), "remote access HTML script uses the response CSP nonce");
    assert.ok(remoteCsp.includes("require-trusted-types-for 'script'"), "remote access CSP requires Trusted Types for script sinks");
    assert.ok(remoteCsp.includes("trusted-types 'none'"), "remote access CSP does not allow page-defined Trusted Types policies");
    const secondRemotePageResponse = await request("/remote-access", { headers: authHeaders });
    const secondRemoteCsp = secondRemotePageResponse.headers.get("content-security-policy") || "";
    const secondNonceMatch = secondRemoteCsp.match(/script-src 'nonce-([^']+)'/);
    assert.ok(secondNonceMatch && secondNonceMatch[1] !== nonceMatch[1], "each remote access response uses a fresh CSP nonce");
    const metricsResponse = await request("/api/system/metrics", { headers: authHeaders });
    assert.equal(metricsResponse.status, 200, "authenticated system metrics endpoint works");
    const metrics = await metricsResponse.json();
    assert.equal(typeof metrics.cpu.cores, "number", "metrics include CPU core count");
    assert.equal(typeof metrics.memory.systemTotalBytes, "number", "metrics include host memory");
    assert.equal(typeof metrics.memory.processRssBytes, "number", "metrics include FrozenRun process memory");
    assert.equal(metrics.temperature.available, false, "unsupported CPU temperature is reported honestly");
    const uiSettingsResponse = await request("/api/ui-settings", { headers: authHeaders });
    assert.equal(uiSettingsResponse.status, 200, "authenticated UI settings endpoint works");
    const defaultUiSettings = await uiSettingsResponse.json();
    assert.equal(defaultUiSettings.settings.theme, "dark", "dark mode is the default");
    assert.equal(defaultUiSettings.settings.clickSounds, true, "click sounds are enabled by default");
    const saveUiSettings = await request("/api/ui-settings", { method: "POST", headers: { ...authHeaders, origin: base, "content-type": "application/json" }, body: JSON.stringify({ theme: "light", density: "compact", clickSounds: false }) });
    assert.equal(saveUiSettings.status, 200, "UI settings can be saved");
    const savedUiSettings = await (await request("/api/ui-settings", { headers: authHeaders })).json();
    assert.deepEqual(savedUiSettings.settings, { theme: "light", density: "compact", clickSounds: false }, "UI settings persist in the local data directory");
    const status = await request("/api/status", { headers: authHeaders });
    assert.equal(status.status, 200, "authenticated status endpoint works");
    const statusData = await status.json();
    assert.equal(typeof statusData.online, "boolean", "status contains online flag");
    const view = await request("/api/view", { headers: authHeaders });
    assert.equal(view.status, 200, "3D status endpoint works");
    assert.equal((await view.json()).enabled, false, "3D is disabled by default");
    const toggleOn = await request("/api/world3d", { method: "POST", headers: { ...authHeaders, origin: base, "content-type": "application/json" }, body: JSON.stringify({ enabled: true }) });
    assert.equal(toggleOn.status, 200, "3D can be enabled");
    assert.equal((await toggleOn.json()).enabled, true);
    const worldPage = await request("/world", { headers: authHeaders, redirect: "manual" });
    assert.ok([200, 302].includes(worldPage.status), "world route responds while enabled");
    const toggleOff = await request("/api/world3d", { method: "POST", headers: { ...authHeaders, origin: base, "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
    assert.equal(toggleOff.status, 200, "3D can be disabled");
    assert.equal((await toggleOff.json()).enabled, false);
    const discord = await request("/api/discord/status", { headers: authHeaders });
    assert.equal(discord.status, 200, "Discord status endpoint responds without configured Discord");
    assert.equal((await discord.json()).connected, false, "Discord reports disconnected when no token is configured");
    const chatPage = await request("/chat", { headers: authHeaders });
    assert.equal(chatPage.status, 200, "chat page serves for authenticated session");
    const dashboard = await request("/", { headers: authHeaders });
    assert.equal(dashboard.status, 200, "dashboard HTML serves");
    const html = await dashboard.text();
    assert.ok(html.includes("System-Ereignisse"), "dashboard retains system events");
    assert.ok(html.includes("settingsPanel"), "desktop dashboard contains settings page");
    assert.ok(html.includes("settingsNav"), "desktop dashboard contains sidebar settings navigation");
    assert.ok(html.includes("soundSetting"), "desktop dashboard contains click sound control");
    assert.ok(html.includes("world3dToggle"), "desktop dashboard contains 3D on/off control");
    for (const link of ['href="/chat"', 'href="/terminal"', 'href="/developer"', 'href="/world"', 'href="/remote-access"']) {
      assert.ok(html.includes(link), "desktop sidebar exposes " + link);
    }
    for (const control of ['id="accentSetting"', 'id="sidebarWidthSetting"', 'id="fontScaleSetting"', 'id="radiusSetting"']) {
      assert.ok(html.includes(control), "desktop appearance settings expose " + control);
    }
    assert.ok(html.includes("🌍 3D-Welt") && html.includes("📱 Android-Fernzugriff"), "desktop sidebar exposes every standalone window");

    assert.ok(!html.includes("Letzte Discord-/Systemmeldungen"), "duplicate Discord feed is removed");
    assert.ok(!html.includes('id="discordFeed"'), "obsolete duplicate feed element is removed");
    for (let i = 0; i < 7; i++) {
      const badKey = await request("/api/remote/status", {
        headers: { authorization: "Bearer invalid-remote-key", "x-forwarded-proto": "https" }
      });
      assert.equal(badKey.status, 401, "remote authentication failure is rejected");
    }
    const limitedRemote = await request("/api/remote/status", {
      headers: { authorization: "Bearer another-invalid-remote-key", "x-forwarded-proto": "https" }
    });
    assert.equal(limitedRemote.status, 429, "repeated remote authentication failures are rate-limited");
    console.log("FrozenRun smoke tests passed: startup, local and remote authentication, HTTPS enforcement, protected APIs, metrics, UI settings, 3D toggle, Discord status, dashboard HTML.");
  } finally {
    child.kill("SIGTERM");
    await sleep(300);
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
