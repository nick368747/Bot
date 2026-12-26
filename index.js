const http = require("http");
const os = require("node:os");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { SerialQueue } = require("./lib/serial-queue.cjs");
const bedrock = require("bedrock-protocol");
const { Authflow, Titles } = require("prismarine-auth");
const prismarineChunk = require("prismarine-chunk");
const prismarineRegistry = require("prismarine-registry");
const { Vec3 } = require("vec3");
const { Client: DiscordClient, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder, PermissionFlagsBits, ActivityType, ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require("discord.js");
const cpuSnapshot = () => os.cpus().map(cpu => ({ ...cpu.times }));
let previousCpuSnapshot = cpuSnapshot();
let cpuMetrics = { percent: null, cores: previousCpuSnapshot.length, sampledAt: new Date().toISOString() };
function refreshCpuMetrics() {
  const next = cpuSnapshot();
  let idle = 0;
  let total = 0;
  for (let i = 0; i < Math.min(previousCpuSnapshot.length, next.length); i++) {
    const before = previousCpuSnapshot[i];
    const after = next[i];
    const deltaIdle = Math.max(0, after.idle - before.idle);
    const deltaTotal = Object.keys(after).reduce((sum, key) => sum + Math.max(0, after[key] - before[key]), 0);
    idle += deltaIdle;
    total += deltaTotal;
  }
  previousCpuSnapshot = next;
  cpuMetrics = {
    percent: total > 0 ? Math.round((1 - idle / total) * 1000) / 10 : null,
    cores: next.length,
    sampledAt: new Date().toISOString()
  };
}
const cpuMetricsTimer = setInterval(refreshCpuMetrics, 1000);
cpuMetricsTimer.unref();

// ============================================================
// FrozenRun – lokale Desktop-Steuerung mit optionaler Discord-Anbindung
// ============================================================
const APP_VERSION = String(process.env.APP_VERSION || require("./package.json").version).trim().slice(0, 32);
const PORT = Number(process.env.PORT || 10000);
const HOST = String(process.env.HOST || "127.0.0.1").trim() || "127.0.0.1";
const REMOTE_API_ALLOW_HTTP = process.env.REMOTE_API_ALLOW_HTTP === "true";
const WEB_PASSWORD = process.env.WEB_PASSWORD || "";
const REMOTE_API_TOKEN = process.env.REMOTE_API_TOKEN || "";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MC_PROFILES_FOLDER =
process.env.MC_PROFILES_FOLDER || path.join(process.cwd(), ".minecraft");
const RESET_MINECRAFT_LOGIN = process.env.RESET_MINECRAFT_LOGIN === "true";
const MC_HOST = process.env.MC_HOST || "blockbande.de";
const MC_PORT = Number(process.env.MC_PORT || 19132);
const MC_USERNAME = process.env.MC_USERNAME || "LiveSinger9275";
const MC_UUID = "00000000-0000-0000-0009-01f2e0eb93a6";
const MONEY_TARGET = process.env.MONEY_TARGET || "!FrozenBoar16433";
const TPA_PLAYER_NAME = process.env.TPA_PLAYER_NAME || "!FrozenBoar16433";
const MC_AUTH_FLOW = process.env.MC_AUTH_FLOW || "live";
const MC_AUTH_TITLE = Titles.MinecraftNintendoSwitch;
const MC_AUTH_DEVICE = process.env.MC_AUTH_DEVICE || "Nintendo";
if (!WEB_PASSWORD) {
console.error("FEHLER: WEB_PASSWORD ist nicht gesetzt.");
console.error("FrozenRun muss über die lokale Desktop-App gestartet werden.");
process.exit(1);
}
// ============================================================
// Microsoft-Login-Reset
// ============================================================
if (RESET_MINECRAFT_LOGIN) {
try {
fs.rmSync(MC_PROFILES_FOLDER, { recursive: true, force: true });
console.log("Minecraft-Login wurde zurückgesetzt.");
} catch (err) {
console.error("Fehler beim Zurücksetzen des Minecraft-Logins:", err.message);
}
}
try {
fs.mkdirSync(MC_PROFILES_FOLDER, { recursive: true });
} catch (err) {
console.error("Minecraft-Profilordner konnte nicht erstellt werden:", err.message);
process.exit(1);
}
// ============================================================
// Status
// ============================================================
let mcBot = null;
let mcOnline = false;
let manuellGestoppt = true;
let minecraftStartzeit = null;
let minecraftUuid = null;
let playerEntityId = 0;
let reconnectTimer = null;
let minecraftConnectTimeout = null;
let connecting = false;
let connectionGeneration = 0;
let aktuelleKoordinaten = { x: 0, y: 0, z: 0 };
let aktuelleRotation = { yaw: 0, pitch: 0, headYaw: 0 };
let aktuellesGeld = 0;
let laufenAktiv = false;
let laufenTimer = null;
let laufenRichtungsTimer = null;
let laufenRichtung = 0;
let authInfo = null;
let minecraftAuthflow = null;
let minecraftAuthReady = false;
let minecraftAuthPromise = null;
let letzterFehler = null;
const chatLog = [];
const eventLog = [];
const uptimeHistoryFile = path.join(process.env.DATA_DIR || __dirname, "frozenrun-uptime.json");
let uptimeSessions = [];
let activeUptimeStartedAt = null;
try {
  const saved = JSON.parse(fs.readFileSync(uptimeHistoryFile, "utf8"));
  if (Array.isArray(saved)) uptimeSessions = saved.filter(x => Number.isFinite(x.start) && (x.end === null || Number.isFinite(x.end)));
} catch {}
function saveUptimeHistory() {
  try { fs.writeFileSync(uptimeHistoryFile, JSON.stringify(uptimeSessions.slice(-5000)), "utf8"); }
  catch (err) { console.error("Uptime-Verlauf konnte nicht gespeichert werden:", err?.message || err); }
}
function beginUptimeSession() {
  if (activeUptimeStartedAt !== null) return;
  activeUptimeStartedAt = Date.now();
  uptimeSessions.push({ start: activeUptimeStartedAt, end: null });
  saveUptimeHistory();
}
function endUptimeSession() {
  if (activeUptimeStartedAt === null) return;
  const current = uptimeSessions.findLast(x => x.start === activeUptimeStartedAt && x.end === null);
  if (current) current.end = Date.now();
  activeUptimeStartedAt = null;
  saveUptimeHistory();
}
function uptimeOverview() {
  const now = Date.now();
  const periods = { week: 7 * 86400000, month: 30 * 86400000, year: 365 * 86400000 };
  const result = {};
  for (const [key, duration] of Object.entries(periods)) {
    const from = now - duration;
    let onlineMs = 0;
    for (const session of uptimeSessions) {
      const start = Math.max(from, session.start);
      const end = Math.min(now, session.end ?? now);
      if (end > start) onlineMs += end - start;
    }
    result[key] = { onlineMs, onlineSeconds: Math.floor(onlineMs / 1000), percentage: Math.min(100, onlineMs / duration * 100) };
  }
  return result;
}
function formatDurationLong(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const days = Math.floor(s / 86400), hours = Math.floor((s % 86400) / 3600), minutes = Math.floor((s % 3600) / 60);
  return days ? days + " T. " + hours + " Std. " : hours + " Std. " + minutes + " Min.";
}

// Discord ist optional: Ohne DISCORD_TOKEN bleibt die lokale App verfügbar.
const DISCORD_TOKEN = String(process.env.DISCORD_TOKEN || "").trim();
const DISCORD_CLIENT_ID = String(process.env.DISCORD_CLIENT_ID || "").trim();
const DISCORD_GUILD_ID = String(process.env.DISCORD_GUILD_ID || "").trim();
// Drei getrennte Discord-Kanäle: Minecraft-Chat, Control-Center und sämtliche Meldungen.
const DISCORD_CHAT_CHANNEL_ID = String(process.env.DISCORD_CHAT_CHANNEL_ID || "").trim();
const DISCORD_LOG_CHANNEL_ID = String(process.env.DISCORD_LOG_CHANNEL_ID || "").trim();
const DISCORD_DASHBOARD_CHANNEL_ID = String(process.env.DISCORD_DASHBOARD_CHANNEL_ID || "").trim();
const DISCORD_ALLOWED_USER_IDS = new Set(String(process.env.DISCORD_ALLOWED_USER_IDS || "").split(",").map(v => v.trim()).filter(Boolean));
const DISCORD_ALLOWED_ROLE_IDS = new Set(String(process.env.DISCORD_ALLOWED_ROLE_IDS || "").split(",").map(v => v.trim()).filter(Boolean));
let discordClient = null;
let discordReady = false;
let discordLastStatus = "";
let discordStatusTimer = null;
let discordChatRelayLastAt = 0;
let discordDashboardMessage = null;
let discordUptimeMessage = null;
let discordPersistentSignature = "";
// 3D ist standardmäßig ausgeschaltet und kann im Dashboard aktiviert werden.
const world3DSettingsFile = path.join(process.env.DATA_DIR || __dirname, "frozenrun-world3d.json");
const uiSettingsFile = path.join(process.env.DATA_DIR || __dirname, "frozenrun-ui-settings.json");
function readUiSettings() {
  const defaults = { theme: "dark", density: "comfortable", clickSounds: true };
  try {
    const saved = JSON.parse(fs.readFileSync(uiSettingsFile, "utf8"));
    return {
      theme: ["dark", "light", "system"].includes(saved.theme) ? saved.theme : defaults.theme,
      density: ["comfortable", "compact"].includes(saved.density) ? saved.density : defaults.density,
      clickSounds: typeof saved.clickSounds === "boolean" ? saved.clickSounds : defaults.clickSounds
    };
  } catch { return defaults; }
}
let world3DEnabled = false;
try { world3DEnabled = JSON.parse(fs.readFileSync(world3DSettingsFile, "utf8")).enabled === true; } catch {}
// Tatsächliche Bedrock-Welt für die Bildschirm-Ansicht.
// Die Browser-Ansicht verwendet daraus die echten Blockpositionen statt einer Demo-Welt.
const worldChunks = new Map();
const worldSurfaces = new Map();
let worldChunkClass = null;
let worldRegistry = null;
let worldParserVersion = null;
let worldParserError = null;
let worldParserNoticeSent = false;
let worldParserDisabled = false;
let lastStartGamePacket = null;
let worldMinY = -64;
let worldHeight = 384;
const WORLD_PARSER_CANDIDATES = [
  String(process.env.BEDROCK_WORLD_VERSION || "").trim(),
  "bedrock_1.21.130",
  "bedrock_1.21.0"
].filter(Boolean).map(v => v.startsWith("bedrock_") ? v : "bedrock_" + v);
function worldChunkKey(x, z) { return String(x) + "," + String(z); }
function ensureWorldParser() {
  if (worldChunkClass && worldRegistry && !worldParserDisabled) return true;
  if (worldParserDisabled) return false;
  const errors = [];
  for (const version of [...new Set(WORLD_PARSER_CANDIDATES)]) {
    try {
      const registry = prismarineRegistry(version);
      const ChunkClass = prismarineChunk(registry);
      worldRegistry = registry;
      worldChunkClass = ChunkClass;
      worldParserVersion = version;
      worldParserError = null;
      addEvent("3D-Weltparser geladen: " + version + ".", "success");
      return true;
    } catch (err) {
      errors.push(version + ": " + (err?.message || String(err)));
    }
  }
  worldParserError = errors.join(" | ") || "Kein passender Bedrock-Chunkparser gefunden.";
  if (!worldParserNoticeSent) {
    addEvent("3D-Weltansicht nicht verfügbar: " + worldParserError, "warning");
    worldParserNoticeSent = true;
  }
  return false;
}
function worldColor(name) {
  const n = String(name || "").toLowerCase();
  if (n.includes("water")) return "#3f7fc1";
  if (n.includes("grass") || n.includes("moss") || n.includes("leaves") || n.includes("sapling")) return "#6fa34f";
  if (n.includes("sand") || n.includes("sandstone")) return "#d8c17a";
  if (n.includes("dirt") || n.includes("wood") || n.includes("log") || n.includes("planks")) return "#795548";
  if (n.includes("stone") || n.includes("deepslate") || n.includes("cobble") || n.includes("ore")) return "#777b82";
  if (n.includes("snow") || n.includes("ice")) return "#c8e5f4";
  return "#8a8f98";
}
function rebuildWorldSurface(chunkX, chunkZ, chunk) {
  const result = [];
  const minY = Number.isFinite(chunk.minY) ? chunk.minY : -64;
  const maxY = Number.isFinite(chunk.maxY) ? chunk.maxY : 320;
  // Nur die oberste sichtbare Blockschicht jedes X/Z-Punkts übertragen.
  for (let z = 0; z < 16; z++) {
    for (let x = 0; x < 16; x++) {
      for (let y = maxY - 1; y >= minY; y--) {
        let block;
        try { block = chunk.getBlock({ x, y, z }); } catch { continue; }
        if (!block || !block.name || block.name === "air" || block.name === "cave_air" || block.name === "void_air") continue;
        result.push({ x: chunkX * 16 + x, y, z: chunkZ * 16 + z, color: worldColor(block.name), name: block.name });
        break;
      }
    }
  }
  worldSurfaces.set(worldChunkKey(chunkX, chunkZ), result);
}
function getOrCreateWorldChunk(x, z) {
  const key = worldChunkKey(x, z);
  let chunk = worldChunks.get(key);
  if (!chunk) {
    chunk = new worldChunkClass({ x, z, minY: worldMinY, worldHeight });
    worldChunks.set(key, chunk);
  }
  return chunk;
}
function pruneWorldChunks() {
  const centerX = Math.floor((Number(aktuelleKoordinaten.x) || 0) / 16);
  const centerZ = Math.floor((Number(aktuelleKoordinaten.z) || 0) / 16);
  const keepRadius = 3;
  for (const key of worldChunks.keys()) {
    const [x, z] = key.split(",").map(Number);
    if (Math.abs(x - centerX) > keepRadius || Math.abs(z - centerZ) > keepRadius) {
      worldChunks.delete(key);
      worldSurfaces.delete(key);
    }
  }
}
function loadWorldStartGame(packet) {
  if (!packet || !ensureWorldParser()) return false;
  lastStartGamePacket = packet;
  const minY = Number(packet.world_minimum_y ?? packet.minimum_y);
  const height = Number(packet.world_height);
  if (Number.isFinite(minY)) worldMinY = minY;
  if (Number.isFinite(height) && height > 0 && height <= 1024) worldHeight = height;
  try {
    if (typeof worldRegistry.handleStartGame !== "function") {
      throw new Error("Diese prismarine-registry-Version unterstützt handleStartGame nicht.");
    }
    // Bedrock 1.21.60+ liefert die Item-Palette separat (packet_item_registry).
    // prismarine-registry erwartet weiterhin packet.itemstates. Für die 3D-Blockpalette
    // reicht hier ein leeres Array; handleStartGame baut anschließend die Block-Runtime-IDs.
    const registryPacket = Array.isArray(packet.itemstates) ? packet : { ...packet, itemstates: [] };
    worldRegistry.handleStartGame(registryPacket);
    worldParserError = null;
    return true;
  } catch (err) {
    worldParserError = err?.message || String(err);
    return false;
  }
}
async function decodeLevelChunk(packet) {
  if (!world3DEnabled || !ensureWorldParser() || !packet || !Buffer.isBuffer(packet.payload)) return;
  const count = Number(packet.sub_chunk_count);
  if (!Number.isInteger(count) || count < 0) {
    worldParserError = "Der Server verwendet SubChunk-Polling (sub_chunk_count=" + count + "); dieses Abrufverfahren ist noch nicht implementiert.";
    if (!worldParserNoticeSent) {
      addEvent("3D-Welt: " + worldParserError, "warning");
      worldParserNoticeSent = true;
    }
    return;
  }
  if (packet.cache_enabled) {
    worldParserError = "Der Server sendet gecachte Chunks; der Client-Blob-Cache ist noch nicht implementiert.";
    if (!worldParserNoticeSent) {
      addEvent("3D-Welt: " + worldParserError, "warning");
      worldParserNoticeSent = true;
    }
    return;
  }
  try {
    const x = Number(packet.x);
    const z = Number(packet.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) throw new Error("Chunk enthält ungültige Koordinaten.");
    const chunk = getOrCreateWorldChunk(x, z);
    await chunk.networkDecodeNoCache(packet.payload, count);
    if (!world3DEnabled) return;
    rebuildWorldSurface(x, z, chunk);
    pruneWorldChunks();
    worldParserError = null;
  } catch (err) {
    worldParserError = err?.message || String(err);
    addEvent("3D-LevelChunk konnte nicht decodiert werden: " + worldParserError, "warning");
  }
}
async function decodeSubChunk(packet) {
  if (!world3DEnabled || !ensureWorldParser() || !packet || packet.cache_enabled) return;
  const origin = packet.origin || {};
  const entries = Array.isArray(packet.entries) ? packet.entries : [];
  const changedChunks = new Map();
  for (const entry of entries) {
    if (Number(entry.result) !== 1 || !Buffer.isBuffer(entry.payload)) continue;
    const blockX = Number(origin.x || 0) + Number(entry.dx || 0) * 16;
    const blockZ = Number(origin.z || 0) + Number(entry.dz || 0) * 16;
    const chunkX = Math.floor(blockX / 16);
    const chunkZ = Math.floor(blockZ / 16);
    const sectionY = Math.floor((Number(origin.y || 0) / 16)) + Number(entry.dy || 0);
    try {
      const chunk = getOrCreateWorldChunk(chunkX, chunkZ);
      await chunk.networkDecodeSubChunkNoCache(sectionY, entry.payload);
      if (!world3DEnabled) return;
      changedChunks.set(worldChunkKey(chunkX, chunkZ), { x: chunkX, z: chunkZ, chunk });
    } catch (err) {
      worldParserError = err?.message || String(err);
      addEvent("3D-SubChunk konnte nicht decodiert werden: " + worldParserError, "warning");
    }
  }
  // Ein Chunk kann mehrere vertikale SubChunks enthalten: Oberfläche nur einmal neu berechnen.
  for (const { x, z, chunk } of changedChunks.values()) rebuildWorldSurface(x, z, chunk);
  if (changedChunks.size) pruneWorldChunks();
}
function resetWorldState() {
  worldChunks.clear();
  worldSurfaces.clear();
  worldParserNoticeSent = false;
  worldParserError = null;
}
function getWorldView() {
  const p = aktuelleKoordinaten;
  const centerX = Math.floor(Number(p.x) / 16);
  const centerZ = Math.floor(Number(p.z) / 16);
  const blocks = [];
  const radius = 2;
  for (let cx = centerX - radius; cx <= centerX + radius; cx++) {
    for (let cz = centerZ - radius; cz <= centerZ + radius; cz++) {
      const part = worldSurfaces.get(worldChunkKey(cx, cz));
      if (part) blocks.push(...part);
    }
  }
  return {
    parser: worldParserVersion,
    parserError: worldParserError,
    chunks: worldSurfaces.size,
    blocks
  };
}

const sessions = new Map();
const loginAttempts = new Map();
const remoteLoginAttempts = new Map();
// ============================================================
// Hilfsfunktionen
// ============================================================
function nowIso() {
return new Date().toISOString();
}
function addEvent(message, type = "info") {
const entry = { time: nowIso(), message: String(message), type };
eventLog.push(entry);
while (eventLog.length > 150) eventLog.shift();
console.log(`[${type.toUpperCase()}] ${message}`);
// Microsoft device-login events are local-only; never forward authentication material to Discord.
if (type !== "auth") void sendDiscordLog(message, type);
}
function stripMinecraftFormatting(value) {
return String(value ?? "").replace(/§./gu, "").replace(/§/gu, "");
}
function addChat(source, message, type = "chat") {
const entry = {
time: nowIso(),
source: String(source || ""),
message: String(message || ""),
type
};
chatLog.push(entry);
while (chatLog.length > 200) chatLog.shift();
// Minecraft-Serverchat bleibt im Web-Dashboard und wird nicht nach Discord gespiegelt.
}
function formatLiveUptime() {
if (!minecraftStartzeit) return "00:00:00";
const seconds = Math.max(0, Math.floor((Date.now() - minecraftStartzeit) / 1000));
const h = Math.floor(seconds / 3600);
const m = Math.floor((seconds % 3600) / 60);
const s = seconds % 60;
return [h, m, s].map(v => String(v).padStart(2, "0")).join(":");
}
function formatGeld(value) {
const number = Number(value);
if (!Number.isFinite(number)) return "0 $";
return `${Math.floor(number).toLocaleString("de-DE")} $`;
}
function formatKoordinaten() {
const { x, y, z } = aktuelleKoordinaten;
return `${Math.round(Number(x) || 0)}, ${Math.round(Number(y) || 0)}, ${Math.round(Number(z) || 0)}`;
}
function sanitizeChatMessage(value) {
return String(value || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
}
function json(res, status, data) {
const body = JSON.stringify(data);
res.writeHead(status, {
"Content-Type": "application/json; charset=utf-8",
"Cache-Control": "no-store",
"X-Content-Type-Options": "nosniff",
"Referrer-Policy": "same-origin",
"X-Frame-Options": "DENY",
"Permissions-Policy": "camera=(), microphone=(), geolocation=()"
});
res.end(body);
}
function html(res, status, body) {
res.writeHead(status, {
"Content-Type": "text/html; charset=utf-8",
"Cache-Control": "no-store",
"X-Content-Type-Options": "nosniff",
"Referrer-Policy": "same-origin",
"X-Frame-Options": "DENY",
"Permissions-Policy": "camera=(), microphone=(), geolocation=()"
});
res.end(body);
}
function isSecureRequest(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  return forwardedProto === "https" || Boolean(req.socket && req.socket.encrypted);
}

function getCookies(req) {
const result = {};
const raw = req.headers.cookie || "";
for (const part of raw.split(";")) {
const index = part.indexOf("=");
if (index === -1) continue;
const key = part.slice(0, index).trim();
const value = part.slice(index + 1).trim();
try { result[key] = decodeURIComponent(value); } catch { result[key] = value; }
}
return result;
}
function getSession(req) {
const token = getCookies(req).frozenrun_session;
if (!token) return null;
const session = sessions.get(token);
if (!session) return null;
if (Date.now() - session.createdAt > SESSION_TTL_MS) {
sessions.delete(token);
return null;
}
return session;
}
function requireSession(req, res) {
const session = getSession(req);
if (!session) {
json(res, 401, { ok: false, error: "Nicht angemeldet." });
return null;
}
return session;
}
function remoteLoginRateLimited(req) {
  const ip = String(req.socket.remoteAddress || "local");
  const current = remoteLoginAttempts.get(ip) || { count: 0, since: Date.now() };
  if (Date.now() - current.since > 60_000) {
    current.count = 0;
    current.since = Date.now();
  }
  current.count += 1;
  remoteLoginAttempts.set(ip, current);
  if (remoteLoginAttempts.size > 10000) {
    for (const [key, item] of remoteLoginAttempts) {
      if (Date.now() - item.since > 10 * 60_000) remoteLoginAttempts.delete(key);
      if (remoteLoginAttempts.size <= 9000) break;
    }
  }
  return current.count > 8;
}
function loginRateLimited(req) {
const ip = String(req.socket.remoteAddress || "local");
const current = loginAttempts.get(ip) || { count: 0, since: Date.now() };
if (Date.now() - current.since > 60_000) {
current.count = 0;
current.since = Date.now();
}
current.count += 1;
loginAttempts.set(ip, current);
if (loginAttempts.size > 10000) {
  for (const [key, item] of loginAttempts) {
    if (Date.now() - item.since > 10 * 60_000) loginAttempts.delete(key);
    if (loginAttempts.size <= 9000) break;
  }
}
return current.count > 8;
}
async function readJson(req) {
return new Promise((resolve, reject) => {
let data = "";
let size = 0;
req.on("data", chunk => {
size += chunk.length;
if (size > 64 * 1024) {
reject(new Error("Request zu groß."));
req.destroy();
return;
}
data += chunk;
});
req.on("end", () => {
if (!data) return resolve({});
try {
resolve(JSON.parse(data));
} catch {
reject(new Error("Ungültiges JSON."));
}
});
req.on("error", reject);
});
}
function constantTimeEqual(a, b) {
const left = Buffer.from(String(a));
const right = Buffer.from(String(b));
if (left.length !== right.length) return false;
return crypto.timingSafeEqual(left, right);
}
function requireRemoteToken(req, res) {
  if (!REMOTE_API_TOKEN) {
    json(res, 503, { ok: false, error: "Fernzugriff ist auf diesem PC nicht eingerichtet." });
    return false;
  }
  if (!isSecureRequest(req) && !REMOTE_API_ALLOW_HTTP) {
    json(res, 400, { ok: false, error: "Fernzugriff erfordert HTTPS. Für ein abgeschottetes Heimnetz kann REMOTE_API_ALLOW_HTTP=true gesetzt werden." });
    return false;
  }
  const authorization = String(req.headers.authorization || "");
  const supplied = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!constantTimeEqual(supplied, REMOTE_API_TOKEN)) {
    if (remoteLoginRateLimited(req)) {
      json(res, 429, { ok: false, error: "Zu viele Fernzugriffsversuche. Warte eine Minute." });
    } else {
      json(res, 401, { ok: false, error: "Ungültiger Fernzugriffsschlüssel." });
    }
    return false;
  }
  return true;
}
function remoteAuthInfo() {
  if (!authInfo) return { status: "not_started", method: "Microsoft / Xbox" };
  return {
    status: authInfo.status || "unknown",
    method: authInfo.method || "Microsoft / Xbox",
    verificationUri: authInfo.verificationUri || null,
    userCode: authInfo.userCode || null,
    expiresIn: authInfo.expiresIn || null,
    receivedAt: authInfo.receivedAt || null,
    verifiedAt: authInfo.verifiedAt || null,
    error: authInfo.error || null
  };
}
function remotePublicStatus() {
  const status = publicStatus();
  // Microsoft device codes and verification URLs must never leave the desktop UI.
  status.auth = status.auth ? {
    status: status.auth.status || "unknown",
    method: status.auth.method || "Microsoft / Xbox",
    verifiedAt: status.auth.verifiedAt || null,
    expiresIn: status.auth.expiresIn || null,
    receivedAt: status.auth.receivedAt || null
  } : null;
  // The local auth event contains the one-time Microsoft device code.
  status.events = status.events.filter(event => event.type !== "auth");
  return status;
}
function publicStatus() {
return {
ok: true,
online: mcOnline,
discordConnected: Boolean(discordReady && discordClient?.user),
discordBot: discordClient?.user?.tag || null,
starting: connecting,
stopped: manuellGestoppt,
username: MC_USERNAME,
host: MC_HOST,
port: MC_PORT,
uptime: formatLiveUptime(),
money: aktuellesGeld,
moneyFormatted: formatGeld(aktuellesGeld),
coordinates: { ...aktuelleKoordinaten },
coordinatesFormatted: formatKoordinaten(),
uptimeOverview: uptimeOverview(),
rotation: { ...aktuelleRotation },
running: laufenAktiv,
auth: authInfo,
error: letzterFehler,
chat: chatLog.slice(-100),
events: eventLog.slice(-60)
};
}
// ============================================================
// Geld
// ============================================================
function geldAusOutputLesen(text) {
if (!text) return null;
const clean = String(text).replace(/\u00a0/g, " ");
const match = clean.match(/Dein\s+Kontostand\s*:\s*([\d.,]+)/i);
if (!match) return null;
let value = match[1].replace(/\s/g, "").replace(/[^\d.,-]/g, "");
if (!value) return null;
if (value.includes(".") && value.includes(",")) {
const dot = value.lastIndexOf(".");
const comma = value.lastIndexOf(",");
value = comma > dot ? value.replace(/\./g, "").replace(",", ".") : value.replace(/,/g, "");
} else if (value.includes(",")) {
const after = value.split(",").pop();
value = after.length <= 2 ? value.replace(/\./g, "").replace(",", ".") : value.replace(/,/g, "");
} else if (value.includes(".")) {
const after = value.split(".").pop();
if (after.length > 2) value = value.replace(/\./g, "");
}
const number = Number(value);
return Number.isFinite(number) ? Math.floor(number) : null;
}
function normalizeMoney(value) {
let text = String(value ?? "").trim().replace(/\s/g, "");
if (!text) return null;
text = text.replace(/\./g, "").replace(",", ".");
const number = Number(text);
if (!Number.isFinite(number) || number <= 0 || number > 1_000_000_000) return null;
return number;
}
// ============================================================
// Minecraft-Kommandos – serialisiert, damit Antworten nicht vermischt werden
// ============================================================
const commandQueue = new SerialQueue(40);
function minecraftCommandDirect(command) {
return new Promise((resolve, reject) => {
if (!mcBot || !mcOnline) return reject(new Error("Minecraft ist offline."));
if (!minecraftUuid) return reject(new Error("Minecraft-UUID ist noch nicht verfügbar."));
const requestId = crypto.randomUUID();
let done = false;
const finish = (fn, value) => {
if (done) return;
done = true;
clearTimeout(timeout);
mcBot.removeListener("command_output", listener);
fn(value);
};
function listener(packet) {
if (!packet || done) return;
if (packet.origin?.uuid && String(packet.origin.uuid) !== String(minecraftUuid)) return;
if (packet.origin?.request_id && String(packet.origin.request_id) !== requestId) return;
let output = "";
if (Array.isArray(packet.output)) {
output = packet.output.map(item => {
if (typeof item === "string") return item;
if (item && typeof item === "object") return item.message || item.text || JSON.stringify(item);
return String(item);
}).join("\n");
} else if (typeof packet.output === "string") {
output = packet.output;
}
finish(resolve, output);
}
const timeout = setTimeout(() => finish(reject, new Error(`Minecraft-Befehl hat nach 8 Sekunden keine Antwort geliefert: ${command}`)), 8000);
mcBot.on("command_output", listener);
try {
mcBot.queue("command_request", {
command,
origin: {
type: "player",
uuid: minecraftUuid,
request_id: requestId,
player_entity_id: BigInt(playerEntityId || 0)
},
internal: false,
version: "latest"
});
} catch (err) {
finish(reject, err);
}
});
}
function minecraftCommand(command) {
const value = String(command || "").trim();
if (!value || value.length > 256) return Promise.reject(new Error("Minecraft-Befehl ist leer oder länger als 256 Zeichen."));
if (!mcBot || !mcOnline) return Promise.reject(new Error("Minecraft ist offline."));
return commandQueue.enqueue(() => minecraftCommandDirect(value));
}
async function geldAktualisieren() {
if (!mcOnline) return null;
try {
const output = await minecraftCommand("/money");
const money = geldAusOutputLesen(output);
if (money === null) return null;
aktuellesGeld = money;
return money;
} catch (err) {
addEvent(`Geld-Abfrage fehlgeschlagen: ${err.message}`, "error");
return null;
}
}
// ============================================================
// Laufen
// ============================================================
function laufenStoppen() {
laufenAktiv = false;
if (laufenTimer) clearInterval(laufenTimer);
if (laufenRichtungsTimer) clearInterval(laufenRichtungsTimer);
laufenTimer = null;
laufenRichtungsTimer = null;
}
function laufenStarten() {
if (!mcOnline) throw new Error("Minecraft ist offline.");
laufenStoppen();
laufenAktiv = true;
laufenRichtung = Math.random() * Math.PI * 2;
laufenRichtungsTimer = setInterval(() => {
if (laufenAktiv && mcOnline) laufenRichtung += (Math.random() - 0.5) * Math.PI;
}, 2500);
// Bewusst 3 Sekunden statt extrem häufiger /tp-Befehle, um den Server nicht mit Commands zu fluten.
laufenTimer = setInterval(async () => {
if (!laufenAktiv || !mcOnline) return;
const speed = 0.18;
aktuelleKoordinaten.x += Math.cos(laufenRichtung) * speed;
aktuelleKoordinaten.z += Math.sin(laufenRichtung) * speed;
try {
await minecraftCommand(`/tp @s ${aktuelleKoordinaten.x.toFixed(2)} ${aktuelleKoordinaten.y.toFixed(2)} ${
aktuelleKoordinaten.z.toFixed(2)}`);
} catch (err) {
addEvent(`Laufen: ${err.message}`, "error");
}
}, 3000);
}
// ============================================================
// Minecraft verbinden
// ============================================================
function resetMinecraftState() {
if (mcOnline) endUptimeSession();
mcOnline = false;
minecraftStartzeit = null;
minecraftUuid = null;
playerEntityId = 0;
aktuelleRotation = { yaw: 0, pitch: 0, headYaw: 0 };
laufenStoppen();
}
function scheduleReconnect() {
if (manuellGestoppt || reconnectTimer) return;
addEvent("Minecraft getrennt. Automatischer Reconnect deaktiviert; bitte manuell starten.", "warning");
}
function minecraftAnmelden() {
if (minecraftAuthReady && minecraftAuthflow) {
  authInfo = { status: "ready", method: "Microsoft / Xbox", verifiedAt: Date.now() };
  return { ok: true, ready: true };
}
if (minecraftAuthPromise) return { ok: true, pending: true };
authInfo = { status: "starting", method: "Microsoft / Xbox", verificationUri: null, userCode: null };
try {
  const authflow = new Authflow(MC_USERNAME, MC_PROFILES_FOLDER, {
    flow: MC_AUTH_FLOW,
    authTitle: MC_AUTH_TITLE,
    deviceType: MC_AUTH_DEVICE,
    forceRefresh: RESET_MINECRAFT_LOGIN
  }, data => {
    authInfo = {
      status: "waiting",
      method: "Microsoft / Xbox",
      verificationUri: data.verification_uri || "https://microsoft.com/devicelogin",
      userCode: data.user_code || null,
      expiresIn: Number(data.expires_in || 0),
      receivedAt: Date.now()
    };
    addEvent("Microsoft-Anmeldung wartet auf Bestätigung.", "auth");
  });
  minecraftAuthflow = authflow;
  minecraftAuthPromise = authflow.getXboxToken().then(() => {
    minecraftAuthReady = true;
    authInfo = { status: "ready", method: "Microsoft / Xbox", verifiedAt: Date.now() };
    addEvent("Microsoft-/Xbox-Anmeldung erfolgreich. Minecraft kann jetzt separat gestartet werden.", "success");
    return true;
  }).catch(err => {
    minecraftAuthReady = false;
    minecraftAuthflow = null;
    minecraftAuthPromise = null;
    authInfo = { status: "error", method: "Microsoft / Xbox", error: err?.message || String(err) };
    addEvent(`Microsoft-Anmeldung fehlgeschlagen: ${authInfo.error}`, "error");
    throw err;
  });
  minecraftAuthPromise.catch(() => {});
  return { ok: true, pending: true };
} catch (err) {
  minecraftAuthflow = null;
  minecraftAuthReady = false;
  minecraftAuthPromise = null;
  authInfo = { status: "error", method: "Microsoft / Xbox", error: err?.message || String(err) };
  throw err;
}
}
function clearMinecraftConnectTimeout() {
if (minecraftConnectTimeout) clearTimeout(minecraftConnectTimeout);
minecraftConnectTimeout = null;
}
function minecraftVerbinden() {
if (connecting || mcOnline || manuellGestoppt) return;
if (!minecraftAuthReady || !minecraftAuthflow) throw new Error('Bitte zuerst über „Microsoft / Xbox anmelden“ anmelden und die Anmeldung abschließen.');
connecting = true;
letzterFehler = null;
authInfo = { status: "ready", method: "Microsoft / Xbox", verifiedAt: Date.now() };
const generation = ++connectionGeneration;
if (reconnectTimer) {
clearTimeout(reconnectTimer);
reconnectTimer = null;
}
addEvent(`Verbinde ${MC_USERNAME} mit ${MC_HOST}:${MC_PORT} ...`, "info");
const authflow = minecraftAuthflow;
try {
const client = bedrock.createClient({
host: MC_HOST,
port: MC_PORT,
username: MC_USERNAME,
profilesFolder: MC_PROFILES_FOLDER,
authflow
});
mcBot = client;
client.on("level_chunk", packet => { if (world3DEnabled && generation === connectionGeneration) void decodeLevelChunk(packet); });
client.on("subchunk", packet => { if (world3DEnabled && generation === connectionGeneration) void decodeSubChunk(packet); });
client.on("start_game", packet => {
if (generation !== connectionGeneration) return;
clearMinecraftConnectTimeout();
connecting = false;
lastStartGamePacket = packet;
if (world3DEnabled) {
  if (loadWorldStartGame(packet)) addEvent("3D-Welt: Server-Blockpalette übernommen.", "success");
  else addEvent("3D-Welt: Blockpalette konnte nicht geladen werden: " + (worldParserError || "Unbekannter Fehler"), "warning");
}
mcOnline = true;
connecting = false;
minecraftStartzeit = Date.now();
beginUptimeSession();
letzterFehler = null;
authInfo = null;
if (packet.runtime_entity_id !== undefined) playerEntityId = Number(packet.runtime_entity_id);
if (packet.player_entity_id !== undefined) playerEntityId = Number(packet.player_entity_id);
if (packet.entity_id !== undefined) playerEntityId = Number(packet.entity_id);
// Bedrock liefert die UUID im start_game-Paket nicht bei jedem Server zuverlässig.
minecraftUuid = typeof packet.uuid === "string" && packet.uuid.trim() ? packet.uuid.trim() : MC_UUID;
addEvent(`${MC_USERNAME} ist online. Spieler-UUID für Befehle gesetzt.`, "success");
setTimeout(() => void geldAktualisieren(), 3000);
});
client.on("text", packet => {
const username = packet.source_name || "";
const message = packet.message || (Array.isArray(packet.parameters) ? packet.parameters.join(" ") : "");
if (message) addChat(username, message, "chat");
const normalizedUser = String(username).trim().replace(/^!/, "").toLowerCase();
const normalizedTpa = String(TPA_PLAYER_NAME).trim().replace(/^!/, "").toLowerCase();
if (normalizedUser === normalizedTpa && /\/tpa(?:here)?\b/i.test(String(message))) {
void (async () => {
try {
await minecraftCommand("/tpaccept");
addChat("FrozenRun", "TPA automatisch angenommen.", "system");
setTimeout(async () => {
if (!mcOnline) return;
try {
await minecraftCommand("/sethome afk");
addChat("FrozenRun", "/sethome afk ausgeführt.", "system");
} catch (err) {
addEvent(`AFK-Home: ${err.message}`, "error");
}
}, 10_000);
} catch (err) {
addEvent(`TPA-Annahme: ${err.message}`, "error");
}
})();
}
});
client.on("move_player", packet => {
if (packet?.position) {
aktuelleKoordinaten = {
x: Number(packet.position.x) || 0,
y: Number(packet.position.y) || 0,
z: Number(packet.position.z) || 0
};
}
if (packet) {
aktuelleRotation = {
yaw: Number(packet.yaw ?? packet.rotation?.yaw) || 0,
pitch: Number(packet.pitch ?? packet.rotation?.pitch) || 0,
headYaw: Number(packet.head_yaw ?? packet.rotation?.head_yaw ?? packet.yaw) || 0
};
}
});
client.on("error", err => {
if (generation !== connectionGeneration) return;
letzterFehler = err?.message || String(err);
writeDiagnosticLog("Minecraft-Verbindungsfehler", err);
addEvent(`Minecraft-Fehler: ${letzterFehler}`, "error");
});
client.on("close", () => {
if (generation !== connectionGeneration) return;
clearMinecraftConnectTimeout();
resetMinecraftState();
resetWorldState();
commandQueue.clear(new Error("Minecraft-Verbindung wurde getrennt."));
connecting = false;
mcBot = null;
addEvent("Minecraft-Verbindung geschlossen.", "warning");
if (!manuellGestoppt) scheduleReconnect();
});
minecraftConnectTimeout = setTimeout(() => {
if (generation !== connectionGeneration || mcOnline || !connecting) return;
minecraftConnectTimeout = null;
const message = `Minecraft-Verbindung zu ${MC_HOST}:${MC_PORT} wurde nach 55 Sekunden nicht hergestellt.`;
letzterFehler = message;
connecting = false;
connectionGeneration += 1;
commandQueue.clear(new Error(message));
resetMinecraftState();
resetWorldState();
if (mcBot === client) mcBot = null;
try { client.disconnect("FrozenRun-Verbindungszeitüberschreitung"); } catch {}
addEvent(message, "error");
}, 55_000);
minecraftConnectTimeout.unref?.();
} catch (err) {
clearMinecraftConnectTimeout();
connecting = false;
mcBot = null;
letzterFehler = err?.message || String(err);
addEvent(`Verbindungsaufbau fehlgeschlagen: ${letzterFehler}`, "error");
if (!manuellGestoppt) scheduleReconnect();
}
}
function minecraftStarten() {
if (!minecraftAuthReady || !minecraftAuthflow) throw new Error('Bitte zuerst über „Microsoft / Xbox anmelden“ anmelden und die Anmeldung abschließen.');
manuellGestoppt = false;
if (!mcOnline && !connecting) minecraftVerbinden();
}
function minecraftStoppen() {
manuellGestoppt = true;
connectionGeneration += 1;
clearMinecraftConnectTimeout();
if (reconnectTimer) clearTimeout(reconnectTimer);
reconnectTimer = null;
connecting = false;
laufenStoppen();
commandQueue.clear(new Error("Minecraft-Bot wurde gestoppt."));
if (mcBot) {
try { mcBot.disconnect("FrozenRun gestoppt"); } catch {}
}
endUptimeSession();
mcBot = null;
resetMinecraftState();
addEvent("Minecraft-Bot wurde gestoppt.", "warning");
}
function minecraftNeuVerbinden() {
if (!minecraftAuthReady || !minecraftAuthflow) throw new Error('Bitte zuerst über „Microsoft / Xbox anmelden“ anmelden und die Anmeldung abschließen.');
minecraftStoppen();
manuellGestoppt = false;
setTimeout(() => minecraftVerbinden(), 1000);
}
// ============================================================
// Web-Aktionen
// ============================================================
async function sendChatMessage(message) {
if (!mcBot || !mcOnline) throw new Error("Minecraft ist offline.");
const text = sanitizeChatMessage(message);
if (!text) throw new Error("Nachricht ist leer.");
if (text.length > 256) throw new Error("Nachricht ist zu lang (max. 256 Zeichen).");
if (text.startsWith("/")) return sendCommand(text);
mcBot.queue("text", {
  type: "chat",
  needs_translation: false,
  category: "authored",
  chat: "chat",
  whisper: "whisper",
  announcement: "announcement",
  source_name: MC_USERNAME,
  message: text,
  xuid: "0",
  platform_chat_id: "",
  has_filtered_message: false,
  filtered_message: ""
});
addChat("FrozenRun", text, "system");
return true;
}
async function sendCommand(command) {
if (!mcOnline) throw new Error("Minecraft ist offline.");
let value = String(command || "").trim();
if (!value) throw new Error("Befehl ist leer.");
if (!value.startsWith("/")) value = `/${value}`;
if (value.length > 256) throw new Error("Befehl ist zu lang.");
const output = await minecraftCommand(value);
if (output) addChat("Befehl", `${value}\n${output}`, "command");
else addChat("Befehl", value, "command");
addEvent("Minecraft-Befehl ausgeführt: " + value + (output ? " · Antwort: " + String(output).slice(0, 1000) : " · keine Textantwort erhalten"), output ? "success" : "info");
return output;
}
async function geldSenden(betragInput) {
if (!mcOnline) throw new Error("Minecraft ist offline.");
const amount = normalizeMoney(betragInput);
if (amount === null) throw new Error("Ungültiger Geldbetrag.");
const balance = await geldAktualisieren();
if (balance === null) throw new Error("Kontostand konnte nicht abgerufen werden.");
if (amount > balance) throw new Error(`Nicht genug Geld. Kontostand: ${formatGeld(balance)}`);
const text = Number.isInteger(amount) ? String(amount) : String(amount);
const command = `/pay ${MONEY_TARGET} ${text}`;
const firstOutput = await minecraftCommand(command);
if (amount > 4999) {
await new Promise(resolve => setTimeout(resolve, 1000));
await minecraftCommand(`${command} confirm`);
}
await new Promise(resolve => setTimeout(resolve, 1000));
await geldAktualisieren();
return { amount, output: firstOutput };
}
// ============================================================
// Web-Oberfläche
// ============================================================
const LOGIN_HTML = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#4267d5"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Block Bande"><link rel="icon" href="/app-icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/app-icon.svg"><title>FrozenRun – Desktop</title>
<style>
*{box-sizing:border-box}
html,body{width:100%;height:100%;min-height:100%;margin:0}
html{background:#080d1b}
body{min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:max(20px,env(safe-area-inset-top)) max(18px,env(safe-area-inset-right)) max(20px,env(safe-area-inset-bottom)) max(18px,env(safe-area-inset-left));overflow:auto;color:#edf3ff;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;background:radial-gradient(ellipse at 16% 14%,rgba(49,91,190,.32),transparent 38%),radial-gradient(ellipse at 88% 82%,rgba(119,55,190,.24),transparent 40%),linear-gradient(145deg,#080d1b 0%,#101a32 52%,#0a1021 100%)}
body:before{content:"";position:fixed;inset:0;pointer-events:none;opacity:.22;background-image:linear-gradient(rgba(140,170,255,.08) 1px,transparent 1px),linear-gradient(90deg,rgba(140,170,255,.08) 1px,transparent 1px);background-size:42px 42px;mask-image:linear-gradient(to bottom,black,transparent 90%)}
.card{position:relative;width:min(460px,100%);margin:auto;padding:clamp(26px,6vw,44px);border:1px solid rgba(151,178,255,.2);border-radius:26px;background:linear-gradient(155deg,rgba(25,38,68,.94),rgba(13,22,43,.96));box-shadow:0 30px 100px rgba(0,0,0,.48),inset 0 1px rgba(255,255,255,.07);backdrop-filter:blur(18px)}
.logo{width:100%;margin:0 0 18px;text-align:center;font-size:clamp(38px,8vw,58px);font-weight:950;line-height:1.05;letter-spacing:-2.5px;white-space:nowrap}
.brand-blue{color:#76aaff;text-shadow:0 0 28px rgba(78,145,255,.28)}
.brand-red{color:#ff7188;text-shadow:0 0 28px rgba(255,88,124,.2)}
.portal{text-align:center;color:#f4f7ff;font-size:clamp(22px,5vw,29px);font-weight:850;letter-spacing:-.6px;margin:0 0 8px}
.login-subtitle{text-align:center;color:#a9b8d6;font-size:14px;line-height:1.6;margin:0 auto 28px;max-width:310px}
#form{display:grid;gap:12px}
input,button{width:100%;min-height:54px;border-radius:13px;font:inherit}
input{border:1px solid rgba(160,185,255,.25);background:rgba(4,11,25,.68);color:#f4f7ff;padding:0 16px;font-size:16px;outline:none;transition:border-color .18s,box-shadow .18s}
input::placeholder{color:#7889a9}
input:focus{border-color:#76aaff;box-shadow:0 0 0 4px rgba(83,143,255,.16)}
button{border:1px solid rgba(173,205,255,.35);background:linear-gradient(110deg,#438cff,#7659ef);color:white;font-size:16px;font-weight:850;letter-spacing:.2px;cursor:pointer;box-shadow:0 10px 28px rgba(63,112,239,.25);transition:transform .18s,filter .18s,box-shadow .18s}
button:hover:not(:disabled){filter:brightness(1.1);transform:translateY(-1px);box-shadow:0 14px 34px rgba(63,112,239,.34)}
button:active:not(:disabled){transform:translateY(0)}
button:disabled{opacity:.68;cursor:wait}
#msg{min-height:22px;margin-top:15px;text-align:center;color:#ff9cae;font-size:13px;line-height:1.5;overflow-wrap:anywhere}
.small{position:fixed;right:max(14px,env(safe-area-inset-right));bottom:max(10px,env(safe-area-inset-bottom));font-size:11px;color:#7182a4;z-index:5;pointer-events:none}
.login-scene{display:block;width:min(100%,560px);height:auto;max-height:clamp(76px,18vh,150px);margin:0 auto 10px}
.login-brand-image{display:block;width:min(100%,660px);height:auto;max-height:clamp(44px,12vh,120px);margin:0 auto 12px;overflow:visible}
.login-brand-wordmark{display:flex;justify-content:center;align-items:center;gap:.14em;width:100%;font-size:clamp(38px,8vw,58px);font-weight:950;line-height:1.05;letter-spacing:-2px;white-space:nowrap}
.login-brand-wordmark .brand-blue,.login-brand-wordmark .brand-red{display:inline-block}
.dashboard-brand-logo{width:clamp(190px,24vw,330px);max-height:70px}
.top .title{display:flex;align-items:center;gap:8px;min-width:0}
.dashboard-title-suffix{font-size:.48em;white-space:nowrap}
@media(max-width:700px){.login-brand-image{width:min(100%,520px)}.dashboard-brand-logo{width:clamp(130px,27vw,210px);max-height:54px}.dashboard-title-suffix{display:none}.top{gap:6px}.card{padding:26px 22px}.login-brand-wordmark{font-size:clamp(34px,9vw,52px);letter-spacing:-1.5px}}
@media(max-height:520px){body{place-items:start center}.card{margin:auto;padding:18px 22px}.logo{font-size:36px;margin-bottom:10px}.portal{font-size:22px}.login-subtitle{margin-bottom:14px}input,button{min-height:46px}}
</style></head><body><main class="card"><div class="logo login-brand-wordmark" role="img" aria-label="Block Bande"><span class="brand-blue">Block</span><span class="brand-red">Bande</span></div><div class="portal">Botportal</div><p class="login-subtitle">Melde dich an, um das FrozenRun Control Center zu öffnen.</p><form id="form"><input id="password" type="password" autocomplete="current-password" placeholder="Passwort" required><button id="loginSubmit" type="submit" style="position:static;width:min(270px,100%);min-height:50px;margin:10px auto 0;padding:8px 14px;border:4px solid #202020;border-radius:6px;background:#d5d5d5;color:#171717;font-size:22px;font-weight:900;cursor:pointer">Anmelden</button></form><div id="msg"></div><div class="small" aria-label="Anwendungsversion">Version: 2.0.9</div></
main><script>
(function(){
 var form=document.getElementById('form'),input=document.getElementById('password'),button=document.getElementById('loginSubmit'),msg=document.getElementById('msg'),busy=false;
 if(!form||!input||!button||!msg)return;
 async function login(event){
  if(event){event.preventDefault();event.stopPropagation();}
  if(busy)return;
  if(!input.value){msg.textContent='Bitte Passwort eingeben.';input.focus();return;}
  busy=true;button.disabled=true;button.textContent='Anmeldung läuft…';msg.textContent='Verbinde…';
  try{
   var response=await fetch('/api/login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({password:input.value})});
   var data={};try{data=await response.json();}catch(ignore){}
   if(!response.ok)throw new Error(data.error||('Anmeldung fehlgeschlagen (HTTP '+response.status+').'));
   msg.style.color='#26713c';msg.textContent='Erfolgreich angemeldet – öffne das Dashboard…';window.location.replace('/');
  }catch(error){msg.style.color='#a51d1d';msg.textContent=(error&&error.message)||'Verbindung fehlgeschlagen. Bitte erneut versuchen.';busy=false;button.disabled=false;button.textContent='Anmelden';}
 }
 form.addEventListener('submit',login);
 input.addEventListener('keydown',function(event){if(event.key==='Enter'){event.preventDefault();login(event);}});
})();
</script><script>if("serviceWorker" in navigator){window.addEventListener("load",()=>{navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"}).then(reg=>{reg.update();reg.addEventListener("updatefound",()=>{const worker=reg.installing;if(!worker)return;worker.addEventListener("statechange",()=>{if(worker.state==="installed"&&navigator.serviceWorker.controller){worker.postMessage("SKIP_WAITING");}});});}).catch(()=>{});});}</script></body></html>`;
const DASHBOARD_HTML = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-
scale=1"><link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#4267d5"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Block Bande"><link rel="icon" href="/app-icon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="/app-icon.svg"><title>Block Bande – Botportal</title>
<style>*{box-sizing:border-box}body{margin:0;background:#fff;color:#171717;font-family:"Comic Sans MS","Segoe Print",system-ui,sans-serif}.wrap{width:min(1440px,100%);margin:auto;padding:20px}.brand-wrap{min-width:0}.logout-button{margin-left:auto}.top .title{font-size:clamp(28px,3vw,40px)}.top{display:flex;align-items:center;gap:18px;margin-bottom:12px;padding:0 0 10px;border-bottom:3px solid #202020}.title{font-size:clamp(25px,4vw,38px);font-weight:900;white-space:nowrap}.sub{color:#444;font-size:13px}.btn{border:3px solid #202020;background:#d5d5d5;color:#171717;border-radius:6px;padding:10px 12px;font-weight:800;cursor:pointer;font-family:inherit}.btn.primary,.btn.danger{background:#d5d5d5;border-color:#202020;color:#171717}.grid{display:grid;grid-template-columns:1fr;gap:14px}.card{background:#e8e8e8;border:3px solid #202020;border-radius:6px;padding:12px;box-shadow:none}.label{font-size:13px;color:#333;text-transform:none;letter-spacing:0}.value{font-size:20px;font-weight:800;margin-top:4px;word-break:break-word}.online{color:#26713c}.offline{color:#a51d1d}.auth{margin-top:14px;border-color:#202020;background:#e8e8e8}.auth a{color:#315ca0}.actions{display:grid;grid-template-columns:1fr;gap:10px;margin-top:10px}section{margin-top:12px}.section h2{font-size:18px;margin:0 0 10px}.chat{height:360px;overflow:auto;background:#d5d5d5;border:3px solid #202020;border-radius:6px;padding:10px}.line{padding:8px 4px;border-bottom:1px solid #aaa;white-space:pre-wrap;overflow-wrap:anywhere}.time{color:#555;font-size:12px}.name{font-weight:800;color:#315ca0}.forms{display:grid;grid-template-columns:1fr auto;gap:8px}.forms input,.forms textarea{width:100%;background:#d5d5d5;color:#171717;border:3px solid #202020;border-radius:6px;padding:10px;font:inherit}.forms input::placeholder{color:#333;opacity:1}.events{max-height:220px;overflow:auto}.event{padding:7px 0;border-bottom:1px solid #bbb;font-size:13px}.event.error{color:#a51d1d}.event.success{color:#26713c}.event.auth{color:#775b00}.logout{margin-left:auto}.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:#e8e8e8;border:3px solid #202020;border-radius:6px;padding:12px 16px;display:none;max-width:90%;z-index:10}.hidden{display:none!important}
.dashboard-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 16px;padding:0 0 12px;border-bottom:3px solid #202020}
.dashboard-tabs a{display:block;padding:9px 13px;border:3px solid #202020;border-radius:6px;background:#d5d5d5;color:#171717;text-decoration:none;font-weight:900}
.dashboard-tabs a:active{background:#c4c4c4}
.wrap{display:grid;grid-template-columns:minmax(190px,230px) minmax(210px,.85fr) minmax(300px,1.35fr);grid-template-areas:"head head head" "tabs tabs tabs" "stats control chat" "stats money chat" "stats command events" "foot foot foot";align-items:start;gap:14px;max-width:1440px}
.wrap>.top{grid-area:head;margin:0}
.wrap>.dashboard-tabs{grid-area:tabs}
.wrap>.grid{grid-area:stats;grid-template-columns:1fr;gap:12px;margin:0}
.wrap>#auth{grid-column:1/-1}
.wrap>#control{grid-area:control;margin:0}
.wrap>#chatPanel{grid-area:chat;margin:0}
.wrap>#moneyPanel{grid-area:money;margin:0}
.wrap>#commandPanel{grid-area:command;margin:0}
.wrap>#eventsPanel{grid-area:events;margin:0}
.wrap>.logout{grid-area:foot}
#control .actions{grid-template-columns:1fr}
#chatPanel .chat{height:390px}
#moneyPanel .forms,#commandPanel .forms{grid-template-columns:minmax(0,1fr) auto}
.dashboard-tabs a:focus-visible{outline:3px solid #4779c7;outline-offset:2px}
@media(max-width:900px){.wrap{grid-template-columns:minmax(150px,.7fr) minmax(0,1.3fr);grid-template-areas:"head head" "tabs tabs" "stats control" "chat chat" "money command" "events events" "foot foot"}#chatPanel .chat{height:300px}}
@media(max-width:560px){.wrap{display:grid;grid-template-columns:minmax(0,1fr);grid-template-areas:"head" "tabs" "stats" "control" "chat" "money" "command" "events" "foot";padding:10px}.top{align-items:flex-start}.logout-button{margin-left:auto}.dashboard-tabs{gap:6px}.dashboard-tabs a{padding:8px 10px;font-size:14px}.wrap>.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.wrap>.grid>.card{min-width:0}.value{font-size:18px}#control .actions{grid-template-columns:repeat(2,minmax(0,1fr))}#chatPanel .chat{height:260px}.forms{grid-template-columns:minmax(0,1fr) auto!important}.forms input,.forms button{min-width:0;font-size:15px;padding:9px 7px}}
@media(max-width:800px){.actions{grid-template-columns:repeat(2,1fr)}}@media(max-width:520px){.wrap{padding:10px}.top{gap:8px;flex-wrap:wrap}.title{font-size:25px}.forms{grid-template-columns:1fr}.chat{height:300px}}
/* Layout exakt nach der Zeichnung */
body{background:#fff;color:#171717}
.wrap{width:min(100%,1240px);padding:6px;margin:0 auto}
.top{display:grid;grid-template-columns:minmax(210px,1fr) auto;gap:0;align-items:stretch;margin:0;padding:0;border:3px solid #202020;border-radius:6px;background:#e8e8e8}
.top .title{font-size:clamp(25px,3.2vw,38px);padding:8px 12px;align-self:center}
.top #logout{grid-column:1/-1;justify-self:end;margin:4px;border:0;background:transparent;min-height:0;padding:4px 8px;font-size:13px}
.fr-tabs{grid-column:2;grid-row:1;display:flex;align-items:stretch;gap:0;margin:0;padding:0;border:0;min-width:0}
.fr-tab{font:inherit;font-size:clamp(16px,2.4vw,25px);padding:8px 12px;border:0;border-left:2px solid #202020;border-radius:0;background:#e8e8e8;color:#171717;white-space:nowrap;cursor:pointer}
.fr-tab.active{background:#858585}
.fr-app-layout{display:grid;grid-template-columns:minmax(185px,30%) minmax(0,1fr);gap:0;margin-top:0;border:3px solid #202020;border-top:0;border-radius:0 0 6px 6px;min-height:460px;background:#e8e8e8}
.fr-sidebar{border-right:2px solid #202020;padding:12px 14px;display:flex;flex-direction:column;min-width:0}
.fr-side-brand{font-size:clamp(23px,3vw,34px);font-weight:900;border-bottom:2px solid #202020;padding:0 0 12px;white-space:nowrap}
.fr-sidebar .grid{display:flex;flex-direction:column;gap:0;margin-top:8px}
.fr-sidebar .grid>div{background:transparent;border:0;border-radius:0;padding:7px 0;border-bottom:0}
.fr-sidebar .label{font-size:clamp(17px,2vw,24px);color:#171717}
.fr-sidebar .value{font-size:clamp(16px,2vw,22px);font-weight:500}
.fr-version{margin-top:auto;padding-top:18px;font-size:18px;font-weight:700}
.fr-main-panels{min-width:0;min-height:455px;padding:12px}
.fr-panel{display:none;min-height:425px;margin:0!important}
.fr-panel.active{display:block}
.fr-control-area{height:calc(100% - 62px);min-height:340px;display:flex;align-items:flex-start;justify-content:center;padding:20px}
.fr-control-card{width:100%;min-height:300px;border:0;background:transparent;display:flex;align-items:flex-start;justify-content:center}
.fr-control-card h2{display:none}
.fr-control-card .actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;width:min(100%,520px);margin:8px auto}
.fr-control-card .btn{min-height:54px;font-size:18px}
.fr-command{margin:0!important;background:#d5d5d5;border:3px solid #202020;padding:0;border-radius:6px}
.fr-command .forms{grid-template-columns:minmax(0,1fr) 48px;gap:0}
.fr-command .forms input{min-height:44px;border:0;border-radius:0;background:transparent;font-size:21px;padding:5px 12px}
.fr-command .forms input::placeholder{color:#171717;opacity:1}
.fr-command .forms .btn{border:0;border-left:3px solid #202020;border-radius:0;background:transparent;min-height:44px;font-size:20px}
.fr-command .sub,.fr-note{display:none}
#fr-panel-chat .card.section{margin:0;border:0;padding:0;background:transparent}
#fr-panel-chat h2{display:none}
#fr-panel-chat .chat{height:420px;min-height:300px;background:#d5d5d5;border:3px solid #202020;border-radius:4px}
#fr-panel-chat .forms{grid-template-columns:minmax(0,1fr) auto}
#fr-panel-screen .fr-viewer{height:420px;min-height:300px;width:100%;border:3px solid #202020;border-radius:4px;background:#d5d5d5;overflow:hidden}
#fr-viewCanvas{display:block;width:100%;height:100%}
#moneyPanel,#eventsPanel{display:none!important}
@media(max-width:720px){
 .wrap{padding:4px}
 .top{grid-template-columns:1fr}
 .top .title{grid-column:1;grid-row:1;padding:7px 9px}
 .fr-tabs{grid-column:1;grid-row:2;border-top:2px solid #202020}
 .fr-tab{flex:1;padding:8px 4px;font-size:clamp(14px,3.6vw,20px)}
 .top #logout{grid-column:1;grid-row:3}
 .fr-app-layout{grid-template-columns:30% minmax(0,1fr);min-height:420px}
 .fr-sidebar{padding:8px 7px}
 .fr-side-brand{font-size:clamp(16px,4vw,25px);white-space:normal;line-height:1.1}
 .fr-sidebar .label{font-size:clamp(14px,3.4vw,18px)}
 .fr-sidebar .value{font-size:clamp(13px,3.2vw,17px)}
 .fr-version{font-size:14px}
 .fr-main-panels{padding:8px;min-height:415px}
 .fr-panel{min-height:390px}
 .fr-control-area{min-height:310px;padding:5px}
 .fr-control-card .actions{grid-template-columns:1fr;gap:8px}
 .fr-control-card .btn{min-height:42px;font-size:15px;padding:5px}
 #fr-panel-chat .chat,#fr-panel-screen .fr-viewer{height:380px;min-height:250px}
}

/* Feinschliff nach dem Foto: eine Marke, kompakt, eckig, ohne leeren Scrollbereich */
body{background:#d3d3d3!important;overflow:hidden!important}
.wrap{width:100%!important;max-width:none!important;height:100vh;height:100dvh;min-height:0!important;margin:0!important;padding:6px!important;box-sizing:border-box;display:grid!important;grid-template-columns:minmax(0,1fr)!important;grid-template-rows:auto minmax(0,1fr)!important;grid-template-areas:none!important;gap:0!important;overflow:hidden!important}
.wrap>.top{grid-area:auto!important;min-width:0;border-radius:0!important;background:#d3d3d3!important;display:flex!important;flex-wrap:nowrap!important;align-items:center!important;justify-content:space-between!important}
.top .title{padding:7px 10px!important;white-space:nowrap}
.top #logout{grid-column:auto!important;margin-left:8px!important}
.fr-tabs{flex:1;min-width:0;justify-content:flex-end}
.fr-tab{border-radius:0!important;padding:7px 10px!important}
.fr-app-layout{height:100%;min-height:0!important;grid-template-columns:minmax(145px,25%) minmax(0,1fr)!important;border-radius:0!important;background:#d3d3d3!important;overflow:hidden!important}
.fr-sidebar,.fr-main-panels,.fr-panel{min-height:0!important;min-width:0!important}
.fr-sidebar{background:#d3d3d3!important}
.fr-sidebar .grid>div,.fr-sidebar .card,.card,.btn,.forms input,.forms textarea,.chat,.fr-command,.fr-viewer{border-radius:0!important}
.fr-main-panels{height:100%;padding:8px!important;overflow:hidden!important}
.fr-panel.active{height:100%;overflow:hidden!important}
.fr-control-panel,.fr-control-area{min-height:0!important}
.fr-control-area{height:calc(100% - 52px)!important;min-height:0!important;padding:10px!important;align-items:center!important}
.fr-control-card{min-height:0!important;height:100%;align-items:center!important}
.fr-control-card .actions{width:100%!important;max-width:380px!important;grid-template-columns:repeat(2,minmax(0,150px))!important;justify-content:center!important;gap:10px!important}
.fr-control-card .btn{width:100%!important;max-width:150px!important;min-height:42px!important;padding:6px 8px!important;font-size:16px!important;white-space:normal}
.fr-command{flex-shrink:0}
#fr-panel-chat .chat{height:calc(100% - 52px)!important;min-height:0!important}
#fr-panel-screen .fr-viewer{height:100%!important;min-height:0!important}
#fr-viewCanvas{height:100%!important}
.fr-version{padding-top:8px!important}
@media(max-width:720px){
 .wrap{padding:4px!important;grid-template-rows:auto minmax(0,1fr)!important}
 .top{flex-wrap:wrap!important}
 .top .title{font-size:23px!important}
 .fr-tabs{flex-basis:100%;width:100%;order:2;border-top:2px solid #202020}
 .top #logout{margin-left:auto!important}
 .fr-app-layout{grid-template-columns:minmax(105px,29%) minmax(0,1fr)!important}
 .fr-sidebar{padding:7px 6px!important}
 .fr-sidebar .label{font-size:14px!important}
 .fr-sidebar .value{font-size:13px!important}
 .fr-version{font-size:12px!important}
 .fr-main-panels{padding:6px!important}
 .fr-control-area{padding:3px!important}
 .fr-control-card .actions{grid-template-columns:minmax(0,135px)!important;gap:8px!important}
 .fr-control-card .btn{max-width:135px!important;min-height:38px!important;font-size:14px!important}
 #fr-panel-chat .chat{height:calc(100% - 52px)!important}
}
/* Stabiler Header und iPad-Layout: feste Bereiche statt konkurrierender alter Regeln */
.wrap{display:flex!important;flex-direction:column!important;width:100%!important;max-width:none!important;height:auto!important;min-height:100dvh!important;margin:0!important;padding:0!important;gap:0!important;overflow:visible!important;box-sizing:border-box!important}
.wrap>.top{display:grid!important;grid-template-columns:max-content minmax(0,1fr) max-content!important;grid-template-rows:auto!important;align-items:stretch!important;gap:0!important;flex:0 0 auto!important;width:100%!important;min-width:0!important;overflow:visible!important;border:3px solid #202020!important;border-radius:0!important;box-sizing:border-box!important}
.wrap>.top>div:first-child{display:flex!important;align-items:center!important;min-width:0!important}
.wrap>.top .title{font-size:clamp(22px,3vw,36px)!important;white-space:nowrap!important;padding:8px 12px!important}
.wrap>.top .fr-tabs{grid-column:2!important;grid-row:1!important;display:flex!important;flex:initial!important;flex-basis:auto!important;width:auto!important;min-width:0!important;min-height:0!important;align-self:stretch!important;justify-content:stretch!important;border:0!important;border-left:2px solid #202020!important;overflow:visible!important}
.wrap>.top .fr-tab{flex:1 1 0!important;min-width:0!important;padding:10px 6px!important;font-size:clamp(14px,1.8vw,22px)!important;white-space:normal!important;border-left:1px solid #202020!important;border-right:0!important}
.wrap>.top #logout{grid-column:3!important;grid-row:1!important;align-self:center!important;justify-self:end!important;margin:4px!important;padding:8px 10px!important;white-space:nowrap!important}
.fr-app-layout{order:1!important;display:grid!important;grid-template-columns:minmax(170px,25%) minmax(0,1fr)!important;flex:1 0 auto!important;width:100%!important;height:auto!important;min-height:calc(100dvh - 64px)!important;margin:0!important;gap:0!important;border:3px solid #202020!important;border-top:0!important;overflow:visible!important;box-sizing:border-box!important}
.fr-sidebar{min-width:0!important;overflow-wrap:anywhere!important}
.fr-sidebar .grid{display:flex!important;flex-direction:column!important;grid-template-columns:none!important}
.fr-sidebar .grid>div{min-width:0!important;border:0!important;padding:9px 0!important}
.fr-main-panels{min-width:0!important;min-height:0!important;height:auto!important;overflow:visible!important;padding:12px!important}
.fr-panel{min-height:0!important}
.fr-panel.active{height:auto!important;min-height:0!important;overflow:visible!important}
.fr-control-area{height:auto!important;min-height:300px!important;padding:12px!important;align-items:center!important}
.fr-control-card{width:100%!important;height:auto!important;min-height:280px!important;align-items:center!important}
.fr-control-card .actions{display:grid!important;grid-template-columns:repeat(2,minmax(0,180px))!important;justify-content:center!important;align-content:center!important;gap:12px!important;width:100%!important;max-width:400px!important;margin:auto!important}
.fr-control-card .btn{width:100%!important;max-width:none!important;min-width:0!important;min-height:48px!important;padding:8px!important;font-size:clamp(14px,1.6vw,18px)!important;white-space:normal!important;overflow-wrap:anywhere!important;line-height:1.25!important}
.fr-command{width:100%!important;box-sizing:border-box!important}
#fr-panel-chat .chat{height: min(58dvh,520px)!important;min-height:280px!important}
#fr-panel-screen .fr-viewer{height:min(65dvh,620px)!important;min-height:320px!important}
@media(max-width:900px){
 .wrap>.top{grid-template-columns:minmax(0,1fr) max-content!important;grid-template-rows:auto auto!important}
 .wrap>.top>div:first-child{grid-column:1!important;grid-row:1!important}
 .wrap>.top #logout{grid-column:2!important;grid-row:1!important}
 .wrap>.top .fr-tabs{grid-column:1/-1!important;grid-row:2!important;min-height:46px!important;border-top:2px solid #202020!important;border-left:0!important}
 .wrap>.top .fr-tab{font-size:clamp(14px,2.5vw,19px)!important}
 .fr-app-layout{grid-template-columns:minmax(145px,30%) minmax(0,1fr)!important;min-height:calc(100dvh - 112px)!important}
 .fr-sidebar{padding:10px!important}
 .fr-sidebar .label{font-size:clamp(13px,2.2vw,17px)!important}
 .fr-sidebar .value{font-size:clamp(13px,2.1vw,17px)!important}
 .fr-main-panels{padding:8px!important}
}
@media(max-width:560px){
 .fr-app-layout{grid-template-columns:minmax(108px,30%) minmax(0,1fr)!important}
 .fr-sidebar{padding:7px 5px!important}
 .fr-sidebar .label{font-size:12px!important}
 .fr-sidebar .value{font-size:12px!important}
 .fr-version{font-size:12px!important}
 .fr-control-area{padding:4px!important}
 .fr-control-card .actions{grid-template-columns:minmax(0,1fr)!important;max-width:180px!important;gap:8px!important}
 .fr-control-card .btn{font-size:13px!important;min-height:40px!important}
 .fr-main-panels{padding:5px!important}
 #fr-panel-chat .chat{height:55dvh!important;min-height:230px!important}
}
/* Bildschirm-Tab: feste Viewer-Höhe verhindert Wachstum bei wiederholtem Öffnen */
.fr-app-layout{flex:1 0 auto!important;min-height:0!important}
.fr-main-panels{min-height:0!important;align-self:stretch!important}
.fr-panel.active{height:auto!important;min-height:0!important;overflow:visible!important}
#fr-panel-screen.fr-panel.active{display:block!important;height:auto!important;min-height:0!important}
#fr-panel-screen .fr-viewer{display:block!important;position:relative!important;width:100%!important;height:clamp(280px,62dvh,560px)!important;min-height:0!important;max-height:560px!important;box-sizing:border-box!important;overflow:hidden!important;flex:none!important}
#fr-panel-screen #fr-viewCanvas{display:block!important;width:100%!important;height:100%!important;max-height:100%!important}
.wrap>.top .fr-tabs{overflow:hidden!important}
.wrap>.top .fr-tab{flex:1 1 0!important;overflow:hidden!important;text-overflow:ellipsis!important;white-space:nowrap!important}
@media(max-width:900px){
 .wrap>.top{grid-template-columns:minmax(0,1fr) max-content!important}
 .wrap>.top .fr-tabs{grid-column:1/-1!important;grid-row:2!important;width:100%!important;min-width:0!important}
 .wrap>.top .fr-tab{font-size:clamp(13px,2.2vw,18px)!important;padding:9px 5px!important}
 .fr-app-layout{min-height:0!important}
 #fr-panel-screen .fr-viewer{height:clamp(240px,58dvh,480px)!important;max-height:480px!important}
}


/* FINAL FIX: Vollbild-Layout ohne kumulierendes Wachstum */
html,body{width:100%!important;height:100%!important;min-height:100%!important;margin:0!important}
body{background:linear-gradient(125deg,rgba(48,120,255,.30) 0%,rgba(100,95,245,.22) 48%,rgba(255,55,105,.30) 100%)!important;background-color:transparent!important;background-attachment:fixed!important;overflow:hidden!important}
.wrap{display:flex!important;flex-direction:column!important;width:100%!important;max-width:none!important;height:100dvh!important;min-height:0!important;margin:0!important;padding:0!important;gap:0!important;overflow:hidden!important;background:transparent!important}
.wrap>.top{flex:0 0 auto!important;min-height:0!important;background:rgba(70,110,235,.14)!important;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
.fr-app-layout{display:grid!important;grid-template-columns:minmax(145px,25%) minmax(0,1fr)!important;flex:1 1 0px!important;width:100%!important;height:0!important;min-height:0!important;margin:0!important;overflow:hidden!important;background:rgba(100,130,245,.13)!important;border-color:rgba(35,45,90,.72)!important}
.fr-sidebar{min-height:0!important;height:100%!important;overflow:auto!important;background:rgba(65,120,255,.13)!important;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.fr-main-panels{height:100%!important;min-height:0!important;min-width:0!important;padding:10px!important;overflow:hidden!important;background:rgba(255,70,115,.10)!important;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px)}
.fr-panel{display:none!important;height:100%!important;min-height:0!important;margin:0!important;overflow:hidden!important}
.fr-panel.active{display:flex!important;flex-direction:column!important;height:100%!important;min-height:0!important;overflow:hidden!important}
#fr-panel-control.fr-panel.active{display:flex!important}
#fr-panel-chat.fr-panel.active{display:flex!important}
#fr-panel-screen.fr-panel.active{display:flex!important}
#fr-panel-screen .fr-viewer{display:block!important;flex:1 1 0px!important;width:100%!important;height:0!important;min-height:0!important;max-height:none!important;box-sizing:border-box!important;overflow:hidden!important;background:rgba(55,115,255,.24)!important;border-color:rgba(40,55,110,.8)!important}
#fr-panel-screen #fr-viewCanvas{display:block!important;width:100%!important;height:100%!important;max-height:100%!important}
#fr-panel-chat .chat{flex:1 1 0px!important;height:0!important;min-height:0!important;max-height:none!important;background:rgba(70,125,255,.17)!important}
#fr-panel-chat .card.section{display:flex!important;flex:1 1 0px!important;flex-direction:column!important;min-height:0!important}
#fr-panel-chat .forms{flex:0 0 auto!important}
.fr-control-area{flex:1 1 0px!important;height:auto!important;min-height:0!important}
.fr-control-card{min-height:0!important}
.fr-command{flex:0 0 auto!important}
.card{background:rgba(100,125,245,.13)!important;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
.wrap>.top .fr-tab{min-width:0!important;flex:1 1 0px!important;white-space:nowrap!important;overflow:hidden!important;text-overflow:ellipsis!important}
@media(max-width:900px){
 .wrap>.top{flex:0 0 auto!important}
 .fr-app-layout{grid-template-columns:minmax(108px,29%) minmax(0,1fr)!important}
 .fr-main-panels{padding:6px!important}
 .wrap>.top .fr-tab{font-size:clamp(12px,2.2vw,18px)!important;padding:8px 4px!important}
}
@media(max-width:560px){
 .fr-app-layout{grid-template-columns:minmax(96px,29%) minmax(0,1fr)!important}
 .fr-sidebar{padding:6px 4px!important}
 .fr-main-panels{padding:4px!important}
}


/* Fix: Hauptbereich darf unter dem Header nicht auf 0px kollabieren */
.wrap>.fr-app-layout{display:grid!important;grid-template-columns:minmax(150px,25%) minmax(0,1fr)!important;flex:1 1 auto!important;width:100%!important;height:calc(100dvh - 82px)!important;min-height:420px!important;max-height:none!important;visibility:visible!important;opacity:1!important;overflow:hidden!important;position:relative!important;}
.wrap>.fr-app-layout>.fr-sidebar,.wrap>.fr-app-layout>.fr-main-panels{display:block!important;height:100%!important;min-height:0!important;max-height:none!important;visibility:visible!important;opacity:1!important;overflow:auto!important;}
.wrap>.fr-app-layout>.fr-main-panels{display:flex!important;flex-direction:column!important;min-width:0!important;}
.wrap>.fr-app-layout .fr-panel.active{display:flex!important;flex:1 1 auto!important;flex-direction:column!important;width:100%!important;height:100%!important;min-height:0!important;visibility:visible!important;opacity:1!important;overflow:auto!important;}
.wrap>.fr-app-layout .fr-control-area,.wrap>.fr-app-layout .fr-control-card,.wrap>.fr-app-layout .fr-command,#fr-panel-chat .card.section{visibility:visible!important;opacity:1!important;}
.wrap>.fr-app-layout .fr-control-card .actions,.wrap>.fr-app-layout .fr-control-card .actions>.btn{visibility:visible!important;opacity:1!important;}
@media(max-width:720px){.wrap>.fr-app-layout{grid-template-columns:minmax(105px,28%) minmax(0,1fr)!important;height:calc(100dvh - 82px)!important;min-height:360px!important;}}
/* Reparatur: Steuerungsbuttons, Dashboard-Kopf und stabiler Bildschirm */
/* Touch-/Pointer-Sicherheit für Safari auf iPad und Desktop */
.fr-app-layout,.fr-main-panels,.fr-panel,.fr-control-area,.fr-control-card,.fr-control-card .actions,.fr-control-card .actions button,.fr-command,.fr-tabs,.fr-tab,#logoutForm,#logout{pointer-events:auto!important;touch-action:manipulation}
.fr-control-card .actions button{position:relative;z-index:3;cursor:pointer;-webkit-appearance:none;appearance:none}
#logoutForm,#logout{position:relative;z-index:100}
.toast{z-index:2147483000!important;pointer-events:none}
.wrap>.top .title:after{content:" · Dashboard";font-size:.48em;font-weight:700;opacity:.8;vertical-align:middle}
.fr-control-card,.fr-control-card .actions{visibility:visible!important;opacity:1!important}
.fr-control-card .actions{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;align-content:start!important;justify-content:center!important;width:100%!important;max-width:440px!important;margin:12px auto!important;gap:10px!important}
.fr-control-card .actions>.btn{display:block!important;visibility:visible!important;opacity:1!important;position:relative!important;width:100%!important;min-width:0!important;max-width:none!important;height:auto!important;min-height:46px!important;color:#171717!important;background:rgba(235,240,255,.78)!important;border:2px solid #202020!important;z-index:1!important}
.fr-control-area{display:flex!important;flex:1 1 auto!important;height:auto!important;min-height:0!important;align-items:flex-start!important;justify-content:center!important;overflow:auto!important}
.fr-control-card{display:flex!important;flex:1 1 auto!important;width:100%!important;height:auto!important;min-height:0!important;align-items:flex-start!important;justify-content:center!important;overflow:visible!important}
.fr-command{display:block!important;flex:0 0 auto!important;width:100%!important;min-height:44px!important}
.fr-main-panels{display:flex!important;flex-direction:column!important}
.fr-panel{display:none!important;flex:1 1 auto!important;width:100%!important;min-height:0!important}
.fr-panel.active{display:flex!important;flex-direction:column!important;flex:1 1 auto!important;height:100%!important;min-height:0!important;overflow:hidden!important}
#fr-panel-control .fr-control-area{flex:1 1 auto!important}
#fr-panel-screen .fr-viewer{position:relative!important;display:block!important;flex:1 1 auto!important;width:100%!important;height:auto!important;min-height:0!important;max-height:none!important;overflow:hidden!important}
#fr-panel-screen #fr-viewCanvas{position:absolute!important;inset:0!important;display:block!important;width:100%!important;height:100%!important;min-height:0!important;max-height:none!important}
#fr-panel-chat .card.section{display:flex!important;flex:1 1 auto!important;flex-direction:column!important;min-height:0!important;overflow:hidden!important}
#fr-panel-chat .chat{flex:1 1 auto!important;height:auto!important;min-height:0!important;max-height:none!important}
@media(max-width:900px){
 .fr-control-card .actions{grid-template-columns:repeat(2,minmax(0,1fr))!important;max-width:100%!important}
 .fr-control-card .actions>.btn{min-height:42px!important;font-size:14px!important}
}

/* Kurzer roter Klick-Impuls für Maus, Touch und Tastatur */
@keyframes bb-button-flash{0%{background:#ff3535!important;box-shadow:0 0 0 0 rgba(255,35,35,.72)!important;border-color:#a40000!important}45%{background:#ff5555!important;box-shadow:0 0 0 5px rgba(255,35,35,.2)!important;border-color:#a40000!important}100%{box-shadow:none!important}}
.bb-flash{background:#ff3535!important;border-color:#a40000!important;box-shadow:0 0 0 5px rgba(255,35,35,.28)!important;transition:none!important}
button,a[role="button"],input[type="submit"]{-webkit-tap-highlight-color:rgba(255,35,35,.35);touch-action:manipulation}

/* Aktiver Ein/Aus-Zustand folgt dem Live-Status. */
#control .actions button.state-selected{background:linear-gradient(135deg,#b8f5cf,#55d98b)!important;border:3px solid #087a3b!important;color:#073b20!important;box-shadow:0 0 0 3px rgba(8,122,59,.18),inset 0 1px 2px rgba(255,255,255,.8)!important;transform:translateY(-1px)}
#control .actions button[data-action="stop"].state-selected{background:linear-gradient(135deg,#ffd0d0,#ff7777)!important;border-color:#b42323!important;color:#5e1010!important;box-shadow:0 0 0 3px rgba(180,35,35,.16),inset 0 1px 2px rgba(255,255,255,.7)!important}
#control .actions button:focus-visible{outline:3px solid #2459d3!important;outline-offset:3px}

/* iPad und Desktop: keine Seiten-Scrollbars; Oberfläche auf Viewport begrenzen */
html,body{width:100%!important;height:100%!important;min-height:0!important;overflow:hidden!important;overscroll-behavior:none!important}
body{position:fixed!important;inset:0!important;padding:0!important}
.wrap{height:100%!important;height:100dvh!important;max-height:100dvh!important;min-height:0!important;overflow:hidden!important}
.wrap>.top{min-height:0!important;margin-bottom:0!important;flex-shrink:0!important}
.fr-app-layout{height:calc(100% - 64px)!important;min-height:0!important;max-height:calc(100% - 64px)!important;overflow:hidden!important}
.fr-sidebar,.fr-main-panels,.fr-panel,.fr-control-area,.fr-control-card,.fr-viewer,#fr-viewCanvas,#fr-panel-chat .chat{min-height:0!important;max-height:100%!important;overflow:hidden!important}
.fr-sidebar{overscroll-behavior:none!important}
.fr-main-panels{height:100%!important}
.fr-panel.active{height:100%!important}
.fr-control-card .actions{overflow:hidden!important}
#logoutForm{flex-shrink:0!important}
@media(max-width:900px){
 .wrap{padding:4px!important}
 .fr-app-layout{height:calc(100% - 56px)!important;max-height:calc(100% - 56px)!important}
 .fr-sidebar{padding:6px 4px!important}
 .fr-main-panels{padding:5px!important}
}
</style>
/* FrozenRun Desktop 3.0.2 – konsistentes App-Layout */
:root{color-scheme:light dark}body{font-family:Segoe UI,system-ui,sans-serif!important;background:#0b1020!important;color:#e8edff!important}.fr-shell{height:100dvh;display:flex;flex-direction:column;overflow:hidden;background:radial-gradient(ellipse at 15% 0%,#1d3260 0,transparent 55%),#0b1020}.fr-topbar{display:flex;align-items:center;gap:16px;padding:14px 20px;border-bottom:1px solid #293653;background:rgba(13,22,43,.92);color:#fff}.fr-topbar .title{font-size:23px!important;padding:0!important;color:#fff}.fr-topbar .dashboard-title-suffix,.fr-topbar .sub{display:none!important}.fr-topbar .brand-logo-image{max-height:34px;width:auto}.fr-topbar #logout{background:#1b2944!important;color:#e8edff!important;border:1px solid #435477!important;border-radius:9px!important;padding:9px 13px!important}.fr-topbar #logoutForm{margin-left:auto}.fr-layout{display:grid;grid-template-columns:260px minmax(0,1fr);flex:1;min-height:0}.fr-side{padding:18px 14px;overflow:auto;background:rgba(14,23,43,.92);border-right:1px solid #293653}.fr-side-title{font-size:12px;font-weight:800;letter-spacing:.13em;text-transform:uppercase;color:#8fa4ce;margin:0 0 12px}.fr-side #statusGrid{display:flex;flex-direction:column;gap:9px;margin:0}.fr-side #statusGrid .card{padding:12px;background:#17243d!important;border:1px solid #304363!important;border-radius:12px!important;color:#e8edff}.fr-side #statusGrid .label{color:#9db0d2}.fr-side #statusGrid .value{font-size:18px;color:#fff}.fr-side .fr-side-foot{margin-top:22px;color:#8195b8;font-size:12px}.fr-main{min-width:0;min-height:0;display:flex;flex-direction:column;padding:22px;overflow:auto}.fr-nav{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px}.fr-nav button{background:#17243d;color:#cbd7ef;border:1px solid #344767;border-radius:10px;padding:10px 15px;font-weight:700;cursor:pointer}.fr-nav button.active{background:#315cba;color:white;border-color:#5484e7}.fr-page{display:none;min-width:0}.fr-page.active{display:block}.fr-page h1{font-size:26px;margin:0 0 6px;color:#f2f5ff}.fr-page .fr-description{color:#9eafd0;margin:0 0 18px}.fr-page .card,.fr-page #control,.fr-page #chatPanel,.fr-page #moneyPanel,.fr-page #commandPanel,.fr-page #eventsPanel{background:#17243d!important;color:#e8edff;border:1px solid #344767!important;border-radius:13px!important;box-shadow:0 8px 24px #0003!important;padding:16px!important}.fr-page .section h2{color:#fff}.fr-page .btn{border:1px solid #4a638c!important;border-radius:9px!important;background:#263b60!important;color:#fff!important;padding:11px 14px!important}.fr-page .btn.primary{background:#315cba!important;border-color:#5484e7!important}.fr-page .btn.danger{background:#642e40!important;border-color:#a34a62!important}.fr-page .forms input,.fr-page .forms textarea{background:#0d172b!important;color:#fff!important;border:1px solid #405578!important;border-radius:8px!important}.fr-page .chat{background:#0d172b!important;border:1px solid #405578!important;border-radius:9px!important}.fr-settings{display:grid;gap:14px;max-width:760px}.fr-setting{display:flex;justify-content:space-between;align-items:center;gap:20px;padding:16px;background:#17243d;border:1px solid #344767;border-radius:12px}.fr-setting label{font-weight:700;color:#edf2ff}.fr-setting small{display:block;color:#9eafd0;margin-top:4px}.fr-setting select,.fr-setting input{min-width:150px;padding:9px;background:#0d172b;color:#fff;border:1px solid #405578;border-radius:8px}.fr-settings-note{color:#9eafd0;font-size:13px;line-height:1.5}.fr-page #auth{margin-bottom:14px;background:#42351b!important;border-color:#9c7c34!important;color:#fff}.fr-toast{color:#fff!important;background:#17243d!important;border-color:#5484e7!important}@media(max-width:760px){.fr-layout{grid-template-columns:1fr;grid-template-rows:auto minmax(0,1fr)}.fr-side{border-right:0;border-bottom:1px solid #293653;padding:10px;max-height:155px}.fr-side #statusGrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}.fr-side #statusGrid .card{padding:8px}.fr-side #statusGrid .value{font-size:14px}.fr-side-title,.fr-side-foot{display:none}.fr-main{padding:13px}.fr-nav{gap:6px;margin-bottom:14px}.fr-nav button{flex:1 1 30%;padding:9px 7px;font-size:13px}.fr-page h1{font-size:22px}.fr-setting{align-items:flex-start;flex-direction:column}.fr-setting select{width:100%}}</head><body><main class="wrap">
<div class="top"><div><div class="title"><img class="brand-logo-image dashboard-brand-logo" src="/brand-logo.svg" alt="Block Bande"><span class="dashboard-title-suffix"> · Dashboard</span></div><div class="sub">Botportal · Minecraft-Steuerung</div></div><form id="logoutForm" method="POST" action="/api/logout"><button class="btn" id="logout" type="submit" aria-label="Sicher abmelden">Abmelden</button></form></div>
<nav class="dashboard-tabs" aria-label="Dashboard-Bereiche"><a href="#statusGrid">Übersicht</a><a href="#control">Steuerung</a><a href="#chatPanel">Minecraft-Chat</a><a href="#moneyPanel">Geld senden</a><a href="#commandPanel">Befehl</a><a href="#eventsPanel">Ereignisse</a></nav>
<div class="grid" id="statusGrid">
<div class="card"><div class="label">Minecraft</div><div id="statusValue" class="value offline">Offline</div></div>
<div class="card"><div class="label">Discord</div><div id="discordStatus" class="value offline">Nicht verbunden</div></div>
<div class="card"><div class="label">Uptime</div><div id="uptime" class="value">00:00:00</div></div>
<div class="card"><div class="label">Kontostand</div><div id="money" class="value">0 $</div></div>
<div class="card"><div class="label">Koordinaten</div><div id="coords" class="value">0, 0, 0</div></div>
<div class="card"><div class="label">ID</div><div class="value" style="font-size:14px;overflow-wrap:anywhere">${MC_UUID}</div></div>
<div class="card"><div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px"><div class="label">Version</div><div id="versionValue" class="value" style="margin-top:0">${APP_VERSION}</div></div></div>
</div>
<div id="auth" class="card auth hidden"><b>Microsoft-Anmeldung erforderlich</b><p>Öffne die angezeigte Microsoft-Seite und
gib den Code ein.</p><p><a id="authLink" href="https://microsoft.com/devicelogin" target="_blank" rel="noopener noreferrer">Microsoft-Anmeldeseite öffnen</a></p><div
id="authCode" class="value"></div></div>
<div class="card section" id="control"><h2>Steuerung</h2><div class="actions">
<button class="btn primary" data-action="start"><span aria-hidden="true">▶</span> Ein</button><button class="btn danger" data-action="stop"><span aria-hidden="true">■</span> Aus</
button><button class="btn" data-action="reconnect"><span aria-hidden="true">↻</span> Neu verbinden</button><button class="btn" data-action="home"><span aria-hidden="true">⌂</span> Home
AFK</button><button class="btn" data-action="run"><span aria-hidden="true">➜</span> Laufen</button><button class="btn danger" data-action="stoprun"><span aria-hidden="true">■</span> Laufen
stoppen</button><button class="btn" data-action="mc-login" type="button">MC Anmeldung</button>
</div></div>
<div class="card section" id="chatPanel"><h2>Minecraft-Chat</h2><div id="chat" class="chat"></div><div class="forms" style="margin-top:
10px"><input id="chatInput" maxlength="256" placeholder="/spawn oder /say Hallo"><button class="btn primary"
id="chatSend">Senden</button></div></div>
<div class="card section" id="moneyPanel"><h2>Geld senden</h2><div class="forms"><input id="moneyInput" inputmode="decimal"
placeholder="Betrag, z. B. 500"><button class="btn primary" id="moneySend">Senden</button></div><div class="sub"
style="margin-top:8px">Ziel: !FrozenBoar16433 · Über 4.999 $ wird automatisch bestätigt.</div></div>
<div class="card section" id="commandPanel"><h2>Minecraft-Befehl</h2><div class="forms"><input id="commandInput" maxlength="256"
placeholder="z. B. /spawn oder /money"><button class="btn" id="commandSend">Ausführen</button></div></div>
<div class="card section" id="eventsPanel"><h2>Ereignisse</h2><div id="events" class="events"></div></div>
<div class="sub logout">Automatische Aktualisierung alle 2 Sekunden.</div>
</main><div id="toast" class="toast"></div>
<script>
const $=id=>document.getElementById(id);let lastChatSignature='',lastEventSignature='';
document.addEventListener('click',event=>{
 const target=event.target.closest('button,a[role="button"],input[type="submit"]');
 if(!target||target.disabled)return;
 target.classList.remove('bb-flash');
 void target.offsetWidth;
 target.classList.add('bb-flash');
 window.setTimeout(()=>target.classList.remove('bb-flash'),460);
},{capture:true});

function toast(text){const t=$('toast');t.textContent=text;t.style.display='block';clearTimeout(window.__toast);window.
__toast=setTimeout(()=>t.style.display='none',2800)}
function fmtTime(s){return new Date(s).toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit',second:'2-digit'})}
function render(d){const statusValue=$('statusValue');if(statusValue){statusValue.textContent=d.starting?'Verbinde...':(d.online?'Online':'Offline');statusValue.className='value '+(d.online?'online':'offline');}const discordStatus=$('discordStatus');if(discordStatus){discordStatus.textContent=d.discordConnected?'Verbunden':'Nicht verbunden';discordStatus.className='value '+(d.discordConnected?'online':'offline');discordStatus.title=d.discordBot||'';}document.querySelectorAll('[data-action="start"]').forEach(b=>{b.classList.toggle('state-selected',!!d.online);b.setAttribute('aria-pressed',String(!!d.online));});document.querySelectorAll('[data-action="stop"]').forEach(b=>{b.classList.toggle('state-selected',!d.online&&!d.starting);b.setAttribute('aria-pressed',String(!d.online&&!d.starting));});$('uptime').textContent=d.uptime;$('money').textContent=d.moneyFormatted;$(
'coords').textContent=d.coordinatesFormatted;
if(d.auth&&d.auth.status==='ready'){$('auth').classList.remove('hidden');$('auth').querySelector('b').textContent='Microsoft-Anmeldung erfolgreich';$('auth').querySelector('p').textContent='Dein Microsoft-/Xbox-Konto ist verbunden. Klicke jetzt auf „Ein“, um den Minecraft-Bot zu starten.';$('authLink').classList.add('hidden');$('authCode').textContent='✓ Erfolgreich angemeldet';}else if(d.auth&&d.auth.userCode){$('auth').classList.remove('hidden');$('auth').querySelector('b').textContent='Microsoft-Anmeldung erforderlich';$('auth').querySelector('p').textContent='Öffne die angezeigte Microsoft-Seite und gib den Code ein.';$('authLink').classList.remove('hidden');$('authCode').textContent=d.auth.userCode;}else if(d.auth&&d.auth.status==='error'){$('auth').classList.remove('hidden');$('auth').querySelector('b').textContent='Microsoft-Anmeldung fehlgeschlagen';$('auth').querySelector('p').textContent=d.auth.error||'Bitte erneut anmelden.';$('authLink').classList.remove('hidden');$('authCode').textContent='';}else{$('auth').classList.add('hidden');}
const chatSignature=d.chat.length?d.chat.map(x=>String(x.time)+'|'+String(x.source)+'|'+String(x.message)).join('\n'):'';if(chatSignature!==lastChatSignature){const chatNode=$('chat');const nearBottom=chatNode.scrollHeight-chatNode.scrollTop-chatNode.clientHeight<70;const oldScrollTop=chatNode.scrollTop;chatNode.innerHTML=d.chat.map(x=>'<div class="line"><span class="time">'+fmtTime(x.time)+'</span> <span class="name">'+formatMinecraftText(x.source)+'</span><span class="chat-separator">:</span> <span class="chat-message">'+formatMinecraftText(x.message)+'</span></div>').join('');if(nearBottom)chatNode.scrollTop=chatNode.scrollHeight;else chatNode.scrollTop=oldScrollTop;lastChatSignature=chatSignature;}
const eventSignature=d.events.length?d.events.map(x=>String(x.time)+'|'+String(x.type)+'|'+String(x.message)).join('\n'):'';if(eventSignature!==lastEventSignature){$('events').innerHTML=d.events.slice().reverse().map(x=>'<div class="event '+escapeHtml(x.type)+'"><span class="time">'+fmtTime(x.time)+'</span> '+escapeHtml(x.message)+'</div>').join('');lastEventSignature=eventSignature;}
const terminalOutput=$('fr-terminal-output');if(terminalOutput){const nearBottom=terminalOutput.scrollHeight-terminalOutput.scrollTop-terminalOutput.clientHeight<70;const terminalSignature=eventSignature;if(terminalSignature!==window.__frTerminalSignature){terminalOutput.innerHTML=d.events.length?d.events.slice(-120).map(x=>{const type=['error','success','warning','auth'].includes(x.type)?x.type:'info';return '<div class="fr-terminal-line '+type+'"><span class="fr-terminal-time">'+fmtTime(x.time)+'</span><span class="fr-terminal-type">['+escapeHtml(String(type).toUpperCase())+']</span><span class="fr-terminal-message">'+escapeHtml(x.message)+'</span></div>';}).join(''):'<div class="fr-terminal-empty">Noch keine Bot-Ausgaben. Starte den Bot, um Live-Meldungen zu sehen.</div>';window.__frTerminalSignature=terminalSignature;if(nearBottom)terminalOutput.scrollTop=terminalOutput.scrollHeight;}$('fr-terminal-count').textContent=d.events.length+' Meldungen';$('fr-terminal-state').textContent=d.online?'MINECRAFT ONLINE':d.starting?'VERBINDET':'BEREIT';}
}
function formatMinecraftText(value){const colors={'0':'#000000','1':'#0000AA','2':'#00AA00','3':'#00AAAA','4':'#AA0000','5':'#AA00AA','6':'#FFAA00','7':'#AAAAAA','8':'#555555','9':'#5555FF','a':'#55FF55','b':'#55FFFF','c':'#FF5555','d':'#FF55FF','e':'#FFFF55','f':'#FFFFFF'};let state={color:null,bold:false,italic:false,under:false,strike:false};let out='',part='';const flush=()=>{if(!part)return;let style='';if(state.color)style+='color:'+state.color+';';if(state.bold)style+='font-weight:700;';if(state.italic)style+='font-style:italic;';let dec=[];if(state.under)dec.push('underline');if(state.strike)dec.push('line-through');if(dec.length)style+='text-decoration:'+dec.join(' ')+';';out+=style?'<span style="'+style+'">'+escapeHtml(part)+'</span>':escapeHtml(part);part='';};const s=String(value??'');for(let i=0;i<s.length;i++){if(s[i]==='§'&&i+1<s.length){const code=s[++i].toLowerCase();if(!/[0-9a-fk-or]/.test(code)){part+='§'+code;continue;}flush();if(colors[code])state={color:colors[code],bold:false,italic:false,under:false,strike:false};else if(code==='r')state={color:null,bold:false,italic:false,under:false,strike:false};else if(code==='l')state.bold=true;else if(code==='o')state.italic=true;else if(code==='n')state.under=true;else if(code==='m')state.strike=true;else if(code==='k'){}continue;}part+=s[i];}flush();return out;}
function escapeHtml(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[
c]))}
async function api(path,body,extraHeaders){
 const r=await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','Accept':'application/json',...(extraHeaders||{})},body:JSON.stringify(body||{})});
 const d=await r.json().catch(()=>({error:'Serverantwort konnte nicht gelesen werden (HTTP '+r.status+')'}));
 if(r.status===401){location.href='/login';return null}
 if(!r.ok)throw new Error(d.error||('Aktion fehlgeschlagen (HTTP '+r.status+')'));
 return d;
}
async function refresh(){
 try{
  const r=await fetch('/api/status',{credentials:'same-origin',cache:'no-store',headers:{'Accept':'application/json'}});
  if(r.status===401){location.href='/login';return}
  if(!r.ok)throw new Error('Status konnte nicht geladen werden (HTTP '+r.status+')');
  render(await r.json());
 }catch(e){toast('Verbindungsfehler: '+(e.message||'Unbekannter Fehler'));}
}
for(const b of document.querySelectorAll('[data-action]')){
 b.type='button';
 b.addEventListener('click',async()=>{
  if(b.dataset.busy==='1')return;
  const a=b.dataset.action;
  const labels={start:'Ein',stop:'Aus',reconnect:'Neu verbinden',home:'Home AFK',run:'Laufen',stoprun:'Laufen stoppen','mc-login':'MC Anmeldung'};
  const routes={start:'/api/minecraft/start',stop:'/api/minecraft/stop',reconnect:'/api/minecraft/reconnect',home:'/api/minecraft/home',run:'/api/minecraft/run',stoprun:'/api/minecraft/stoprun','mc-login':'/api/minecraft/auth'};
  if(a==='mc-login'){const auth=$('auth');if(auth){auth.classList.remove('hidden');auth.querySelector('b').textContent='Microsoft-Anmeldung wird vorbereitet…';$('authCode').textContent='Code wird angefordert…';$('authLink').href='https://microsoft.com/devicelogin';$('authLink').textContent='Microsoft-Anmeldeseite öffnen';}}
  const original=b.textContent.trim();
  b.dataset.busy='1';b.disabled=true;b.textContent='Bitte warten…';
  toast('Befehl wird gesendet: '+(labels[a]||a));
  try{
   if(!routes[a])throw new Error('Unbekannter Button-Befehl: '+a);
   const result=await api(routes[a],{},a==='mc-login'?{'x-frozenrun-confirm':'yes'}:{});
   if(a==='mc-login'){
    if(result?.auth?.userCode){$('auth').classList.remove('hidden');$('authCode').textContent=result.auth.userCode;}
    toast(result?.authReady?'Microsoft-Anmeldung ist bereits aktiv.':'Microsoft-Anmeldung gestartet. Bitte den angezeigten Code bestätigen.');
   }else toast(labels[a]+' erfolgreich ausgeführt.');
   await refresh();
  }catch(e){toast('Fehler bei '+(labels[a]||a)+': '+(e.message||'Unbekannter Fehler'));}
  finally{b.dataset.busy='0';b.disabled=false;b.textContent=original;}
 });
}
$('chatSend').addEventListener('click',async()=>{try{const value=$('chatInput').value.trim();if(!value)throw new Error('Bitte einen /Befehl eingeben.');if(!value.startsWith('/'))throw new Error('Nur Befehle mit / sind erlaubt.');if(value.length>256)throw new Error('Befehl ist zu lang (max. 256 Zeichen).');await api('/api/minecraft/chat',{message:value});$('chatInput').value='';toast('Minecraft-Befehl gesendet: '+value);await refresh()}catch(e){toast(e.message)}});
$('moneySend').addEventListener('click',async()=>{try{const v=$('moneyInput').value;await api('/api/minecraft/pay',{amount:
v});$('moneyInput').value='';toast('Geld gesendet');await refresh()}catch(e){toast(e.message)}});
$('commandSend').addEventListener('click',async()=>{try{const v=$('commandInput').value;await api('/api/minecraft/command',{
command:v});$('commandInput').value='';toast('Befehl ausgeführt');await refresh()}catch(e){toast(e.message)}});
$('chatInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('chatSend').click()}});$('moneyInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('moneySend').click()}});$('commandInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('commandSend').click()}});
// Abmelden: genau ein nativer POST. Der Server beendet die Session und antwortet mit 303 zum Login.
const logoutForm=document.getElementById('logoutForm');
if(logoutForm){
  logoutForm.method='POST';
  logoutForm.action='/api/logout';
  logoutForm.removeAttribute('onsubmit');
  const logoutButton=logoutForm.querySelector('#logout');
  if(logoutButton)logoutButton.type='submit';
}
refresh();setInterval(refresh,2000);
</script>
<style>
/* FrozenRun: Live-Bildschirm */
.fr-screen{display:grid;grid-template-columns:minmax(0,1fr) 260px;gap:14px}
.fr-viewer{position:relative;overflow:hidden;border:1px solid #263451;border-radius:18px;background:#070b14;min-height:430px}
.fr-viewer canvas{display:block;width:100%;height:100%;min-height:430px;touch-action:none}
.fr-view-overlay{position:absolute;inset:0;pointer-events:none}
.fr-view-top{position:absolute;left:14px;right:14px;top:12px;display:flex;justify-content:space-between;gap:10px;font-size:12px}
.fr-view-badge{background:rgba(7,11,20,.78);border:1px solid #33415f;border-radius:10px;padding:8px 10px;backdrop-filter:blur(6px)}
.fr-crosshair{position:absolute;left:50%;top:50%;width:18px;height:18px;transform:translate(-50%,-50%)}
.fr-crosshair:before,.fr-crosshair:after{content:"";position:absolute;background:rgba(255,255,255,.75)}
.fr-crosshair:before{width:18px;height:1px;left:0;top:9px}.fr-crosshair:after{height:18px;width:1px;left:9px;top:0}
.fr-view-side .value{font-size:18px}
.fr-view-note{font-size:13px;color:#8290ad;line-height:1.5}
.fr-compass{height:120px;display:grid;place-items:center;border:1px solid #263451;border-radius:14px;background:#0d1424;margin-top:10px;position:relative;overflow:hidden}
.fr-compass-ring{width:82px;height:82px;border:1px solid #455575;border-radius:50%;position:relative}
.fr-compass-ring span{position:absolute;font-size:11px;color:#aab5cc;font-weight:800}
.fr-compass-n{left:50%;top:5px;transform:translateX(-50%)}.fr-compass-s{left:50%;bottom:5px;transform:translateX(-50%)}
.fr-compass-w{left:7px;top:50%;transform:translateY(-50%)}.fr-compass-e{right:7px;top:50%;transform:translateY(-50%)}
.fr-compass-arrow{position:absolute;left:50%;top:50%;width:3px;height:34px;background:#ff707d;transform-origin:50% 100%;border-radius:3px 3px 0 0}
@media(max-width:850px){.fr-screen{grid-template-columns:1fr}.fr-view-side{display:grid;grid-template-columns:repeat(2,1fr);gap:10px}.fr-view-side .card{min-width:0}.fr-compass{margin-top:0}}
@media(max-width:560px){.fr-viewer,.fr-viewer canvas{min-height:320px}.fr-view-side{grid-template-columns:1fr}}

/* Block Bande: Tabs + responsives Steuerungs-Layout */
.fr-tabs{display:flex;gap:0;flex:1;min-width:220px;align-self:stretch;border:3px solid #202020;border-radius:6px;background:#d5d5d5;overflow:hidden}
.fr-tab{flex:1;background:#e8e8e8;border:0;border-right:2px solid #202020;color:#171717;border-radius:0;padding:10px 12px;font-weight:800;cursor:pointer;font-family:inherit;font-size:16px}.fr-tab:last-child{border-right:0}.fr-tab.active{background:#aaa;color:#171717;box-shadow:inset 0 0 0 2px #777}
.fr-panel{display:none}
.fr-panel.active{display:block}
.wrap{padding-bottom:16px}
.fr-control-layout{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start}
.fr-command textarea{width:100%;min-height:120px;resize:vertical;background:#0d1424;color:#fff;border:1px solid #2c3957;border-radius:12px;padding:12px;font:inherit}
.fr-command .forms{grid-template-columns:1fr}
.fr-note{font-size:13px;color:#333;line-height:1.45;margin-top:8px}.fr-app-layout{display:grid;grid-template-columns:minmax(180px,220px) minmax(0,1fr);gap:18px;align-items:start}.fr-sidebar{min-width:0}.fr-sidebar .card{height:100%}.fr-app-layout .card.section{margin-top:0}.fr-control-layout>.card{min-width:0}.fr-main-panels .card{margin-bottom:14px}.fr-main-panels .chat{height:min(48vh,440px);min-height:260px}.fr-tabs{order:0}.top{flex-wrap:wrap;align-items:center}.fr-tabs{flex-basis:100%;width:100%;min-height:48px}.fr-sidebar .card{padding:12px}.fr-sidebar .grid>div{padding:0;border:0;border-bottom:1px solid #aaa;border-radius:0;background:transparent}.fr-sidebar .grid>div:last-child{border-bottom:0}.fr-main-panels{min-width:0}.fr-main-panels>.fr-panel{margin-top:0}.fr-sidebar .label{font-size:15px}.fr-sidebar .value{font-size:18px}.top .title{flex-shrink:0}.top .sub{display:none}
@media(max-width:950px){.fr-control-layout{grid-template-columns:1fr 1fr}.fr-command{grid-column:1/-1}}
@media(max-width:850px){.fr-app-layout{grid-template-columns:1fr}.fr-sidebar .grid{grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}.fr-sidebar .grid>div{border-bottom:0;border-right:1px solid #aaa;padding:4px}.fr-sidebar .grid>div:last-child{border-right:0}.fr-sidebar .card{height:auto}}
@media(max-width:700px){.wrap{padding:12px}.top{align-items:flex-start}.fr-control-layout{grid-template-columns:1fr}.fr-command{grid-column:auto}.fr-tabs{width:100%;min-width:0}.fr-tab{padding:9px 5px;font-size:14px}.fr-app-layout{grid-template-columns:1fr}.fr-sidebar .grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.fr-sidebar .grid>div{border-bottom:0;border-right:1px solid #aaa;padding:4px}.fr-sidebar .grid>div:nth-child(even){border-right:0}.top .title{font-size:24px}}
/* Seiten-Scroll sperren: Dashboard bleibt im Viewport, interne Bereiche bleiben bedienbar */
html,body{width:100%!important;height:100%!important;min-height:100%!important;margin:0!important;overflow:hidden!important;overscroll-behavior:none!important}
body{position:relative!important;touch-action:pan-x pan-y}
.wrap{height:100vh!important;height:100dvh!important;max-height:100vh!important;max-height:100dvh!important;overflow:hidden!important;overscroll-behavior:none!important}
.fr-app-layout,.fr-sidebar,.fr-main-panels,.fr-panel,#fr-panel-chat .chat{overscroll-behavior:contain!important}
.fr-sidebar,.fr-main-panels,.fr-panel,#fr-panel-chat .chat{min-height:0!important}
@supports (-webkit-touch-callout:none){html,body{overflow:hidden!important;overscroll-behavior:none!important}.wrap{height:100%!important;max-height:100%!important}}
</style>
<script>
document.addEventListener('DOMContentLoaded',function(){
  const wrap=document.querySelector('.wrap');
  if(!wrap || wrap.dataset.frLayoutReady==='1') return;
  const top=wrap.querySelector('.top');
  const stats=wrap.querySelector('#status.grid, .grid');
  // Robuste Zuordnung über feste IDs statt über sichtbare Überschriften.
  const chatCard=wrap.querySelector('#chatPanel');
  const controlCard=wrap.querySelector('#control');
  const moneyCard=wrap.querySelector('#moneyPanel');
  const commandCard=wrap.querySelector('#commandPanel');
  const eventsCard=wrap.querySelector('#eventsPanel');
  if(!top||!stats||!chatCard||!controlCard||!moneyCard||!commandCard||!eventsCard)return;
  wrap.dataset.frLayoutReady='1';

  const oldNav=wrap.querySelector('.dashboard-tabs');
  if(oldNav)oldNav.remove();
  const screenTab=document.createElement('button');
  screenTab.type='button';screenTab.className='fr-tab';screenTab.textContent='Bildschirm';screenTab.dataset.frTab='screen';
  const chatTab=document.createElement('button');
  chatTab.type='button';chatTab.className='fr-tab';chatTab.textContent='Chat';chatTab.dataset.frTab='chat';
  const controlTab=document.createElement('button');
  controlTab.type='button';controlTab.className='fr-tab active';controlTab.textContent='Steuerung';controlTab.dataset.frTab='control';
  const tabs=document.createElement('nav');
  tabs.className='fr-tabs';tabs.setAttribute('aria-label','Bereiche');
  tabs.append(controlTab,chatTab,screenTab);

  const screenPanel=document.createElement('section');
  screenPanel.className='fr-panel';screenPanel.id='fr-panel-screen';
  screenPanel.innerHTML='<div class="fr-viewer"><canvas id="fr-viewCanvas" aria-label="Minecraft-Bildschirmansicht"></canvas><div class="fr-view-overlay"><div class="fr-view-top"><span class="fr-view-badge" id="fr-viewStatus">3D-Ansicht wird geladen…</span><span class="fr-view-badge">Bot: <strong id="fr-viewBot">Offline</strong></span></div><div class="fr-view-badge" style="position:absolute;left:14px;bottom:14px">Position: <strong id="fr-viewPos">0, 0, 0</strong> · Blick: <strong id="fr-viewRot">0° / 0°</strong></div><div class="fr-crosshair"></div></div></div>';

  const chatPanel=document.createElement('section');
  chatPanel.className='fr-panel';chatPanel.id='fr-panel-chat';chatPanel.appendChild(chatCard);
  const controlPanel=document.createElement('section');
  controlPanel.className='fr-panel active';controlPanel.id='fr-panel-control';
  const controls=document.createElement('div');controls.className='fr-control-area';
  controlCard.classList.add('fr-control-card');
  const commandTitle=commandCard.querySelector('h2');if(commandTitle)commandTitle.remove();
  commandCard.classList.add('fr-command');
  const commandInput=commandCard.querySelector('#commandInput');if(commandInput)commandInput.placeholder='/Befehl';
  const commandButton=commandCard.querySelector('#commandSend');if(commandButton)commandButton.textContent='↵';
  controls.appendChild(controlCard);
  controlPanel.append(controls,commandCard);

  const sidebar=document.createElement('aside');sidebar.className='fr-sidebar';
  const values=Array.from(stats.children);
  const money=values.find(el=>el.querySelector('#money'));
  const uptime=values.find(el=>el.querySelector('#uptime'));
  const coords=values.find(el=>el.querySelector('#coords'));
  const status=values.find(el=>el.querySelector('#statusValue'));
  stats.id='fr-status-list';
  stats.replaceChildren(...[money,uptime,coords,status].filter(Boolean));
  sidebar.appendChild(stats);
  const version=document.createElement('div');version.className='fr-version';const versionLabel=document.createElement('span');versionLabel.textContent='Version';const versionNumber=document.createElement('strong');versionNumber.textContent='${APP_VERSION}';version.append(versionLabel,document.createTextNode(' '),versionNumber);sidebar.appendChild(version);

  const auth=wrap.querySelector('#auth');
  const appLayout=document.createElement('div');appLayout.className='fr-app-layout';
  const mainPanels=document.createElement('div');mainPanels.className='fr-main-panels';
  mainPanels.append(controlPanel,chatPanel,screenPanel);
  // Layout direkt unter dem Header platzieren; explizite Basiswerte vermeiden kollabierte Bereiche in Safari/iPad.
  top.insertAdjacentElement('afterend',appLayout);
  appLayout.append(sidebar,mainPanels);
  appLayout.style.cssText='display:grid;grid-template-columns:minmax(145px,25%) minmax(0,1fr);gap:12px;width:100%;height:calc(100% - 64px);min-height:0;max-height:calc(100% - 64px);box-sizing:border-box;position:relative;visibility:visible;opacity:1;overflow:hidden;';
  sidebar.style.cssText='display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;visibility:visible;opacity:1;';
  mainPanels.style.cssText='display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;overflow:hidden;visibility:visible;opacity:1;';
  controlPanel.style.cssText='display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;visibility:visible;opacity:1;';
  chatPanel.style.cssText='display:none;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;visibility:visible;opacity:1;';
  screenPanel.style.cssText='display:none;flex-direction:column;flex:1 1 auto;min-width:0;min-height:0;visibility:visible;opacity:1;';
  controls.style.cssText='display:flex;flex:1 1 auto;min-height:0;align-items:flex-start;justify-content:center;overflow:hidden;';
  controlCard.style.cssText='display:flex;flex-direction:column;flex:1 1 auto;min-width:0;min-height:240px;visibility:visible;opacity:1;';
  const actionsNode=controlCard.querySelector('.actions');
  if(actionsNode)actionsNode.style.cssText='display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;width:min(100%,560px);margin:12px auto;';
  controlCard.querySelectorAll('.actions button').forEach(button=>button.style.cssText='display:block;min-height:46px;width:100%;color:#171717;background:rgba(235,240,255,.9);border:2px solid #202020;border-radius:6px;font-weight:800;cursor:pointer;');
  commandCard.style.cssText='display:block;flex:0 0 auto;width:100%;min-height:44px;visibility:visible;opacity:1;';
  chatCard.style.cssText='display:flex;flex-direction:column;flex:1 1 auto;min-height:280px;visibility:visible;opacity:1;';
  const chatNode=chatCard.querySelector('#chat');
  if(chatNode)chatNode.style.cssText='display:block;flex:1 1 auto;min-height:220px;height:auto;max-height:none;overflow:auto;';
  // Microsoft-Anmeldekarte nicht per Inline-CSS verstecken: render() steuert sie anhand des Device-Codes.
  if(auth)auth.style.removeProperty('display');
  const logoutForm=top.querySelector('#logoutForm');
  const logoutButtonEarly=logoutForm&&logoutForm.querySelector('#logout');
  if(logoutForm)logoutForm.style.cssText='display:flex;align-items:center;margin-left:auto;flex:0 0 auto;';
  if(logoutButtonEarly)logoutButtonEarly.style.cssText='display:block;visibility:visible;opacity:1;min-height:44px;cursor:pointer;';
  const titleNode=top.querySelector('.title');if(titleNode)titleNode.innerHTML='<span style="color:#4779c7">Block</span> <span style="color:#f04444">Bande</span>';
  const subtitle=top.querySelector('.sub');if(subtitle)subtitle.remove();
  top.appendChild(tabs);
  // Ein einziger nativer Formular-POST verhindert konkurrierende Logout-Requests auf Safari/iPad.
  if(logoutForm){
    top.appendChild(logoutForm);
    logoutForm.action='/api/logout';
    logoutForm.method='POST';
    logoutForm.style.pointerEvents='auto';
    logoutForm.style.position='relative';
    logoutForm.style.zIndex='100';
    logoutForm.removeAttribute('onsubmit');
  }
  if(logoutButtonEarly){
    logoutButtonEarly.textContent='Abmelden';
    logoutButtonEarly.type='button';
    logoutButtonEarly.disabled=false;
    // Safari/iPad: Logout nicht von Formular-/Tab-Handlern abhängig machen.
    if(!logoutButtonEarly.dataset.logoutBound){
      logoutButtonEarly.dataset.logoutBound='1';
      logoutButtonEarly.addEventListener('click',async function(event){
        event.preventDefault();
        event.stopPropagation();
        logoutButtonEarly.disabled=true;
        logoutButtonEarly.textContent='Abmelden…';
        try{
          await fetch('/api/logout',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'follow',headers:{'Accept':'application/json,text/html,*/*'}});
        }catch(_){}
        window.location.replace('/login?loggedout=1');
      },true);
    }
  }

  function activate(name){
    const chat=name==='chat',control=name==='control',screen=name==='screen';
    const alreadyActive=(chat&&chatPanel.classList.contains('active'))||(control&&controlPanel.classList.contains('active'))||(screen&&screenPanel.classList.contains('active'));
    if(alreadyActive){ if(screen) requestAnimationFrame(()=>{ if(viewCanvas && renderer) resize3D(); }); return; }
    chatTab.classList.toggle('active',chat);controlTab.classList.toggle('active',control);screenTab.classList.toggle('active',screen);
    chatPanel.classList.toggle('active',chat);controlPanel.classList.toggle('active',control);screenPanel.classList.toggle('active',screen);
    controlPanel.style.display=control?'flex':'none';
    chatPanel.style.display=chat?'flex':'none';
    screenPanel.style.display=screen?'flex':'none';
    if(screen) requestAnimationFrame(()=>{ if(viewCanvas && renderer) resize3D(); });
  }
  chatTab.addEventListener('click',()=>activate('chat'));
  controlTab.addEventListener('click',()=>activate('control'));
  screenTab.addEventListener('click',()=>activate('screen'));
const viewCanvas=document.getElementById('fr-viewCanvas');
  const viewStatus=document.getElementById('fr-viewStatus');
  const viewPos=document.getElementById('fr-viewPos');
  const viewRot=document.getElementById('fr-viewRot');
  const viewBot=document.getElementById('fr-viewBot');
  const compassArrow=document.getElementById('fr-compassArrow');
  let viewState={position:{x:0,y:0,z:0},rotation:{yaw:0,pitch:0,headYaw:0},online:false};
  let three=null,scene=null,camera=null,renderer=null,worldGroup=null,surfaceGroup=null,surfaceMesh=null,botMarker=null,raf=0;

  function dispose3D(){
    if(raf) cancelAnimationFrame(raf);
    raf=0;
    if(renderer){renderer.dispose();renderer=null;}
    three=null;scene=null;camera=null;renderer=null;worldGroup=null;surfaceGroup=null;surfaceMesh=null;botMarker=null;
  }

  async function init3D(){
    if(!viewCanvas || renderer) return;
    try{
      three=await import('https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js');
      scene=new three.Scene();
      scene.background=new three.Color(0x182b4a);
      scene.fog=new three.Fog(0x182b4a,28,110);

      camera=new three.PerspectiveCamera(70,1,0.05,160);
      camera.position.set(0,1.65,0);

      renderer=new three.WebGLRenderer({canvas:viewCanvas,antialias:true,preserveDrawingBuffer:false});
      renderer.setPixelRatio(Math.min(window.devicePixelRatio||1,2));
      renderer.outputColorSpace=three.SRGBColorSpace;

      const hemi=new three.HemisphereLight(0xbfdcff,0x38452f,2.2);
      scene.add(hemi);
      const sun=new three.DirectionalLight(0xffffff,2.4);
      sun.position.set(20,40,15);
      scene.add(sun);

      worldGroup=new three.Group();
      scene.add(worldGroup);
      surfaceGroup=new three.Group();
      worldGroup.add(surfaceGroup);

      // Sichtbarer Fallback, bis echte Chunk-Daten vom Server eintreffen.
      // Er verhindert eine leere/dunkle Ansicht, behauptet aber nicht, ein Screenshot zu sein.
      const fallbackGroup=new three.Group();
      worldGroup.add(fallbackGroup);
      const fallbackGround=new three.Mesh(
        new three.PlaneGeometry(160,160),
        new three.MeshLambertMaterial({color:0x527a45})
      );
      fallbackGround.rotation.x=-Math.PI/2;
      fallbackGround.position.y=-1;
      fallbackGroup.add(fallbackGround);
      const fallbackGrid=new three.GridHelper(160,80,0xb9d4a4,0x79976b);
      fallbackGrid.position.y=-0.98;
      fallbackGroup.add(fallbackGrid);
      window.__frViewFallback=fallbackGroup;

      const cubeGeo=new three.BoxGeometry(1,1,1);
      const botMaterial=new three.MeshLambertMaterial({color:0x6d5dfc});
      const headMaterial=new three.MeshLambertMaterial({color:0xd7b38a});

      botMarker=new three.Group();
      const body=new three.Mesh(new three.BoxGeometry(.65,1.25,.38),botMaterial);
      body.position.y=.7;
      botMarker.add(body);
      const head=new three.Mesh(new three.BoxGeometry(.55,.55,.55),headMaterial);
      head.position.y=1.6;
      botMarker.add(head);
      worldGroup.add(botMarker);

      resize3D();

      render3D();
      viewStatus.textContent='3D-Ansicht · Live';
    }catch(e){
      console.error('3D-Ansicht konnte nicht geladen werden:',e);
      viewStatus.textContent='3D-Ansicht konnte nicht geladen werden';
    }
  }

  function resize3D(){
    if(!renderer||!camera||!viewCanvas) return;
    const rect=viewCanvas.getBoundingClientRect();
    const w=Math.max(1,rect.width),h=Math.max(1,rect.height);
    renderer.setSize(w,h,false);
    camera.aspect=w/h;
    camera.updateProjectionMatrix();
  }

  function updateSurface(blocks){
    if(!surfaceGroup || !three) return;
    if(surfaceMesh){
      surfaceGroup.remove(surfaceMesh);
      surfaceMesh.geometry.dispose();
      surfaceMesh.material.dispose();
      surfaceMesh=null;
    }
    const list=Array.isArray(blocks)?blocks:[];
    const fallback=window.__frViewFallback;
    if(fallback) fallback.visible=list.length===0;
    if(!list.length) return;
    const geometry=new three.BoxGeometry(1,1,1);
    const material=new three.MeshLambertMaterial({color:0xffffff,vertexColors:true});
    surfaceMesh=new three.InstancedMesh(geometry,material,list.length);
    const dummy=new three.Object3D();
    const color=new three.Color();
    list.forEach((b,i)=>{
      dummy.position.set(Number(b.x)||0,(Number(b.y)||0)+0.5,Number(b.z)||0);
      dummy.rotation.set(0,0,0);
      dummy.scale.set(1,1,1);
      dummy.updateMatrix();
      surfaceMesh.setMatrixAt(i,dummy.matrix);
      color.set(b.color||'#8a8f98');
      surfaceMesh.setColorAt(i,color);
    });
    surfaceMesh.instanceMatrix.needsUpdate=true;
    if(surfaceMesh.instanceColor) surfaceMesh.instanceColor.needsUpdate=true;
    surfaceGroup.add(surfaceMesh);
  }

  function render3D(){
    if(!renderer||!scene||!camera) return;
    const p=viewState.position||{x:0,y:0,z:0};
    const r=viewState.rotation||{yaw:0,pitch:0};
    const x=Number(p.x)||0, y=Number(p.y)||0, z=Number(p.z)||0;
    const fallback=window.__frViewFallback;
    if(fallback){ fallback.position.set(x,y,z); }
    const yaw=(Number(r.yaw)||0)*Math.PI/180;
    const pitch=(Number(r.pitch)||0)*Math.PI/180;

    // The browser camera follows the bot's live position and rotation.
    camera.position.set(x,y+1.62,z);
    camera.rotation.order='YXZ';
    camera.rotation.y=-yaw;
    camera.rotation.x=pitch;

    if(botMarker){
      botMarker.position.set(x, y, z);
      botMarker.rotation.y=-yaw;
    }
    renderer.render(scene,camera);
    raf=requestAnimationFrame(render3D);
  }

  async function refreshView(){
    try{
      const r=await fetch('/api/view',{cache:'no-store'});
      if(r.status===401){location.href='/login';return;}
      const d=await r.json();
      viewState=d;
      updateSurface(d.world&&d.world.blocks);
      const p=d.position||{x:0,y:0,z:0};
      const ro=d.rotation||{yaw:0,pitch:0};
      viewPos.textContent=[p.x,p.y,p.z].map(v=>Math.round(Number(v)||0)).join(', ');
      viewRot.textContent=Math.round(Number(ro.yaw)||0)+'° / '+Math.round(Number(ro.pitch)||0)+'°';
      viewBot.textContent=d.online?'Online':'Offline';
      viewStatus.textContent=d.online
        ? ((d.world&&d.world.blocks&&d.world.blocks.length)?'3D-Welt · Live':'3D-Welt · Warte auf Chunks')
        : '3D-Welt · Bot offline';
      const yaw=Number(ro.yaw)||0;
      compassArrow.style.transform='translate(-50%,-100%) rotate('+yaw+'deg)';
    }catch(e){
      viewStatus.textContent='Ansicht nicht erreichbar';
    }
  }

  window.addEventListener('resize',resize3D);
  if(typeof ResizeObserver!=='undefined' && viewCanvas){ const viewerObserver=new ResizeObserver(()=>resize3D()); viewerObserver.observe(viewCanvas.parentElement); }
  init3D();
  refreshView();
  setInterval(refreshView,500);
});
</script>

<style>
/* Stabiler Fallback für iPad Safari und Desktop: der Hauptbereich darf nicht auf 0 px kollabieren. */
html,body{width:100%;min-height:100%;margin:0}
body{overflow:auto!important}
.wrap{display:flex!important;flex-direction:column!important;width:100%!important;max-width:none!important;height:auto!important;min-height:100dvh!important;margin:0!important;padding:0!important;gap:0!important;overflow:visible!important}
.wrap>.top{display:flex!important;flex-wrap:nowrap!important;align-items:stretch!important;flex:0 0 auto!important;min-height:68px!important;width:100%!important}
.wrap>.top>div:first-child{display:flex!important;align-items:center!important;flex:1 1 auto!important;min-width:0!important}
.wrap>.top .title{white-space:normal!important;line-height:1.1!important}
.wrap>.top #logout{display:block!important;visibility:visible!important;opacity:1!important;flex:0 0 auto!important;align-self:center!important;order:5!important;grid-column:auto!important;min-height:44px!important;padding:8px 12px!important;cursor:pointer!important}
.wrap>.top .fr-tabs{display:flex!important;flex:0 1 auto!important;min-width:0!important;max-width:100%!important}
.wrap>.top .fr-tab{display:block!important;visibility:visible!important;opacity:1!important;flex:1 1 0!important;min-width:0!important;padding:10px clamp(5px,1vw,16px)!important;white-space:normal!important;text-align:center!important}
.wrap>.fr-app-layout{display:grid!important;grid-template-columns:minmax(150px,25%) minmax(0,1fr)!important;flex:1 0 auto!important;width:100%!important;height:calc(100dvh - 80px)!important;min-height:480px!important;margin:0!important;overflow:visible!important}
.wrap>.fr-app-layout>.fr-sidebar{display:flex!important;visibility:visible!important;opacity:1!important;min-width:0!important}
.wrap>.fr-app-layout>.fr-sidebar #fr-status-list{display:flex!important;visibility:visible!important;opacity:1!important}
.wrap>.fr-app-layout>.fr-main-panels{display:flex!important;flex-direction:column!important;min-width:0!important;min-height:0!important;height:100%!important;overflow:visible!important}
.wrap>.fr-app-layout .fr-panel{display:none!important;width:100%!important;min-width:0!important;min-height:0!important;margin:0!important}
.wrap>.fr-app-layout .fr-panel.active{display:flex!important;flex:1 1 auto!important;flex-direction:column!important;height:100%!important;min-height:0!important;overflow:visible!important}
#fr-panel-control .fr-control-area{display:flex!important;flex:1 1 auto!important;min-height:250px!important;height:auto!important;overflow:visible!important}
#fr-panel-control #control{display:flex!important;flex:1 1 auto!important;flex-direction:column!important;min-height:250px!important;visibility:visible!important;opacity:1!important}
#fr-panel-control #control .actions{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:12px!important;width:min(100%,560px)!important;margin:12px auto!important}
#fr-panel-control #control .actions button{display:block!important;visibility:visible!important;opacity:1!important;min-height:48px!important;width:100%!important;color:#171717!important;background:rgba(235,240,255,.9)!important;border:2px solid #202020!important;border-radius:6px!important;font-weight:800!important;cursor:pointer!important}
#fr-panel-control #commandPanel{display:block!important;visibility:visible!important;opacity:1!important;flex:0 0 auto!important;width:100%!important;margin-top:10px!important}
#fr-panel-chat #chatPanel{display:flex!important;flex:1 1 auto!important;flex-direction:column!important;min-height:0!important;visibility:visible!important;opacity:1!important}
#fr-panel-chat #chat{display:block!important;flex:1 1 auto!important;height:auto!important;min-height:220px!important;max-height:none!important}
#fr-panel-chat .forms,#fr-panel-control .forms{display:grid!important;grid-template-columns:minmax(0,1fr) auto!important;gap:8px!important}
#fr-panel-screen .fr-viewer{display:block!important;flex:1 1 auto!important;height:auto!important;min-height:300px!important}
#fr-panel-screen #fr-viewCanvas{display:block!important;width:100%!important;height:100%!important}
@media(max-width:900px){
 .wrap>.top{flex-wrap:wrap!important}
 .wrap>.top>div:first-child{flex:1 1 100%!important}
 .wrap>.top .fr-tabs{order:3!important;flex:1 1 100%!important}
 .wrap>.top #logout{position:absolute!important;right:8px!important;top:8px!important}
 .wrap>.fr-app-layout{grid-template-columns:minmax(100px,28%) minmax(0,1fr)!important;height:calc(100dvh - 125px)!important;min-height:420px!important}
 .wrap>.top .title{padding-right:95px!important}
 .fr-control-area{padding:8px!important}
}
@media(max-width:560px){
 .wrap>.fr-app-layout{grid-template-columns:minmax(88px,27%) minmax(0,1fr)!important;height:calc(100dvh - 135px)!important;min-height:400px!important}
 #fr-panel-control #control .actions{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:7px!important}
 #fr-panel-control #control .actions button{font-size:14px!important;min-height:44px!important;padding:6px 3px!important}
 .wrap>.top .fr-tab{font-size:14px!important}
}

/* Scroll-Fix: nur die Ansichtsflächen bleiben intern bedienbar; die Seite selbst bleibt auf einen Viewport begrenzt. */
html,body{width:100%!important;height:100%!important;min-height:0!important;margin:0!important;padding:0!important;overflow:hidden!important;overscroll-behavior:none!important}
body{position:fixed!important;inset:0!important}
.wrap{width:100%!important;height:100vh!important;height:100dvh!important;min-height:0!important;max-height:100vh!important;max-height:100dvh!important;overflow:hidden!important}
.wrap>.fr-app-layout{flex:1 1 0!important;height:0!important;min-height:0!important;max-height:none!important;overflow:hidden!important}
.wrap>.fr-app-layout>.fr-sidebar{min-height:0!important;overflow-y:auto!important;overscroll-behavior:contain!important}
.wrap>.fr-app-layout>.fr-main-panels{height:100%!important;min-height:0!important;overflow:hidden!important}
.wrap>.fr-app-layout .fr-panel.active{height:100%!important;min-height:0!important;overflow:hidden!important}
#fr-panel-control .fr-control-area{min-height:0!important;overflow-y:auto!important;overscroll-behavior:contain!important}
#fr-panel-control #control{min-height:0!important}
#fr-panel-chat #chatPanel{min-height:0!important}
#fr-panel-chat #chat{min-height:0!important;overflow-y:auto!important;overscroll-behavior:contain!important}
#fr-panel-screen .fr-viewer{min-height:0!important;overflow:hidden!important}
@media(max-width:900px){
 .wrap>.top{flex:0 0 auto!important}
 .wrap>.fr-app-layout{height:0!important;min-height:0!important;flex:1 1 0!important}
}

/* Außenrahmen entfernen und Header sowie Inhaltsfläche bündig an den Viewport setzen. */
html,body{margin:0!important;padding:0!important;width:100%!important;max-width:100%!important}
body{overflow:hidden!important}
.wrap{margin:0!important;padding:0!important;width:100%!important;max-width:none!important;border:0!important;border-radius:0!important;gap:0!important}
.wrap>.top{margin:0!important;border:0!important;border-bottom:1px solid rgba(32,32,32,.45)!important;border-radius:0!important;box-shadow:none!important}
.wrap>.fr-app-layout{margin:0!important;border:0!important;border-radius:0!important;width:100%!important;max-width:none!important;box-shadow:none!important}
.wrap>.fr-app-layout>.fr-sidebar{border-right:1px solid rgba(32,32,32,.45)!important}
.wrap>.fr-app-layout>.fr-main-panels{margin:0!important}
@supports(padding:env(safe-area-inset-left)){
 html,body{padding:0!important}
 .wrap{padding:0!important}
}
/* iPad und Desktop: sichere Viewport-Höhe, Safe-Area und bedienbare Karten */
html{height:100%;height:-webkit-fill-available}
body{min-height:100%;min-height:-webkit-fill-available}
.wrap{min-height:0;min-height:100dvh}
#logoutForm{flex:0 0 auto;z-index:20}
#logoutForm button{min-height:44px;touch-action:manipulation;cursor:pointer}
@media (hover:none) and (pointer:coarse){
  .wrap{padding:0!important}
  .wrap>.top{padding:calc(10px + env(safe-area-inset-top,0px)) 12px 10px!important;gap:8px!important}
  .dashboard-tabs{display:grid!important;grid-template-columns:repeat(3,minmax(0,1fr))!important;gap:6px!important}
  .dashboard-tabs a,.fr-tab{min-height:44px!important;display:flex!important;align-items:center!important;justify-content:center!important;touch-action:manipulation}
  .wrap>.fr-app-layout{grid-template-columns:minmax(104px,25%) minmax(0,1fr)!important}
  .fr-sidebar{padding:8px 6px!important}
  .fr-main-panels{padding:8px!important}
  .fr-control-card .actions{grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:8px!important;max-width:none!important}
  .fr-control-card .actions>.btn,#fr-panel-control #control .actions button{min-width:0!important;max-width:none!important;min-height:44px!important;padding:8px 4px!important;white-space:normal!important;overflow-wrap:anywhere!important;font-size:clamp(12px,1.8vw,16px)!important}
  #fr-panel-control .forms,#fr-panel-chat .forms{grid-template-columns:minmax(0,1fr) auto!important}
  #fr-panel-control .forms button,#fr-panel-chat .forms button{min-height:44px!important}
}
@media (orientation:portrait) and (max-width:900px){
  .wrap>.top .title{font-size:clamp(18px,4vw,25px)!important}
  .wrap>.fr-app-layout{grid-template-columns:minmax(94px,27%) minmax(0,1fr)!important}
  .fr-sidebar .label{font-size:clamp(11px,1.8vw,14px)!important}
  .fr-sidebar .value{font-size:clamp(12px,2vw,16px)!important;overflow-wrap:anywhere!important}
  .fr-main-panels{padding:5px!important}
  .fr-control-card .actions{grid-template-columns:repeat(2,minmax(0,1fr))!important}
}
@media (max-height:600px){
  .wrap>.top{padding-top:4px!important;padding-bottom:4px!important}
  .fr-main-panels{padding:4px!important}
}

/* Chrome: Seitenscroll der gesamten App verhindern; Panels behalten eigene Scrollbereiche. */
html,body{height:100%!important;min-height:0!important;max-height:100%!important;overflow:hidden!important;overscroll-behavior:none!important}
body{position:fixed!important;inset:0!important}
.wrap{display:flex!important;flex-direction:column!important;width:100%!important;height:100%!important;height:100dvh!important;min-height:0!important;max-height:100%!important;margin:0!important;overflow:hidden!important}
.wrap>.fr-app-layout{flex:1 1 0!important;height:0!important;min-height:0!important;max-height:none!important;overflow:hidden!important}
.fr-sidebar,.fr-main-panels,.fr-panel,.fr-panel.active{min-height:0!important;max-height:100%!important}
.fr-main-panels{overflow:hidden!important}
.fr-sidebar{overflow-y:auto!important;overscroll-behavior:contain!important}
#fr-panel-chat .chat{min-height:0!important;overscroll-behavior:contain!important}

/* Layout abschließen: kein Scrollen der Seite oder der gesamten Karten.
   Nur der Nachrichtenverlauf darf bei vielen Nachrichten intern scrollen. */
html,body{position:fixed!important;inset:0!important;width:100%!important;height:100%!important;min-height:0!important;max-height:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;overscroll-behavior:none!important}
.wrap{position:absolute!important;inset:0!important;display:flex!important;flex-direction:column!important;width:100%!important;height:100%!important;height:100dvh!important;min-height:0!important;max-height:100%!important;margin:0!important;padding:0!important;overflow:hidden!important;gap:0!important}
.wrap>.top{flex:0 0 auto!important;min-height:0!important}
.wrap>.fr-app-layout{flex:1 1 0!important;height:0!important;min-height:0!important;max-height:none!important;overflow:hidden!important}
.wrap>.fr-app-layout>.fr-sidebar{height:100%!important;min-height:0!important;max-height:100%!important;overflow:hidden!important}
.wrap>.fr-app-layout>.fr-main-panels{height:100%!important;min-height:0!important;max-height:100%!important;overflow:hidden!important}
.fr-main-panels .fr-panel,.fr-main-panels .fr-panel.active{height:100%!important;min-height:0!important;max-height:100%!important;overflow:hidden!important}
#fr-panel-control .fr-control-area,#fr-panel-control .fr-control-card,#fr-panel-control #control,#fr-panel-control #commandPanel{min-height:0!important;max-height:100%!important;overflow:hidden!important}
#fr-panel-chat #chatPanel{height:100%!important;min-height:0!important;max-height:100%!important;overflow:hidden!important}
#fr-panel-chat #chat{min-height:0!important;max-height:none!important;overflow-y:auto!important;overflow-x:hidden!important;-webkit-overflow-scrolling:touch!important;overscroll-behavior:contain!important}
#fr-panel-screen .fr-viewer{min-height:0!important;max-height:100%!important;overflow:hidden!important}
#logoutForm,#logoutForm button{position:relative!important;z-index:9999!important;pointer-events:auto!important;touch-action:manipulation!important}
@media(max-width:900px){.wrap>.fr-app-layout{flex:1 1 0!important;height:0!important;min-height:0!important}.wrap>.fr-app-layout>.fr-sidebar{overflow:hidden!important}.fr-main-panels{padding:5px!important}}
</style><script>
/* Abmelden: Formular bleibt nativ; der Server invalidiert die Session und löscht das Cookie. */
</script><script>if("serviceWorker" in navigator){window.addEventListener("load",()=>{navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"}).then(reg=>{reg.update();reg.addEventListener("updatefound",()=>{const worker=reg.installing;if(!worker)return;worker.addEventListener("statechange",()=>{if(worker.state==="installed"&&navigator.serviceWorker.controller){worker.postMessage("SKIP_WAITING");}});});}).catch(()=>{});});}</script><script>
(()=> {
 const root=document.querySelector('main.wrap'); if(!root || root.dataset.desktopReady) return; root.dataset.desktopReady='1';
 const top=root.querySelector('.top'), oldNav=root.querySelector('.dashboard-tabs'), stats=document.getElementById('statusGrid');
 const title=top&&top.querySelector('.title'); if(title) title.textContent='FrozenRun';
 const auth=document.getElementById('auth'), control=document.getElementById('control'), chat=document.getElementById('chatPanel'), money=document.getElementById('moneyPanel'), command=document.getElementById('commandPanel'), events=document.getElementById('eventsPanel'), toast=document.getElementById('toast');
 const shell=document.createElement('div'); shell.className='fr-shell';
 const layout=document.createElement('div'); layout.className='fr-layout';
 const side=document.createElement('aside'); side.className='fr-side'; side.innerHTML='<div class="fr-side-title">Live-Status</div><div class="fr-side-foot">Lokale Desktop-App · Einstellungen werden auf diesem PC gespeichert.</div>';
 const main=document.createElement('section'); main.className='fr-main';
 const nav=document.createElement('nav'); nav.className='fr-nav'; nav.setAttribute('aria-label','App-Navigation');
 const pages=document.createElement('div'); pages.className='fr-pages';
 const defs=[['overview','Übersicht','Dein FrozenRun auf einen Blick.'],['control','Steuerung','Bot starten, stoppen und Aktionen ausführen.'],['chat','Minecraft-Chat','Nachrichten live lesen und senden.'],['tools','Werkzeuge','Geld senden, Befehle und Ereignisse.'],['terminal','Bot-Terminal','Live-Ausgaben, Verbindungen und Fehler des Bot-Systems.'],['settings','Einstellungen','Darstellung und Verhalten der Desktop-Oberfläche.'],['developer','Entwicklermodus','Technische Übersicht und Zugangsdaten verwalten.']];
 const pageMap={};
 defs.forEach(([id,label,desc],i)=>{const btn=document.createElement('button');btn.type='button';btn.textContent=label;btn.addEventListener('click',()=>activate(id));nav.appendChild(btn);const page=document.createElement('section');page.className='fr-page'+(i===0?' active':'');page.dataset.page=id;page.innerHTML='<h1>'+label+'</h1><p class="fr-description">'+desc+'</p>';pages.appendChild(page);pageMap[id]={btn,page};});
 const windowLinks=[['/chat','▤ Minecraft-Chat'],['/terminal','⌁ Bot-Terminal'],['/developer','⌘ Zugangsdaten'],['/world','🌍 3D-Welt'],['/remote-access','📱 Android-Fernzugriff']];
 const linkHeading=document.createElement('div');linkHeading.className='fr-nav-heading';linkHeading.textContent='Weitere Fenster';nav.appendChild(linkHeading);
 windowLinks.forEach(([href,label])=>{const link=document.createElement('a');link.href=href;link.textContent=label;link.className='fr-nav-link';nav.appendChild(link);});
 function move(node,id){if(node)pageMap[id].page.appendChild(node);}
 if(top){top.classList.add('fr-topbar');shell.appendChild(top);}
 layout.append(side,main);side.insertBefore(nav,side.querySelector('.fr-side-foot'));main.append(pages);shell.append(layout);root.replaceWith(shell);
 if(stats)side.insertBefore(stats,side.firstChild.nextSibling);
 if(auth)pageMap.overview.page.appendChild(auth);
 const overview=document.createElement('div');overview.className='card';overview.innerHTML='<strong>Willkommen bei FrozenRun</strong><p style="color:#9eafd0;margin-bottom:0">Wähle links oben einen Bereich. Der Status in der Seitenleiste aktualisiert sich automatisch.</p>';pageMap.overview.page.appendChild(overview);
 move(control,'control');move(chat,'chat');move(money,'tools');move(events,'tools');
 const terminal=document.createElement('section');terminal.className='fr-terminal-card';terminal.innerHTML='<div class="fr-terminal-head"><div><h2>Bot-Terminal</h2><p>Live-Protokoll des Bot-Prozesses · Minecraft- und Discord-Meldungen · Aktualisierung alle 2 Sekunden</p></div><span class="fr-terminal-state" id="fr-terminal-state">BEREIT</span></div><div class="fr-terminal-output" id="fr-terminal-output" role="log" aria-live="polite" aria-relevant="additions text"><div class="fr-terminal-empty">Warte auf Bot-Ausgaben …</div></div><div class="fr-terminal-foot"><span id="fr-terminal-count">0 Meldungen</span><button class="btn" id="fr-terminal-end" type="button">Zum Ende</button></div>';pageMap.terminal.page.appendChild(terminal);if(command){const commandHeading=command.querySelector('h2');if(commandHeading)commandHeading.textContent='Befehlszeile · Minecraft';pageMap.terminal.page.appendChild(command);}
 const devCard=document.createElement('section');devCard.className='card fr-config-card';devCard.innerHTML='<h2>Bot-Zugangsdaten und IDs</h2><p class="fr-config-note">Diese Angaben werden direkt von FrozenRun verwendet. Discord-Token und andere Geheimnisse werden verschlüsselt auf diesem Windows-PC gespeichert. Gespeicherte Geheimnisse werden nie wieder im Klartext angezeigt.</p><div id="fr-config-unavailable" class="fr-config-message">Prüfe Desktop-Verbindung …</div><form id="fr-config-form"><div class="fr-config-grid"><label>Discord Bot-Token<input name="DISCORD_TOKEN" type="password" autocomplete="new-password" placeholder="Token hier eintragen"></label><label>Discord Application-ID<input name="DISCORD_CLIENT_ID" inputmode="numeric" autocomplete="off" placeholder="Application-ID"></label><label>Discord Server-/Guild-ID<input name="DISCORD_GUILD_ID" inputmode="numeric" autocomplete="off" placeholder="Guild-ID"></label><label>Minecraft Server-Adresse<input name="MC_HOST" autocomplete="off" placeholder="z. B. blockbande.de"></label><label>Minecraft Port<input name="MC_PORT" inputmode="numeric" autocomplete="off" placeholder="19132"></label><label>Minecraft Spielername<input name="MC_USERNAME" autocomplete="off" placeholder="Xbox-Spielername"></label><label>Discord Chat-Kanal-ID<input name="DISCORD_CHAT_CHANNEL_ID" inputmode="numeric" autocomplete="off" placeholder="Channel-ID"></label><label>Discord Log-Kanal-ID<input name="DISCORD_LOG_CHANNEL_ID" inputmode="numeric" autocomplete="off" placeholder="Channel-ID"></label><label>Discord Dashboard-Kanal-ID<input name="DISCORD_DASHBOARD_CHANNEL_ID" inputmode="numeric" autocomplete="off" placeholder="Channel-ID"></label><label>Erlaubte Discord Benutzer-IDs<input name="DISCORD_ALLOWED_USER_IDS" autocomplete="off" placeholder="IDs mit Komma trennen"></label><label>Erlaubte Discord Rollen-IDs<input name="DISCORD_ALLOWED_ROLE_IDS" autocomplete="off" placeholder="IDs mit Komma trennen"></label><label>Geld-Zielspieler<input name="MONEY_TARGET" autocomplete="off" placeholder="Spielername"></label><label>TPA-Zielspieler<input name="TPA_PLAYER_NAME" autocomplete="off" placeholder="Spielername"></label><label>Microsoft-Anmeldeverfahren<input name="MC_AUTH_FLOW" autocomplete="off" placeholder="live"></label><label>Microsoft-Gerät<input name="MC_AUTH_DEVICE" autocomplete="off" placeholder="Nintendo"></label></div><div class="fr-config-actions"><button class="btn primary" id="fr-config-save" type="submit">Zugangsdaten sicher speichern</button><button class="btn" id="fr-config-restart" type="button">App neu starten</button></div></form><div id="fr-config-status" class="fr-config-message" role="status" aria-live="polite"></div><p class="fr-config-note">Nach dem Speichern ist ein Neustart erforderlich. Der Discord-Bot verbindet sich beim nächsten App-Start automatisch. Minecraft meldest du anschließend über „MC Anmeldung“ an.</p><a class="btn" href="/developer">Weitere Entwicklerfunktionen öffnen</a>';pageMap.developer.page.appendChild(devCard);
 const settings=document.createElement('div');settings.className='fr-settings';settings.innerHTML=
 '<div class="fr-setting"><div><label for="fr-theme">Farbschema</label><small>Darstellung dieser App auf diesem PC.</small></div><select id="fr-theme"><option value="dark">Dunkel</option><option value="light">Hell</option><option value="system">Systemstandard</option></select></div>'+
 '<div class="fr-setting"><div><label for="fr-density">Abstand</label><small>Bestimmt, wie kompakt die Bedienoberfläche ist.</small></div><select id="fr-density"><option value="normal">Normal</option><option value="compact">Kompakt</option></select></div>'+
  '<div class="fr-setting"><div><label for="fr-accent">Akzentfarbe</label><small>Farbe für aktive Menüs, Fokus und Aktionen.</small></div><select id="fr-accent"><option value="blue">Ozeanblau</option><option value="violet">Violett</option><option value="mint">Mint</option><option value="orange">Orange</option><option value="rose">Rosé</option></select></div>'+
  '<div class="fr-setting"><div><label for="fr-sidebar-width">Seitenleistenbreite</label><small>190 bis 320 Pixel.</small></div><input id="fr-sidebar-width" type="range" min="190" max="320" step="5" value="245"></div>'+
  '<div class="fr-setting"><div><label for="fr-font-scale">Schriftgröße</label><small>Skaliert die Oberfläche.</small></div><select id="fr-font-scale"><option value="0.9">Klein</option><option value="1">Normal</option><option value="1.1">Groß</option><option value="1.2">Sehr groß</option></select></div>'+
  '<div class="fr-setting"><div><label for="fr-radius">Eckenradius</label><small>Form der Karten und Eingabefelder.</small></div><input id="fr-radius" type="range" min="8" max="24" step="2" value="13"></div>'+
 '<p class="fr-settings-note">Diese Einstellungen verändern nur die Darstellung. Minecraft-Serverdaten, Kontodaten und Autostart werden hier nicht verändert.</p>';
 pageMap.settings.page.appendChild(settings);
 const theme=document.getElementById('fr-theme'),density=document.getElementById('fr-density');
 const accent=document.getElementById('fr-accent'),sidebarWidth=document.getElementById('fr-sidebar-width'),fontScale=document.getElementById('fr-font-scale'),radius=document.getElementById('fr-radius');
 const shellElement=document.querySelector('.fr-shell');
 const accentPalette={blue:'#648dff',violet:'#a477ff',mint:'#48d6a1',orange:'#f2a65a',rose:'#ff718b'};
 function persist(key,value){try{localStorage.setItem('frozenrun.'+key,String(value))}catch{}}
 function setTheme(v){const effective=v==='system'?(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):v;shellElement.dataset.frTheme=effective;}
 function setDensity(v){shellElement.dataset.density=v;}
 function setAccent(v){shellElement.style.setProperty('--fr-accent',accentPalette[v]||accentPalette.blue);}
 function setSidebarWidth(v){shellElement.style.setProperty('--fr-sidebar-width',Math.max(190,Math.min(320,Number(v)||245))+'px');}
 function setFontScale(v){const scale=Math.max(.9,Math.min(1.2,Number(v)||1));shellElement.style.fontSize=Math.round(14*scale)+'px';}
 function setRadius(v){shellElement.style.setProperty('--fr-radius',Math.max(8,Math.min(24,Number(v)||13))+'px');}
 try{theme.value=localStorage.getItem('frozenrun.theme')||'dark';density.value=localStorage.getItem('frozenrun.density')||'normal';accent.value=localStorage.getItem('frozenrun.accent')||'blue';sidebarWidth.value=localStorage.getItem('frozenrun.sidebarWidth')||'245';fontScale.value=localStorage.getItem('frozenrun.fontScale')||'1';radius.value=localStorage.getItem('frozenrun.radius')||'13';}catch{}
 setTheme(theme.value);setDensity(density.value);setAccent(accent.value);setSidebarWidth(sidebarWidth.value);setFontScale(fontScale.value);setRadius(radius.value);
 theme.addEventListener('change',()=>{setTheme(theme.value);persist('theme',theme.value)});
 density.addEventListener('change',()=>{setDensity(density.value);persist('density',density.value)});
 accent.addEventListener('change',()=>{setAccent(accent.value);persist('accent',accent.value)});
 sidebarWidth.addEventListener('input',()=>{setSidebarWidth(sidebarWidth.value);persist('sidebarWidth',sidebarWidth.value)});
 fontScale.addEventListener('change',()=>{setFontScale(fontScale.value);persist('fontScale',fontScale.value)});
 radius.addEventListener('input',()=>{setRadius(radius.value);persist('radius',radius.value)});
 if(window.matchMedia){window.matchMedia('(prefers-color-scheme: light)').addEventListener?.('change',()=>{if(theme.value==='system')setTheme('system')});}
 const style=document.createElement('style');style.textContent='.fr-shell[data-density="compact"] .fr-main{padding:12px}.fr-shell[data-density="compact"] .fr-page .card,.fr-shell[data-density="compact"] .fr-page #control,.fr-shell[data-density="compact"] .fr-page #chatPanel,.fr-shell[data-density="compact"] .fr-page #moneyPanel,.fr-shell[data-density="compact"] .fr-page #commandPanel,.fr-shell[data-density="compact"] .fr-page #eventsPanel{padding:10px!important}.fr-shell[data-fr-theme="light"]{background:#e8edf7!important;color:#17233a!important}.fr-shell[data-fr-theme="light"] .fr-topbar,.fr-shell[data-fr-theme="light"] .fr-side{background:#e1e8f4!important;color:#17233a!important}.fr-shell[data-fr-theme="light"] .fr-main{background:#edf2fa!important}.fr-shell[data-fr-theme="light"] .fr-page h1{color:#17233a}.fr-shell[data-fr-theme="light"] .fr-page .card,.fr-shell[data-fr-theme="light"] .fr-page #control,.fr-shell[data-fr-theme="light"] .fr-page #chatPanel,.fr-shell[data-fr-theme="light"] .fr-page #moneyPanel,.fr-shell[data-fr-theme="light"] .fr-page #commandPanel,.fr-shell[data-fr-theme="light"] .fr-page #eventsPanel,.fr-shell[data-fr-theme="light"] .fr-setting{background:#fff!important;color:#17233a!important;border-color:#c5d0e2!important}.fr-shell[data-fr-theme="light"] .fr-setting label,.fr-shell[data-fr-theme="light"] .fr-page h2{color:#17233a}.fr-shell[data-fr-theme="light"] .fr-nav button{background:#fff;color:#17233a;border-color:#c5d0e2}.fr-shell[data-fr-theme="light"] .fr-nav button.active{background:#315cba;color:#fff}.fr-shell[data-fr-theme="light"] .fr-side #statusGrid .card{background:#fff!important;color:#17233a}.fr-shell[data-fr-theme="light"] .fr-side #statusGrid .value{color:#17233a}';document.head.appendChild(style);
 const layoutFix=document.createElement('style');layoutFix.textContent='.fr-shell{--fr-sidebar-width:245px;--fr-radius:13px}.fr-side .fr-nav-heading{margin:12px 4px 2px;color:#7f93b8;font-size:10px;font-weight:850;letter-spacing:.14em;text-transform:uppercase}.fr-side .fr-nav-link{display:block;width:100%;min-width:0;padding:10px 12px;border:1px solid transparent;border-radius:10px;color:#b8c5e0;text-decoration:none;font-weight:750;line-height:1.35;overflow-wrap:anywhere}.fr-side .fr-nav-link:hover,.fr-side .fr-nav-link:focus-visible{color:white;background:color-mix(in srgb,var(--fr-accent,#648dff) 18%,transparent);border-color:var(--fr-accent,#648dff);outline:none}.fr-nav button.active{background:color-mix(in srgb,var(--fr-accent,#648dff) 20%,transparent)!important;border-color:var(--fr-accent,#648dff)!important}.fr-nav button:focus-visible,.fr-nav-link:focus-visible{outline:2px solid var(--fr-accent,#648dff);outline-offset:2px}.fr-page .card,.fr-page #control,.fr-page #chatPanel,.fr-page #moneyPanel,.fr-page #commandPanel,.fr-page #eventsPanel,.fr-setting{border-radius:var(--fr-radius,13px)!important}.fr-page .btn.primary,.fr-page button.primary{background:var(--fr-accent,#648dff)!important;border-color:var(--fr-accent,#648dff)!important}.fr-shell .fr-main{font-size:inherit}.fr-shell .fr-page{overflow-wrap:anywhere}.fr-shell .fr-setting{min-width:0}.fr-shell .fr-setting>div{min-width:0}.fr-shell .fr-setting select,.fr-shell .fr-setting input{max-width:min(100%,260px);min-width:120px}.fr-shell .fr-setting input[type=range]{accent-color:var(--fr-accent,#648dff)}.fr-shell .fr-main,.fr-shell .fr-pages,.fr-shell .fr-page,.fr-shell .fr-layout,.fr-shell .fr-side{box-sizing:border-box;min-width:0}.fr-shell .fr-main{overflow:auto;overscroll-behavior:contain}.fr-shell .fr-page.active{min-width:0;max-width:100%;}.fr-config-card{margin-top:14px!important}.fr-config-card h2{margin-top:0}.fr-config-note{color:#9eafd0;line-height:1.55}.fr-config-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:16px 0}.fr-config-grid label{display:flex;flex-direction:column;gap:6px;min-width:0;color:#dbe5ff;font-size:12px;font-weight:750}.fr-config-grid input{width:100%;min-width:0;min-height:42px;padding:10px 12px;border:1px solid #354969;border-radius:9px;background:#0b1425;color:#f4f7ff;font:inherit}.fr-config-grid input:focus,.fr-terminal-command input:focus{outline:2px solid #7899ff;outline-offset:1px}.fr-config-actions{display:flex;flex-wrap:wrap;gap:10px}.fr-config-message{margin:10px 0;color:#9fc0ff;font-size:13px}.fr-config-card a.btn{display:inline-block;text-decoration:none;margin-top:8px}.fr-page[data-page=terminal] #commandPanel{margin-top:12px!important}.fr-page[data-page=terminal] #commandPanel .forms{grid-template-columns:minmax(0,1fr) auto!important}.fr-page[data-page=chat] #chatPanel{display:flex;flex-direction:column;min-height:0}.fr-page[data-page=chat] #chat{height:min(62vh,680px);min-height:260px;max-height:none;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-gutter:stable;background:#0b1425;border:1px solid #2d3f60;border-radius:12px;padding:14px}.fr-page[data-page=chat] #chat .line{display:block;max-width:100%;padding:8px 10px;margin:0 0 7px;border:1px solid #263957;border-radius:10px;background:#121e33;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;line-height:1.45}.fr-page[data-page=chat] #chat .time{display:inline-block;margin-right:6px;color:#8da0c3;font-size:11px}.fr-page[data-page=chat] #chat .name{color:#8eb1ff}.fr-page[data-page=chat] #chat .chat-separator{color:#8da0c3}.fr-page[data-page=chat] #chat .chat-message{color:#f0f4ff}.fr-page[data-page=chat] #chatPanel .forms{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:9px;margin-top:12px}.fr-page[data-page=chat] #chatInput{min-width:0;min-height:44px;background:#0b1425;color:#f3f6ff;border:1px solid #354969;border-radius:10px;padding:10px 12px}.fr-page[data-page=chat] #chatSend{min-height:44px;border:0;border-radius:10px;background:#567ff0;color:white;padding:10px 18px}.fr-main,.fr-pages,.fr-page{min-width:0!important}.fr-page:not(.active){display:none!important}.fr-page.active{display:block!important}@media(max-width:680px){.fr-config-grid{grid-template-columns:1fr}.fr-page[data-page=chat] #chat{height:52vh;min-height:220px}.fr-page[data-page=chat] #chatPanel .forms{grid-template-columns:minmax(0,1fr) auto}}.fr-layout{grid-template-columns:minmax(190px,var(--fr-sidebar-width,245px)) minmax(0,1fr)!important;gap:0!important}.fr-side{display:flex!important;flex-direction:column!important;gap:12px!important;min-width:0!important;overflow-x:hidden!important}.fr-side .fr-nav{display:flex!important;flex-direction:column!important;flex-wrap:nowrap!important;align-items:stretch!important;gap:7px!important;margin:4px 0 0!important;min-width:0!important}.fr-side .fr-nav button{width:100%!important;min-width:0!important;min-height:42px!important;text-align:left!important;white-space:normal!important;overflow-wrap:anywhere!important;line-height:1.35!important;padding:10px 12px!important}.fr-main{min-width:0!important;min-height:0!important;overflow:auto!important}.fr-page{min-width:0!important}.fr-terminal-card{min-width:0;background:#17243d;border:1px solid #344767;border-radius:13px;padding:16px;color:#e8edff}.fr-terminal-head,.fr-terminal-foot{display:flex;justify-content:space-between;align-items:center;gap:12px}.fr-terminal-head h2{margin:0;color:#fff}.fr-terminal-head p{margin:4px 0 12px;color:#9eafd0;font-size:12px}.fr-terminal-state{flex:none;padding:5px 9px;border:1px solid #45618c;border-radius:20px;color:#9fc0ff;font-size:10px;font-weight:800}.fr-terminal-output{height:min(58vh,520px);min-height:240px;overflow:auto;overscroll-behavior:contain;padding:12px;border:1px solid #2d3f60;border-radius:9px;background:#070d18;color:#dce7ff;font:12px/1.65 ui-monospace,SFMono-Regular,Consolas,monospace}.fr-terminal-line{display:grid;grid-template-columns:72px 66px minmax(0,1fr);gap:9px;padding:3px 0;border-bottom:1px solid #ffffff0b;overflow-wrap:anywhere;white-space:pre-wrap}.fr-terminal-time{color:#7488ad}.fr-terminal-type{font-weight:800;color:#80a8ff}.fr-terminal-line.error .fr-terminal-type{color:#ff8299}.fr-terminal-line.success .fr-terminal-type{color:#55d9a8}.fr-terminal-line.warning .fr-terminal-type{color:#f3c66e}.fr-terminal-empty{color:#8293b5;padding:8px}.fr-terminal-foot{margin-top:10px;color:#9eafd0;font-size:12px}.fr-side .fr-side-foot{margin-top:auto!important;padding-top:12px;line-height:1.45}@media(max-width:850px){.fr-layout{grid-template-columns:190px minmax(0,1fr)!important}.fr-side{padding:12px 9px!important}.fr-side .fr-nav button{font-size:12px!important;padding:9px!important}}@media(max-width:680px){.fr-layout{grid-template-columns:1fr!important;grid-template-rows:auto minmax(0,1fr)!important}.fr-side{border-right:0!important;border-bottom:1px solid #293653!important;padding:9px!important}.fr-side .fr-nav{flex-direction:row!important;overflow-x:auto!important;overflow-y:hidden!important;padding-bottom:4px!important}.fr-side .fr-nav button{width:auto!important;flex:0 0 auto!important;white-space:nowrap!important;min-height:38px!important}.fr-side #statusGrid{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:6px!important}.fr-side .fr-side-foot{display:none!important}.fr-main{padding:12px!important}.fr-terminal-output{height:48vh;min-height:200px}.fr-terminal-line{grid-template-columns:58px 54px minmax(0,1fr);gap:6px;font-size:11px}}';document.head.appendChild(layoutFix);
 const terminalEnd=document.getElementById('fr-terminal-end');if(terminalEnd)terminalEnd.addEventListener('click',()=>{const out=document.getElementById('fr-terminal-output');if(out)out.scrollTop=out.scrollHeight});
 const configForm=document.getElementById('fr-config-form'),configStatus=document.getElementById('fr-config-status'),configNotice=document.getElementById('fr-config-unavailable'),configSave=document.getElementById('fr-config-save'),configRestart=document.getElementById('fr-config-restart');
 const desktopApi=window.frozenRunDesktop;
 const configKeys=['DISCORD_TOKEN','DISCORD_CLIENT_ID','DISCORD_GUILD_ID','MC_HOST','MC_PORT','MC_USERNAME','DISCORD_CHAT_CHANNEL_ID','DISCORD_LOG_CHANNEL_ID','DISCORD_DASHBOARD_CHANNEL_ID','DISCORD_ALLOWED_USER_IDS','DISCORD_ALLOWED_ROLE_IDS','MONEY_TARGET','TPA_PLAYER_NAME','MC_AUTH_FLOW','MC_AUTH_DEVICE'];
 async function loadConfigStatus(){if(!desktopApi){if(configNotice)configNotice.textContent='Diese Zugangsdaten können nur in der installierten FrozenRun-PC-App gespeichert werden.';if(configForm)configForm.querySelectorAll('input,button').forEach(el=>el.disabled=true);return;}try{const status=await desktopApi.getBotConfigStatus();if(!status.available){configNotice.textContent='Windows-Speicherverschlüsselung ist nicht verfügbar. Zugangsdaten werden nicht gespeichert.';configForm.querySelectorAll('input,button').forEach(el=>el.disabled=true);return;}configNotice.textContent=status.configured?'Verschlüsselter Speicher verfügbar · gespeicherte Felder sind markiert.':'Verschlüsselter Speicher verfügbar · noch keine Zugangsdaten gespeichert.';configKeys.forEach(key=>{const input=configForm.elements.namedItem(key);if(!input)return;const saved=!!status.fields[key];input.dataset.saved=saved?'1':'0';input.placeholder=saved?'Gespeichert – leer lassen, um beizubehalten':(input.getAttribute('placeholder')||'Wert eingeben');});}catch(error){configNotice.textContent='Einstellungen konnten nicht geladen werden: '+(error.message||error);}}
 if(configForm){configForm.addEventListener('submit',async event=>{event.preventDefault();if(!desktopApi){configStatus.textContent='Nur in der installierten PC-App verfügbar.';return;}configSave.disabled=true;configStatus.textContent='Verschlüsselte Speicherung läuft …';const values={};configKeys.forEach(key=>{const input=configForm.elements.namedItem(key);if(input&&input.value.trim())values[key]=input.value.trim();});try{const result=await desktopApi.saveBotConfig(values);configStatus.textContent=result.restartRequired?'Zugangsdaten sicher gespeichert. Bitte FrozenRun neu starten, damit Discord und Minecraft die neuen Werte übernehmen.':'Zugangsdaten gespeichert.';await loadConfigStatus();}catch(error){configStatus.textContent='Speichern fehlgeschlagen: '+(error.message||error);}finally{configSave.disabled=false;}});}
 if(configRestart)configRestart.addEventListener('click',async()=>{if(!desktopApi)return;configRestart.disabled=true;configStatus.textContent='FrozenRun wird neu gestartet …';try{await desktopApi.restartApp();}catch(error){configStatus.textContent='Neustart fehlgeschlagen: '+(error.message||error);configRestart.disabled=false;}});
 void loadConfigStatus();
 function activate(id){Object.entries(pageMap).forEach(([key,v])=>{v.page.classList.toggle('active',key===id);v.btn.classList.toggle('active',key===id);});try{localStorage.setItem('frozenrun.lastPage',id)}catch{}}
 let last='overview';try{const saved=localStorage.getItem('frozenrun.lastPage');if(pageMap[saved])last=saved}catch{}activate(last);
 if(command){const commandButton=command.querySelector('#commandSend');if(commandButton)commandButton.textContent='Befehl senden';const commandInput=command.querySelector('#commandInput');if(commandInput){commandInput.placeholder='Minecraft-Befehl eingeben, z. B. /spawn';commandInput.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();command.querySelector('#commandSend')?.click();}});}}
 if(toast)document.body.appendChild(toast);
})();
</script></body></html>`;
// ============================================================
// HTTP API
// ============================================================
async function handleRequest(req, res) {
// Sicherheitsheader für alle Antworten; Login und Dashboard sollen nicht in fremde Frames eingebettet werden.
res.setHeader("X-Content-Type-Options", "nosniff");
res.setHeader("X-Frame-Options", "DENY");
res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
res.setHeader("Origin-Agent-Cluster", "?1");
if (isSecureRequest(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000");
res.setHeader("Cache-Control", "no-store");
const url = String(req.url || "/").split("?")[0];
// Lokaler Health-Check für den Start der Desktop-App.
if (req.method === "GET" && url === "/health") {
  return json(res, 200, { ok: true, service: "FrozenRun", status: "healthy" });
}
if (req.method === "GET" && (url === "/chat" || url === "/chat/")) {
  if (!getSession(req)) {
    res.writeHead(302, { Location: "/login?next=%2Fchat" });
    return res.end();
  }
  try {
    const chatPage = fs.readFileSync(path.join(__dirname, "desktop", "ui", "chat.html"));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
    });
    return res.end(chatPage);
  } catch (err) {
    return json(res, 404, { ok: false, error: "FrozenRun Chat-Konsole fehlt." });
  }
}
if (req.method === "GET" && (url === "/terminal" || url === "/terminal/")) {
  if (!getSession(req)) { res.writeHead(302, { Location: "/login?next=%2Fterminal" }); return res.end(); }
  try {
    const page = fs.readFileSync(path.join(__dirname, "desktop", "ui", "terminal.html"));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" });
    return res.end(page);
  } catch (err) { return json(res, 404, { ok: false, error: "FrozenRun Bot-Terminal fehlt." }); }
}
if (req.method === "GET" && (url === "/remote-access" || url === "/remote-access/")) {
  if (!getSession(req)) { res.writeHead(302, { Location: "/login?next=%2Fremote-access" }); return res.end(); }
  try {
    const page = fs.readFileSync(path.join(__dirname, "desktop", "ui", "remote-access.html"), "utf8");
    const nonce = crypto.randomBytes(18).toString("base64");
    const html = page.replaceAll("__FROZENRUN_CSP_NONCE__", nonce);
    if (html === page) throw new Error("CSP nonce placeholder is missing.");
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; script-src 'nonce-" + nonce + "'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'"
    });
    return res.end(html);
  } catch { return json(res, 404, { ok: false, error: "Fernzugriff-Seite fehlt." }); }
}
if (req.method === "GET" && (url === "/developer" || url === "/developer/")) {
  if (!getSession(req)) { res.writeHead(302, { Location: "/login?next=%2Fdeveloper" }); return res.end(); }
  try {
    const page = fs.readFileSync(path.join(__dirname, "desktop", "ui", "developer.html"));
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" });
    return res.end(page);
  } catch (err) { return json(res, 404, { ok: false, error: "Entwicklermodus fehlt." }); }
}
if (req.method === "GET" && (url === "/world" || url === "/world/")) {
  if (!world3DEnabled) { res.writeHead(302, { Location: "/" }); return res.end(); }
  if (!getSession(req)) {
    res.writeHead(302, { Location: "/login?next=%2Fworld" });
    return res.end();
  }
  try {
    const worldPage = fs.readFileSync(path.join(__dirname, "desktop", "ui", "world.html"));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
    });
    return res.end(worldPage);
  } catch (err) {
    return json(res, 404, { ok: false, error: "FrozenRun 3D-Weltansicht fehlt." });
  }
}
if (req.method === "GET" && (url === "/app-icon.svg" || url === "/brand-logo.svg")) {
  const assetName = url === "/app-icon.svg" ? "app-icon.svg" : "brand-logo.svg";
  try {
    const asset = fs.readFileSync(path.join(__dirname, assetName));
    res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff" });
    return res.end(asset);
  } catch {
    return json(res, 404, { ok: false, error: "FrozenRun-Branding-Datei fehlt." });
  }
}

if (req.method === "GET" && (url === "/v4" || url === "/v4/")) {
  if (!getSession(req)) {
    res.writeHead(302, { Location: "/login?next=%2Fv4" });
    return res.end();
  }
  try {
    const dashboard = fs.readFileSync(path.join(__dirname, "desktop", "ui", "index.html"));
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY"
    });
    return res.end(dashboard);
  } catch (err) {
    return json(res, 404, { ok: false, error: "FrozenRun 4.0 Dashboard-Datei fehlt." });
  }
}
if (req.method === "GET" && (url === "/v3" || url === "/v3/")) {
  res.writeHead(302, { Location: "/" });
  return res.end();
}
if (req.method === "GET" && (url === "/login" || url === "/login/")) {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY"
  });
  return res.end(LOGIN_HTML);
}
if (req.method === "GET" && url === "/") {
if (!getSession(req)) {
res.writeHead(302, { Location: "/login" });
return res.end();
}
try {
const dashboard = fs.readFileSync(path.join(__dirname, "desktop", "ui", "index.html"));
res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" });
return res.end(dashboard);
} catch (err) {
return json(res, 404, { ok: false, error: "FrozenRun 4.0 Dashboard-Datei fehlt." });
}
}
// Native Android API: getrennte Bearer-Authentifizierung, ausschließlich über HTTPS.
if (url.startsWith("/api/remote/")) {
  if (!requireRemoteToken(req, res)) return;
  if (req.method === "GET" && url === "/api/remote/status") return json(res, 200, remotePublicStatus());
  // Device-Code nur über diesen expliziten, Bearer-geschützten Endpunkt ausgeben.
  if (req.method === "GET" && url === "/api/remote/auth") return json(res, 200, { ok: true, auth: remoteAuthInfo() });
  if (req.method === "GET" && url === "/api/remote/metrics") {
    const memory = process.memoryUsage();
    const totalMemory = os.totalmem();
    const freeMemory = os.freemem();
    return json(res, 200, {
      ok: true,
      sampledAt: cpuMetrics.sampledAt,
      cpu: { ...cpuMetrics },
      memory: {
        processRssBytes: memory.rss,
        processHeapUsedBytes: memory.heapUsed,
        systemTotalBytes: totalMemory,
        systemFreeBytes: freeMemory,
        systemUsedPercent: totalMemory > 0 ? Math.round((1 - freeMemory / totalMemory) * 1000) / 10 : null
      },
      host: { platform: process.platform, architecture: process.arch, uptimeSeconds: os.uptime() }
    });
  }
  if (req.method !== "POST") return json(res, 405, { ok: false, error: "Methode nicht erlaubt." });
  try {
    if (url === "/api/remote/auth") {
      const result = minecraftAnmelden();
      return json(res, 200, { ok: true, ...result, auth: remoteAuthInfo() });
    }
    if (url === "/api/remote/start") minecraftStarten();
    else if (url === "/api/remote/stop") minecraftStoppen();
    else if (url === "/api/remote/reconnect") minecraftNeuVerbinden();
    else if (url === "/api/remote/chat") {
      const body = await readJson(req);
      const message = sanitizeChatMessage(body.message);
      if (!message) return json(res, 400, { ok: false, error: "Befehl ist leer." });
      if (message.length > 256) return json(res, 400, { ok: false, error: "Befehl ist zu lang (max. 256 Zeichen)." });
      if (!message.startsWith("/")) return json(res, 400, { ok: false, error: "Nur Minecraft-Befehle mit / sind erlaubt." });
      await sendCommand(message);
    } else return json(res, 404, { ok: false, error: "Nicht gefunden." });
    return json(res, 200, remotePublicStatus());
  } catch (err) {
    return json(res, 400, { ok: false, error: err?.message || "Aktion fehlgeschlagen." });
  }
}
if (req.method === "POST" && url === "/api/login") {
if (loginRateLimited(req)) return json(res, 429, { ok: false, error: "Zu viele Login-Versuche. Warte eine Minute." });
try {
const body = await readJson(req);
if (!constantTimeEqual(body.password || "", WEB_PASSWORD)) return json(res, 401, { ok: false, error: "Falsches Passwort." });
const token = crypto.randomBytes(32).toString("hex");
sessions.set(token, { createdAt: Date.now() });
res.writeHead(200, {
"Content-Type": "application/json; charset=utf-8",
"Cache-Control": "no-store",
"Set-Cookie": `frozenrun_session=${encodeURIComponent(token)}; HttpOnly${isSecureRequest(req) ? "; Secure" : ""}; SameSite=Strict; Path=/; Max-Age=${
Math.floor(SESSION_TTL_MS / 1000)}`
});
return res.end(JSON.stringify({ ok: true }));
} catch (err) {
return json(res, 400, { ok: false, error: err.message });
}
}
if (req.method === "GET" && url === "/api/discord/status") {
if (!requireSession(req, res)) return;
const definitions = [
  ["chat", "Minecraft-Chat", DISCORD_CHAT_CHANNEL_ID],
  ["dashboard", "Steuerung", DISCORD_DASHBOARD_CHANNEL_ID],
  ["logs", "Meldungen", DISCORD_LOG_CHANNEL_ID]
];
const channels = await Promise.all(definitions.map(async ([key, label, id]) => {
  if (!id) return { key, label, configured: false, reachable: false, error: "Kanal-ID fehlt" };
  if (!discordReady || !discordClient) return { key, label, configured: true, reachable: false, error: "Discord nicht verbunden" };
  try {
    const channel = await discordClient.channels.fetch(id);
    if (!channel || !channel.isTextBased() || typeof channel.send !== "function") return { key, label, configured: true, reachable: false, error: "Kanal nicht gefunden oder kein Textkanal" };
    const permissions = channel.permissionsFor?.(discordClient.user);
    const canView = permissions ? permissions.has(PermissionFlagsBits.ViewChannel) : null;
    const canSend = permissions ? permissions.has(PermissionFlagsBits.SendMessages) : null;
    const permissionError = canView === false ? "Bot darf den Kanal nicht ansehen" : canSend === false ? "Bot darf keine Nachrichten senden" : "";
    return { key, label, configured: true, reachable: !permissionError, name: channel.name || label, error: permissionError };
  } catch (err) {
    return { key, label, configured: true, reachable: false, error: err?.message || "Kanal konnte nicht geladen werden" };
  }
}));
return json(res, 200, {
  ok: true,
  connected: Boolean(discordReady && discordClient?.user),
  bot: discordClient?.user?.tag || null,
  channels,
  events: eventLog.slice(-12).reverse().map(e => ({ time: e.time, message: e.message, type: e.type }))
});
}
// Öffentliche Gast-Statusendpunkte wurden entfernt: Betriebsdaten bleiben lokal und angemeldet.
if (req.method === "GET" && url === "/api/status") {
if (!requireSession(req, res)) return;
return json(res, 200, publicStatus());
}
if (req.method === "GET" && url === "/api/system/metrics") {
  if (!requireSession(req, res)) return;
  const memory = process.memoryUsage();
  const totalMemory = os.totalmem();
  const freeMemory = os.freemem();
  return json(res, 200, {
    ok: true,
    sampledAt: cpuMetrics.sampledAt,
    cpu: { ...cpuMetrics },
    memory: {
      processRssBytes: memory.rss,
      processHeapUsedBytes: memory.heapUsed,
      processHeapTotalBytes: memory.heapTotal,
      systemTotalBytes: totalMemory,
      systemFreeBytes: freeMemory,
      systemUsedPercent: totalMemory > 0 ? Math.round((1 - freeMemory / totalMemory) * 1000) / 10 : null
    },
    host: { platform: process.platform, architecture: process.arch, uptimeSeconds: os.uptime() },
    temperature: { available: false, message: "Die CPU-Temperatur wird von der plattformübergreifenden Node.js-Schnittstelle nicht bereitgestellt." }
  });
}
if (req.method === "GET" && url === "/api/ui-settings") {
  if (!requireSession(req, res)) return;
  return json(res, 200, { ok: true, settings: readUiSettings() });
}
if (req.method === "POST" && url === "/api/ui-settings") {
  if (!requireSession(req, res)) return;
  if (req.headers.origin) {
    try { if (new URL(req.headers.origin).host !== String(req.headers.host || "")) return json(res, 403, { ok: false, error: "Ungueltige Anfragequelle." }); }
    catch { return json(res, 403, { ok: false, error: "Ungueltige Anfragequelle." }); }
  }
  try {
    const data = await readJson(req);
    const settings = {
      theme: ["dark", "light", "system"].includes(data.theme) ? data.theme : "dark",
      density: ["comfortable", "compact"].includes(data.density) ? data.density : "comfortable",
      clickSounds: data.clickSounds !== false
    };
    fs.mkdirSync(path.dirname(uiSettingsFile), { recursive: true });
    fs.writeFileSync(uiSettingsFile, JSON.stringify(settings), "utf8");
    return json(res, 200, { ok: true, settings });
  } catch (error) {
    return json(res, 400, { ok: false, error: error?.message || "Einstellungen konnten nicht gespeichert werden." });
  }
}
if (req.method === "GET" && url === "/api/view") {
if (!requireSession(req, res)) return;
return json(res, 200, { ok:true, enabled:world3DEnabled, online:mcOnline, position:{...aktuelleKoordinaten}, rotation:{...aktuelleRotation}, username:MC_USERNAME, world:world3DEnabled?getWorldView():{chunks:0,blocks:[],parserError:null}, timestamp:Date.now() });
}
if (req.method === "POST" && url === "/api/world3d") {
if (!requireSession(req, res)) return;
if (req.headers.origin) { try { if (new URL(req.headers.origin).host !== String(req.headers.host || "")) return json(res,403,{ok:false,error:"Ungueltige Anfragequelle."}); } catch { return json(res,403,{ok:false,error:"Ungueltige Anfragequelle."}); } }
let body=""; req.on("data",chunk=>{body+=chunk;if(body.length>2048)req.destroy()});
req.on("end",()=>{try {
const data=JSON.parse(body||"{}"); if(typeof data.enabled!=="boolean")return json(res,400,{ok:false,error:"enabled muss true oder false sein."});
world3DEnabled=data.enabled;
if(!world3DEnabled) resetWorldState();
else {
  worldParserNoticeSent=false;
  if (ensureWorldParser() && mcOnline && lastStartGamePacket) {
    if (loadWorldStartGame(lastStartGamePacket)) addEvent("3D-Welt: Server-Blockpalette übernommen.", "success");
    else addEvent("3D-Welt: Blockpalette konnte nicht geladen werden: " + (worldParserError || "Unbekannter Fehler"), "warning");
  }
}
let saved = true;
try { fs.mkdirSync(path.dirname(world3DSettingsFile), {recursive:true}); fs.writeFileSync(world3DSettingsFile,JSON.stringify({enabled:world3DEnabled}),"utf8"); }
catch(err) { saved=false; console.error("3D-Einstellung konnte nicht gespeichert werden:",err.message); }
addEvent("3D-Weltansicht "+(world3DEnabled?"aktiviert":"deaktiviert")+".","info");
return json(res,200,{ok:true,enabled:world3DEnabled,saved,parserError:worldParserError});
}catch{return json(res,400,{ok:false,error:"Ungültige Anfrage."})}});
return;
}
if ((req.method === "GET" && url.split("?")[0] === "/logout") || (req.method === "POST" && ["/api/logout", "/logout"].includes(url.split("?")[0]))) {
if (req.method === "POST" && req.headers.origin) {
  try { if (new URL(req.headers.origin).host !== String(req.headers.host || "")) return json(res, 403, { ok: false, error: "Ungueltige Anfragequelle." }); }
  catch { return json(res, 403, { ok: false, error: "Ungueltige Anfragequelle." }); }
}
const token = getCookies(req).frozenrun_session;
if (token) sessions.delete(token);
const secureCookie = isSecureRequest(req) ? "; Secure" : "";
res.writeHead(303, {
"Location": "/login?loggedout=1",
"Set-Cookie": `frozenrun_session=; HttpOnly${secureCookie}; SameSite=Strict; Path=/; Max-Age=0`,
"Cache-Control": "no-store, max-age=0",
"Pragma": "no-cache",
"Content-Length": "0"
});
return res.end();
}
if (req.method === "GET") return json(res, 404, { ok: false, error: "Nicht gefunden." });
if (req.method !== "POST") return json(res, 405, { ok: false, error: "Methode nicht erlaubt." });
// CSRF-Schutz: Browser-Steuerungsanfragen muessen dieselbe Origin verwenden.
if (url.startsWith("/api/") && req.headers.origin) {
  try { if (new URL(req.headers.origin).host !== String(req.headers.host || "")) return json(res, 403, { ok: false, error: "Ungueltige Anfragequelle." }); }
  catch { return json(res, 403, { ok: false, error: "Ungueltige Anfragequelle." }); }
}
if (!requireSession(req, res)) return;
if (url === "/api/discord/test") {
const body = await readJson(req);
const channelIds = {
  chat: DISCORD_CHAT_CHANNEL_ID,
  dashboard: DISCORD_DASHBOARD_CHANNEL_ID,
  logs: DISCORD_LOG_CHANNEL_ID
};
const key = String(body.channel || "");
const channelId = channelIds[key];
if (!channelId) return json(res, 400, { ok: false, error: "Unbekannter oder nicht konfigurierter Discord-Kanal." });
if (!discordReady || !discordClient) return json(res, 503, { ok: false, error: "Discord ist derzeit nicht verbunden." });
const channel = await discordGetChannel(channelId);
if (!channel) return json(res, 502, { ok: false, error: "Kanal nicht erreichbar. Prüfe Kanal-ID und Bot-Berechtigungen im FrozenRun-Protokoll." });
try {
  const sent = await channel.send({ content: "🧪 **FrozenRun Verbindungstest** – dieser Kanal ist erreichbar. (" + new Date().toLocaleString("de-DE") + ")", allowedMentions: { parse: [] } });
  console.log("[DISCORD TEST] Testnachricht erfolgreich:", key, sent.id);
  return json(res, 200, { ok: true, message: "Testnachricht wurde gesendet." });
} catch (err) {
  console.error("[DISCORD TEST] Nachricht fehlgeschlagen:", key, err?.message || err);
  return json(res, 502, { ok: false, error: "Senden fehlgeschlagen: " + (err?.message || "Discord-Fehler") });
}
}
if (url === "/api/minecraft/auth" && req.headers["x-frozenrun-confirm"] !== "yes") return json(res, 428, { ok: false, error: "Sicherheitsbestätigung fehlt." });
try {
if (url === "/api/minecraft/auth") {
const result = minecraftAnmelden();
return json(res, 200, { ...publicStatus(), auth: authInfo, authPending: Boolean(result.pending), authReady: Boolean(result.ready) });
}
if (url === "/api/minecraft/start") {
minecraftStarten();
return json(res, 200, publicStatus());
}
if (url === "/api/minecraft/stop") {
minecraftStoppen();
return json(res, 200, publicStatus());
}
if (url === "/api/minecraft/reconnect") {
minecraftNeuVerbinden();
return json(res, 200, publicStatus());
}
if (url === "/api/minecraft/home") {
await homeAfk();
return json(res, 200, publicStatus());
}
if (url === "/api/minecraft/run") {
laufenStarten();
return json(res, 200, publicStatus());
}
if (url === "/api/minecraft/stoprun") {
laufenStoppen();
return json(res, 200, publicStatus());
}
if (url === "/api/minecraft/chat") {
const body = await readJson(req);
const message = sanitizeChatMessage(body.message);
if (!message) return json(res, 400, { ok: false, error: "Befehl ist leer." });
if (message.length > 256) return json(res, 400, { ok: false, error: "Befehl ist zu lang (max. 256 Zeichen)." });
if (!message.startsWith("/")) return json(res, 400, { ok: false, error: "Nur Minecraft-Befehle mit / sind erlaubt." });
await sendCommand(message);
return json(res, 200, publicStatus());
}
if (url === "/api/minecraft/command") {
const body = await readJson(req);
const commandOutput = await sendCommand(body.command);
return json(res, 200, { ...publicStatus(), commandOutput: commandOutput || "" });
}
if (url === "/api/minecraft/pay") {
const body = await readJson(req);
await geldSenden(body.amount);
return json(res, 200, publicStatus());
}
return json(res, 404, { ok: false, error: "Nicht gefunden." });
} catch (err) {
const message = err?.message || String(err);
letzterFehler = message;
addEvent(message, "error");
return json(res, 400, { ok: false, error: message });
}
}
const webServer = http.createServer((req, res) => {
handleRequest(req, res).catch(err => {
console.error("HTTP-Fehler:", err);
if (!res.headersSent) json(res, 500, { ok: false, error: "Interner Serverfehler." });
else res.end();
});
});
// Begrenzte HTTP-Ressourcen gegen langsame oder übergroße Verbindungen.
webServer.requestTimeout = 30_000;
webServer.headersTimeout = 15_000;
webServer.keepAliveTimeout = 5_000;
webServer.maxHeadersCount = 100;
webServer.maxRequestsPerSocket = 1_000;
webServer.listen(PORT, HOST, () => {
addEvent(`Webserver läuft auf http://${HOST}:${PORT}`, "success");
if (REMOTE_API_ALLOW_HTTP) addEvent("WARNUNG: Fernzugriff über unverschlüsseltes HTTP ist aktiviert. Nur in einem vertrauenswürdigen, abgeschotteten Heimnetz verwenden; niemals Ports ins Internet weiterleiten.", "warning");
addEvent("FrozenRun-Webserver gestartet.", "info");
});
// ============================================================
// Discord-Integration (Zugangsdaten werden lokal in der Windows-App verschlüsselt gespeichert)
// ============================================================
function discordCanControl(interaction) {
  if (!interaction.inGuild()) return false;
  const member = interaction.member;
  const roles = member?.roles?.cache;
  const allowedRole = roles && [...DISCORD_ALLOWED_ROLE_IDS].some(id => roles.has(id));
  if (DISCORD_ALLOWED_USER_IDS.size || DISCORD_ALLOWED_ROLE_IDS.size) {
    return DISCORD_ALLOWED_USER_IDS.has(interaction.user.id) || Boolean(allowedRole);
  }
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}
function discordStatusText() {
  return [
    `Minecraft: **${mcOnline ? "Online" : connecting ? "Verbindet…" : "Offline"}**`,
    `Spieler: ${MC_USERNAME}`,
    `Server: ${MC_HOST}:${MC_PORT}`,
    `Koordinaten: ${formatKoordinaten()}`,
    `Uptime: ${formatLiveUptime()}`,
    `Laufen: ${laufenAktiv ? "aktiv" : "aus"}`,
    letzterFehler ? `Letzter Fehler: ${String(letzterFehler).slice(0, 300)}` : ""
  ].filter(Boolean).join("\n");
}
async function discordGetChannel(channelId) {
  if (!discordClient || !discordReady || !channelId) return null;
  try {
    const channel = await discordClient.channels.fetch(channelId);
    return channel && channel.isTextBased() && typeof channel.send === "function" ? channel : null;
  } catch (err) {
    console.error("Discord-Kanal nicht erreichbar:", err?.message || err);
    return null;
  }
}
async function sendDiscordLog(message, type = "info") {
  if (!DISCORD_LOG_CHANNEL_ID || !discordReady) return;
  const channel = await discordGetChannel(DISCORD_LOG_CHANNEL_ID);
  if (!channel) return;
  const prefix = type === "error" ? "❌" : type === "warning" ? "⚠️" : type === "success" ? "✅" : "ℹ️";
  try { await channel.send({ content: `${prefix} ${String(message).slice(0, 1800)}`, allowedMentions: { parse: [] } }); }
  catch (err) { console.error("Discord-Log konnte nicht gesendet werden:", err?.message || err); }
}
async function sendDiscordChat(message) {
  if (!DISCORD_CHAT_CHANNEL_ID || !discordReady) return;
  const channel = await discordGetChannel(DISCORD_CHAT_CHANNEL_ID);
  if (!channel) return;
  try { await channel.send({ content: String(message).slice(0, 1900), allowedMentions: { parse: [] } }); }
  catch (err) { console.error("Minecraft-Chat konnte nicht an Discord gesendet werden:", err?.message || err); }
}
function buildDiscordCommands() {
  return [
    new SlashCommandBuilder().setName("dashboard").setDescription("Erstellt oder aktualisiert das FrozenRun-Control-Center in Discord"),
    new SlashCommandBuilder().setName("uptime").setDescription("Erstellt oder aktualisiert die Live-Uptime-Anzeige in Discord"),
    new SlashCommandBuilder().setName("bot-status").setDescription("Zeigt Minecraft-Status und Koordinaten"),
    new SlashCommandBuilder().setName("bot-start").setDescription("Startet den Minecraft-Bot"),
    new SlashCommandBuilder().setName("bot-stop").setDescription("Stoppt den Minecraft-Bot"),
    new SlashCommandBuilder().setName("bot-reconnect").setDescription("Verbindet den Minecraft-Bot neu"),
    new SlashCommandBuilder().setName("bot-home").setDescription("Führt /home afk aus"),
    new SlashCommandBuilder().setName("bot-run").setDescription("Startet die Lauf-Funktion"),
    new SlashCommandBuilder().setName("bot-stoprun").setDescription("Stoppt die Lauf-Funktion"),
    new SlashCommandBuilder().setName("mc-command").setDescription("Führt einen Minecraft-Befehl aus")
      .addStringOption(o => o.setName("befehl").setDescription("Befehl, mit oder ohne führenden Schrägstrich").setRequired(true).setMaxLength(256))
  ].map(command => command.toJSON());
}
function buildDiscordUptimeEmbed() {
  return new EmbedBuilder()
    .setColor(mcOnline ? 0x35d399 : connecting ? 0xf5b942 : 0x667085)
    .setTitle("FrozenRun · Live Uptime")
    .setDescription("Diese Nachricht wird automatisch aktualisiert und nach Bot-Neustarts wiederverwendet.")
    .addFields(
      { name: "Minecraft", value: mcOnline ? "🟢 Online" : connecting ? "🟡 Verbindet…" : "🔴 Offline", inline: true },
      { name: "Laufzeit", value: formatLiveUptime(), inline: true },
      { name: "Spieler", value: String(MC_USERNAME).slice(0, 100), inline: true },
      { name: "Server", value: `${MC_HOST}:${MC_PORT}`.slice(0, 100), inline: false }
    )
    .setFooter({ text: "FrozenRun · Live aktualisiert" })
    .setTimestamp();
}
async function findOrCreateDiscordMessage(channel, title, payload) {
  const recent = await channel.messages.fetch({ limit: 100 });
  const existing = recent.find(message =>
    message.author?.id === discordClient.user.id &&
    message.embeds?.some(embed => embed.title === title)
  );
  if (existing) return existing.edit(payload);
  return channel.send({ ...payload, allowedMentions: { parse: [] } });
}
async function updatePersistentDiscordMessages(createIfMissing = false) {
  if (!discordReady || !discordClient || !DISCORD_DASHBOARD_CHANNEL_ID) return;
  const signature = [
    mcOnline, connecting, laufenAktiv, formatLiveUptime(), formatKoordinaten(),
    aktuellesGeld, letzterFehler || "", discordReady
  ].join("|");
  if (!createIfMissing && signature === discordPersistentSignature && discordDashboardMessage && discordUptimeMessage) return;
  const channel = await discordClient.channels.fetch(DISCORD_DASHBOARD_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased() || !channel.messages) {
    addEvent("Discord-Dashboard-Kanal nicht erreichbar. Prüfe DISCORD_DASHBOARD_CHANNEL_ID und Bot-Rechte.", "error");
    return;
  }
  const dashboardPayload = { embeds: [buildDiscordDashboardEmbed()], components: buildDiscordDashboardComponents(), allowedMentions: { parse: [] } };
  const uptimePayload = { embeds: [buildDiscordUptimeEmbed()], allowedMentions: { parse: [] } };
  try {
    if (discordDashboardMessage) {
      discordDashboardMessage = await discordDashboardMessage.edit(dashboardPayload);
    } else if (createIfMissing) {
      discordDashboardMessage = await findOrCreateDiscordMessage(channel, "FrozenRun · Control Center", dashboardPayload);
    } else {
      const recent = await channel.messages.fetch({ limit: 100 });
      discordDashboardMessage = recent.find(message => message.author?.id === discordClient.user.id && message.embeds?.some(embed => embed.title === "FrozenRun · Control Center")) || null;
      if (discordDashboardMessage) discordDashboardMessage = await discordDashboardMessage.edit(dashboardPayload);
    }
    if (discordUptimeMessage) {
      discordUptimeMessage = await discordUptimeMessage.edit(uptimePayload);
    } else if (createIfMissing) {
      discordUptimeMessage = await findOrCreateDiscordMessage(channel, "FrozenRun · Live Uptime", uptimePayload);
    } else {
      const recent = await channel.messages.fetch({ limit: 100 });
      discordUptimeMessage = recent.find(message => message.author?.id === discordClient.user.id && message.embeds?.some(embed => embed.title === "FrozenRun · Live Uptime")) || null;
      if (discordUptimeMessage) discordUptimeMessage = await discordUptimeMessage.edit(uptimePayload);
    }
    discordPersistentSignature = signature;
  } catch (err) {
    discordPersistentSignature = "";
    addEvent("Discord-Dashboard konnte nicht aktualisiert werden: " + (err?.message || err), "error");
  }
}
function buildDiscordDashboardComponents() {
  const button = (customId, label, style, emoji) =>
    new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setEmoji(emoji);
  const botIsOn = mcOnline || connecting;
  return [
    new ActionRowBuilder().addComponents(
      button("fr_dashboard_toggle_bot", "Ein/Aus", ButtonStyle.Danger, botIsOn ? "⏹️" : "▶️"),
      button("fr_dashboard_reconnect", "Neu Verbinden", ButtonStyle.Secondary, "🔄"),
      button("fr_dashboard_home", "Home AFK", ButtonStyle.Primary, "🏠"),
      button("fr_dashboard_toggle_run", "Laufen An/Aus", ButtonStyle.Success, laufenAktiv ? "🛑" : "🏃")
    )
  ];
}
function buildDiscordDashboardEmbed() {
  const status = mcOnline ? "🟢 Online" : connecting ? "🟡 Verbindet…" : "🔴 Offline";
  const embed = new EmbedBuilder()
    .setColor(mcOnline ? 0x35d399 : connecting ? 0xf5b942 : 0x667085)
    .setTitle("FrozenRun · Control Center")
    .setDescription("Minecraft-Bot live überwachen und mit den Schaltflächen direkt steuern.")
    .addFields(
      { name: "Minecraft", value: status, inline: true },
      { name: "Laufmodus", value: laufenAktiv ? "🟢 Aktiv" : "⚪ Aus", inline: true },
      { name: "Discord", value: discordReady ? "🟢 Verbunden" : "🔴 Nicht verbunden", inline: true },
      { name: "Spieler", value: String(MC_USERNAME).slice(0, 100), inline: true },
      { name: "Server", value: `${MC_HOST}:${MC_PORT}`.slice(0, 100), inline: true },
      { name: "Uptime", value: formatLiveUptime(), inline: true },
      { name: "Koordinaten", value: formatKoordinaten(), inline: true },
      { name: "App-Version", value: APP_VERSION, inline: true },
      { name: "Letzter Fehler", value: letzterFehler ? String(letzterFehler).slice(0, 900) : "Keiner bekannt", inline: false }
    )
    .setFooter({ text: "FrozenRun · Nutze die Buttons zur Steuerung" })
    .setTimestamp();
  return embed;
}
async function handleDiscordInteraction(interaction) {
  if (interaction.isButton()) {
    if (!discordCanControl(interaction)) {
      await interaction.reply({ content: "Du darfst den Minecraft-Bot nicht über Discord steuern.", ephemeral: true });
      return;
    }
    try {
      switch (interaction.customId) {
        case "fr_dashboard_toggle_bot":
          if (mcOnline || connecting) minecraftStoppen();
          else minecraftStarten();
          break;
        case "fr_dashboard_reconnect": minecraftNeuVerbinden(); break;
        case "fr_dashboard_home": await homeAfk(); break;
        case "fr_dashboard_toggle_run":
          if (laufenAktiv) laufenStoppen();
          else laufenStarten();
          break;
        default: return;
      }
      await interaction.update({ embeds: [buildDiscordDashboardEmbed()], components: buildDiscordDashboardComponents(), allowedMentions: { parse: [] } });
    } catch (err) {
      const message = String(err?.message || err).slice(0, 1000);
      if (interaction.deferred || interaction.replied) await interaction.followUp({ content: "Aktion fehlgeschlagen: " + message, ephemeral: true }).catch(() => {});
      else await interaction.reply({ content: "Aktion fehlgeschlagen: " + message, ephemeral: true }).catch(() => {});
      await sendDiscordLog("Dashboard-Schaltfläche: " + message, "error");
    }
    return;
  }
  if (!interaction.isChatInputCommand()) return;
  const command = interaction.commandName;
  if (command === "dashboard" || command === "uptime") {
    if (!discordCanControl(interaction)) {
      await interaction.reply({ content: "Du darfst das FrozenRun-Control-Center nicht verwalten.", ephemeral: true });
      return;
    }
    if (!DISCORD_DASHBOARD_CHANNEL_ID) {
      await interaction.reply({ content: "Bitte trage die Dashboard-Kanal-ID im FrozenRun-Entwicklermodus ein.", ephemeral: true });
      return;
    }
    await updatePersistentDiscordMessages(true);
    const target = command === "uptime" ? discordUptimeMessage : discordDashboardMessage;
    await interaction.reply({
      content: target ? `Die Discord-${command === "uptime" ? "Uptime-Anzeige" : "Control-Center-Nachricht"} wurde aktualisiert: ${target.url}` : "Die Discord-Nachricht konnte nicht erstellt werden. Prüfe die Bot-Rechte im Dashboard-Kanal.",
      ephemeral: true,
      allowedMentions: { parse: [] }
    });
    return;
  }
  if (!discordCanControl(interaction)) {
    await interaction.reply({ content: "Du darfst den Minecraft-Bot nicht über Discord steuern. Bitte konfiguriere DISCORD_ALLOWED_USER_IDS / DISCORD_ALLOWED_ROLE_IDS oder gib Manage Server.", ephemeral: true });
    return;
  }
  try {
    if (command === "bot-status") {
      await interaction.reply({ content: discordStatusText(), ephemeral: true });
    } else if (command === "bot-start") {
      minecraftStarten();
      await interaction.reply({ content: "Minecraft-Bot wird gestartet.\n" + discordStatusText(), ephemeral: true });
    } else if (command === "bot-stop") {
      minecraftStoppen();
      await interaction.reply({ content: "Minecraft-Bot wurde gestoppt.", ephemeral: true });
    } else if (command === "bot-reconnect") {
      minecraftNeuVerbinden();
      await interaction.reply({ content: "Neuverbindung wurde gestartet.", ephemeral: true });
    } else if (command === "bot-home") {
      await homeAfk();
      await interaction.reply({ content: "/home afk wurde ausgeführt.", ephemeral: true });
    } else if (command === "bot-run") {
      laufenStarten();
      await interaction.reply({ content: "Laufen wurde gestartet.", ephemeral: true });
    } else if (command === "bot-stoprun") {
      laufenStoppen();
      await interaction.reply({ content: "Laufen wurde gestoppt.", ephemeral: true });
    } else if (command === "mc-command") {
      const text = interaction.options.getString("befehl", true);
      const output = await sendCommand(text);
      await interaction.reply({ content: `Befehl ausgeführt.${output ? "\n" + String(output).slice(0, 1200) : ""}`, ephemeral: true });
    }
  } catch (err) {
    const message = err?.message || String(err);
    await sendDiscordLog(`Discord-Befehl /${command}: ${message}`, "error");
    const response = { content: `Fehler: ${message.slice(0, 1500)}`, ephemeral: true };
    if (interaction.replied || interaction.deferred) await interaction.followUp(response).catch(() => {});
    else await interaction.reply(response).catch(() => {});
  }
}
async function startDiscordIntegration() {
  if (!DISCORD_TOKEN) {
    addEvent("Discord ist nicht aktiviert (DISCORD_TOKEN fehlt); die lokale App bleibt verfügbar.", "info");
    return;
  }
  if (!DISCORD_CLIENT_ID) {
    addEvent("Discord nicht gestartet: DISCORD_CLIENT_ID fehlt.", "error");
    return;
  }
  try {
    discordClient = new DiscordClient({
      intents: [
        GatewayIntentBits.Guilds,
        ...(DISCORD_CHAT_CHANNEL_ID ? [GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent] : [])
      ]
    });
    discordClient.once(Events.ClientReady, async client => {
      discordReady = true;
      addEvent(`Discord verbunden als ${client.user.tag}.`, "success");
      try {
        const rest = new REST({ version: "10" }).setToken(DISCORD_TOKEN);
        const commands = buildDiscordCommands();
        const route = DISCORD_GUILD_ID
          ? Routes.applicationGuildCommands(DISCORD_CLIENT_ID, DISCORD_GUILD_ID)
          : Routes.applicationCommands(DISCORD_CLIENT_ID);
        await rest.put(route, { body: commands });
        addEvent(`Discord-Slash-Befehle registriert (${commands.length}).`, "success");
      } catch (err) {
        addEvent(`Discord-Slash-Befehle konnten nicht registriert werden: ${err?.message || err}`, "error");
      }
      if (DISCORD_DASHBOARD_CHANNEL_ID) {
        await updatePersistentDiscordMessages(true);
        discordStatusTimer = setInterval(() => {
          void updatePersistentDiscordMessages(false);
        }, 15000);
        discordStatusTimer.unref?.();
      } else {
        addEvent("Dauerhaftes Discord-Control-Center nicht eingerichtet: DISCORD_DASHBOARD_CHANNEL_ID fehlt.", "warning");
      }
      // Absichtlich kein Discord->Minecraft-Chat-Relay: Der Bot sendet keine freien Chatnachrichten.
      if (discordClient.user) {
        discordClient.user.setActivity("Minecraft-Status", { type: ActivityType.Watching });
      }
      const presenceTimer = setInterval(() => {
        const status = `${mcOnline}|${connecting}|${formatKoordinaten()}|${laufenAktiv}`;
        if (status === discordLastStatus) return;
        discordLastStatus = status;
        if (discordClient?.user) {
          discordClient.user.setPresence({
            activities: [{ name: `MC: ${mcOnline ? "Online" : connecting ? "Startet" : "Offline"} · ${formatKoordinaten()}`, type: ActivityType.Watching }],
            status: mcOnline ? "online" : "idle"
          });
        }
      }, 15000);
      presenceTimer.unref?.();
    });
    discordClient.on(Events.InteractionCreate, interaction => {
      void handleDiscordInteraction(interaction).catch(err => console.error("Discord-Interaction-Fehler:", err));
    });
    discordClient.on(Events.Error, err => {
      console.error("Discord-Client-Fehler:", err?.message || err);
    });
    await discordClient.login(DISCORD_TOKEN);
  } catch (err) {
    discordReady = false;
    addEvent(`Discord-Start fehlgeschlagen: ${err?.message || err}`, "error");
  }
}
void startDiscordIntegration();

// ============================================================
// Graceful shutdown
// ============================================================
function shutdown(signal) {
addEvent(`${signal}: FrozenRun wird beendet.`, "warning");
minecraftStoppen();
webServer.close(() => process.exit(0));
setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
function writeDiagnosticLog(label, error) {
  try {
    const directory = process.env.DATA_DIR || __dirname;
    fs.mkdirSync(directory, { recursive: true });
    const detail = error instanceof Error ? (error.stack || error.message) : String(error ?? "");
    fs.appendFileSync(path.join(directory, "frozenrun-diagnostics.log"), `[${nowIso()}] ${label}: ${detail}\n`, "utf8");
  } catch (logError) {
    console.error("FrozenRun-Diagnoseprotokoll konnte nicht geschrieben werden:", logError?.message || logError);
  }
}
process.on("uncaughtException", err => {
letzterFehler = err?.message || String(err);
writeDiagnosticLog("UNCAUGHT EXCEPTION", err);
console.error("UNCAUGHT EXCEPTION:", err);
});
process.on("unhandledRejection", err => {
letzterFehler = err?.message || String(err);
writeDiagnosticLog("UNHANDLED REJECTION", err);
console.error("UNHANDLED REJECTION:", err);
});
// Uptime und Sessions werden regelmäßig aufgeräumt.
setInterval(() => {
for (const [token, session] of sessions) {
if (Date.now() - session.createdAt > SESSION_TTL_MS) sessions.delete(token);
}
for (const [ip, item] of loginAttempts) {
if (Date.now() - item.since > 10 * 60_000) loginAttempts.delete(ip);
}
}, 60_000).unref();
async function homeAfk() {
if (!mcOnline) throw new Error("Minecraft ist offline.");
await minecraftCommand("/home afk");
addChat("FrozenRun", "/home afk ausgeführt.", "system");

}