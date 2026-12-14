"use strict";

const { app, BrowserWindow, Tray, Menu, nativeImage, shell, session, Notification, ipcMain, safeStorage } = require("electron");
const { autoUpdater } = require("electron-updater");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { validateBotConfigInput } = require("../lib/config-validation.cjs");

let mainWindow;
let tray;
let quitting = false;
let port;
let updateCheckTimer;
let updateCheckPromise = null;
let updateDownloaded = false;
let currentUpdateStatus = { status: "idle" };
const viewWindows = new Map();
const VIEW_WINDOW_ROUTES = Object.freeze({ overview:{title:"Übersicht",path:"/?view=overview"}, control:{title:"Steuerung",path:"/?view=control"}, chat:{title:"Minecraft-Chat",path:"/chat"}, tools:{title:"Werkzeuge",path:"/?view=tools"}, events:{title:"Protokolle",path:"/?view=events"}, discord:{title:"Discord",path:"/?view=discord"}, terminal:{title:"Bot-Terminal",path:"/terminal"}, settings:{title:"Einstellungen",path:"/?view=settings"}, developer:{title:"Entwicklermodus",path:"/developer"} });
let desktopSettings = { closeToTray: true, startWithWindows: false, manualUpdateInstall: true };
const desktopSettingsFile = () => path.join(app.getPath("userData"), "desktop-settings.json");
const botConfigFile = () => path.join(app.getPath("userData"), "bot-config.enc");
const BOT_CONFIG_KEYS = ["MC_HOST","MC_PORT","MC_USERNAME","MC_AUTH_PROFILE","DISCORD_TOKEN","DISCORD_CLIENT_ID","DISCORD_GUILD_ID","DISCORD_CHAT_CHANNEL_ID","DISCORD_LOG_CHANNEL_ID","DISCORD_DASHBOARD_CHANNEL_ID","DISCORD_ALLOWED_USER_IDS","DISCORD_ALLOWED_ROLE_IDS","MONEY_TARGET","TPA_PLAYER_NAME","MC_AUTH_FLOW","MC_AUTH_DEVICE"];
function readBotConfig() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return {};
    const encrypted = fs.readFileSync(botConfigFile());
    const parsed = JSON.parse(safeStorage.decryptString(encrypted));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch { return {}; }
}
function applyBotConfig() {
  const config = readBotConfig();
  for (const key of BOT_CONFIG_KEYS) {
    if (typeof config[key] === "string" && config[key].trim()) process.env[key] = config[key].trim();
  }
}
function loadDesktopSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(desktopSettingsFile(), "utf8"));
    return { closeToTray: typeof saved.closeToTray === "boolean" ? saved.closeToTray : true, startWithWindows: saved.startWithWindows === true, manualUpdateInstall: saved.manualUpdateInstall !== false };
  } catch { return { closeToTray: true, startWithWindows: false, manualUpdateInstall: true }; }
}
function isTrustedIpc(event) {
  try {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    return Boolean(senderWindow && !senderWindow.isDestroyed() && event.senderFrame === event.sender.mainFrame && new URL(event.senderFrame?.url || "").origin === localOrigin());
  } catch { return false; }
}
function sendUpdateStatus(status, detail = {}) {
  const payload = { status, ...detail };
  currentUpdateStatus = payload;
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send("frozenrun:update-status", payload);
}
function checkForUpdatesOnce() {
  if (updateCheckPromise) return updateCheckPromise;
  updateCheckPromise = autoUpdater.checkForUpdates().catch(error => {
    sendUpdateStatus("error", { message: error.message || "Updateprüfung fehlgeschlagen." });
    console.error("FrozenRun-Updateprüfung fehlgeschlagen:", error.message);
    throw error;
  }).finally(() => { updateCheckPromise = null; });
  return updateCheckPromise;
}
const password = crypto.randomBytes(32).toString("base64url");
const localOrigin = () => `http://127.0.0.1:${port}`;

function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const selectedPort = address && typeof address === "object" ? address.port : 0;
      probe.close(error => error ? reject(error) : resolve(selectedPort));
    });
  });
}

function requestLogin() {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ password });
    const req = http.request({
      hostname: "127.0.0.1",
      port,
      path: "/api/login",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        "Origin": localOrigin()
      }
    }, res => {
      res.resume();
      const cookie = (res.headers["set-cookie"] || []).find(value => value.startsWith("frozenrun_session="));
      if (res.statusCode !== 200 || !cookie) {
        reject(new Error("Lokale Anmeldung fehlgeschlagen"));
        return;
      }
      const pair = cookie.split(";")[0].split("=");
      resolve({ name: pair[0], value: decodeURIComponent(pair.slice(1).join("=")) });
    });
    req.setTimeout(5000, () => req.destroy(new Error("Zeitüberschreitung bei der lokalen Anmeldung")));
    req.on("error", reject);
    req.end(body);
  });
}

function createViewWindow(view) {
  const config = VIEW_WINDOW_ROUTES[view];
  if (!config) throw new Error("Unbekannter FrozenRun-Bereich.");
  const existing = viewWindows.get(view);
  if (existing && !existing.isDestroyed()) { existing.show(); existing.focus(); return existing; }
  const window = new BrowserWindow({ width:1280, height:820, minWidth:920, minHeight:620, show:false, backgroundColor:"#080d18", title:"FrozenRun · " + config.title, webPreferences:{ preload:path.join(__dirname,"preload.cjs"), contextIsolation:true, nodeIntegration:false, sandbox:true, webviewTag:false } });
  viewWindows.set(view, window);
  window.webContents.on("will-navigate", (event,target) => { try { if (new URL(target).origin !== localOrigin()) event.preventDefault(); } catch { event.preventDefault(); } });
  window.webContents.setWindowOpenHandler(({url}) => { try { const target=new URL(url); if (target.protocol==="https:" && !target.username && !target.password) void shell.openExternal(target.toString()); } catch {} return {action:"deny"}; });
  window.once("ready-to-show", () => { if (!window.isDestroyed()) window.show(); });
  window.on("closed", () => { if (viewWindows.get(view) === window) viewWindows.delete(view); });
  window.loadURL(localOrigin()+config.path).catch(error => { console.error("FrozenRun-Fenster konnte nicht geladen werden:",error.message); if (!window.isDestroyed()) window.close(); });
  return window;
}
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1050,
    minHeight: 680,
    show: false,
    backgroundColor: "#080d18",
    title: "FrozenRun",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  });

  mainWindow.webContents.on("will-navigate", (event, target) => {
    try {
      if (new URL(target).origin !== localOrigin()) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (target.protocol === "https:" && !target.username && !target.password) {
        void shell.openExternal(target.toString());
      }
    } catch {
      // Invalid or unsupported URLs are intentionally ignored.
    }
    return { action: "deny" };
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("close", event => {
    if (quitting) return;
    if (desktopSettings.closeToTray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    quitting = true;
    app.quit();
  });

  requestLogin().then(async cookie => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    await mainWindow.webContents.session.cookies.set({
      url: localOrigin(),
      name: cookie.name,
      value: cookie.value,
      httpOnly: true,
      sameSite: "strict",
      path: "/"
    });
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(localOrigin() + "/");
    }
  }).catch(error => {
    console.error("FrozenRun-Anmeldung:", error.message);
    app.quit();
  });
}


function startAutoUpdates() {
  // Alte Dev-Builds und nicht unterstützte Plattformen prüfen keine Releases.
  if (!app.isPackaged || process.platform !== "win32") return;

  autoUpdater.autoDownload = true;
  // Updates werden geladen, aber nur nach ausdrücklichem Klick installiert.
  autoUpdater.autoInstallOnAppQuit = !desktopSettings.manualUpdateInstall;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = console;

  autoUpdater.on("checking-for-update", () => sendUpdateStatus("checking"));
  autoUpdater.on("update-available", info => { updateDownloaded = false; sendUpdateStatus("available", { version: info.version }); });
  autoUpdater.on("update-not-available", info => sendUpdateStatus("current", { version: info.version }));
  autoUpdater.on("download-progress", progress => sendUpdateStatus("downloading", { percent: Math.round(progress.percent || 0) }));
  autoUpdater.on("update-downloaded", info => {
    updateDownloaded = true;
    sendUpdateStatus("downloaded", { version: info.version });
    if (Notification.isSupported()) {
      new Notification({
        title: "FrozenRun-Update bereit",
        body: desktopSettings.manualUpdateInstall
          ? `Version ${info.version} ist bereit. Öffne Einstellungen und klicke auf „Jetzt installieren“.`
          : `Version ${info.version} wird beim vollständigen Beenden installiert.`
      }).show();
    }
  });

  autoUpdater.on("error", error => {
    sendUpdateStatus("error", { message: error.message });
    console.error("FrozenRun-Aktualisierung:", error.message);
  });

  const checkForUpdates = () => { void checkForUpdatesOnce().catch(() => {}); };
  // Single-flight: manuelle und zeitgesteuerte Checks starten keinen doppelten Download.
  setTimeout(checkForUpdates, 15000);
  updateCheckTimer = setInterval(checkForUpdates, 6 * 60 * 60 * 1000);
  updateCheckTimer.unref?.();
}

function createTray() {
  const iconPath = path.join(__dirname, "../app-icon.svg");
  const icon = nativeImage.createFromPath(iconPath);
  if (icon.isEmpty()) {
    console.warn("FrozenRun-Tray-Symbol konnte nicht geladen werden:", iconPath);
    return;
  }
  tray = new Tray(icon);
  tray.setToolTip("FrozenRun läuft");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "FrozenRun öffnen", click: () => mainWindow?.show() },
    { type: "separator" },
    { label: "Beenden", click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on("double-click", () => mainWindow?.show());
}

app.whenReady().then(async () => {
  try {
    port = await reserveLoopbackPort();
    if (!port) throw new Error("Kein freier lokaler Port verfügbar");

    process.env.HOST = "127.0.0.1";
    process.env.PORT = String(port);
    process.env.WEB_PASSWORD = password;
    process.env.DATA_DIR = path.join(app.getPath("userData"), "data");
    process.env.MC_PROFILES_FOLDER = path.join(app.getPath("userData"), "minecraft");

    desktopSettings = loadDesktopSettings();
    applyBotConfig();
    app.setLoginItemSettings({ openAtLogin: desktopSettings.startWithWindows });
    ipcMain.handle("frozenrun:window:open", (event, view) => { if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf."); const key=String(view||""); if (!Object.prototype.hasOwnProperty.call(VIEW_WINDOW_ROUTES,key)) throw new Error("Dieser App-Bereich ist nicht verfügbar."); createViewWindow(key); return {ok:true,view:key}; });
    ipcMain.handle("frozenrun:update:status", event => { if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf."); return { ...currentUpdateStatus }; });
    ipcMain.handle("frozenrun:settings:get", event => { if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf."); return { ...desktopSettings }; });
    ipcMain.handle("frozenrun:settings:save", (event, value) => {
      if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf.");
      const next = {
        closeToTray: value?.closeToTray === true,
        startWithWindows: value?.startWithWindows === true,
        manualUpdateInstall: value?.manualUpdateInstall !== false
      };
      fs.mkdirSync(path.dirname(desktopSettingsFile()), { recursive: true });
      fs.writeFileSync(desktopSettingsFile(), JSON.stringify(next, null, 2), { mode: 0o600 });
      desktopSettings = next;
      app.setLoginItemSettings({ openAtLogin: next.startWithWindows });
      autoUpdater.autoInstallOnAppQuit = !next.manualUpdateInstall;
      return { ok: true, settings: { ...desktopSettings } };
    });
    ipcMain.handle("frozenrun:app:restart", event => { if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf."); app.relaunch(); app.exit(0); });
    ipcMain.handle("frozenrun:bot-config:status", event => {
      if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf.");
      if (!safeStorage.isEncryptionAvailable()) return { available: false, configured: false, fields: {} };
      const config = readBotConfig();
      const fields = {};
      for (const key of BOT_CONFIG_KEYS) fields[key] = Boolean(config[key]);
      return { available: true, configured: Object.values(fields).some(Boolean), fields };
    });
    ipcMain.handle("frozenrun:bot-config:save", (event, value) => {
      if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf.");
      if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows-Verschlüsselung ist nicht verfügbar; Zugangsdaten wurden nicht gespeichert.");
      const sanitized = validateBotConfigInput(value, BOT_CONFIG_KEYS);
      const clearKeys = Array.isArray(value?.clearKeys) ? [...new Set(value.clearKeys)] : [];
      for (const key of clearKeys) if (!BOT_CONFIG_KEYS.includes(key)) throw new Error("Unbekanntes Feld zum Löschen: " + key);
      const next = readBotConfig();
      for (const key of clearKeys) delete next[key];
      for (const [key, raw] of Object.entries(sanitized)) next[key] = raw;
      fs.mkdirSync(path.dirname(botConfigFile()), { recursive: true });
      fs.writeFileSync(botConfigFile(), safeStorage.encryptString(JSON.stringify(next)), { mode: 0o600 });
      return { ok: true, restartRequired: true };
    });
    ipcMain.handle("frozenrun:update:check", async event => {
      if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf.");
      if (!app.isPackaged || process.platform !== "win32") throw new Error("Updates sind nur in der installierten Windows-Version verfügbar.");
      const result = await checkForUpdatesOnce();
      return { ok: true, version: result?.updateInfo?.version || null };
    });
    ipcMain.handle("frozenrun:update:install", event => {
      if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf.");
      if (!updateDownloaded) throw new Error("Es ist noch kein heruntergeladenes Update bereit.");
      autoUpdater.quitAndInstall();
      return { ok: true };
    });
    app.setAppUserModelId("de.frozenrun.desktop");
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));

    require("../index.js");
    startAutoUpdates();

    const started = Date.now();
    const poll = setInterval(() => {
      const req = http.get(localOrigin() + "/health", res => {
        res.resume();
        if (res.statusCode === 200) {
          clearInterval(poll);
          createWindow();
          createTray();
        }
      });
      req.on("error", () => {
        if (Date.now() - started > 20000) {
          clearInterval(poll);
          console.error("FrozenRun-Webserver konnte nicht gestartet werden.");
          app.quit();
        }
      });
      req.setTimeout(800, () => req.destroy());
    }, 250);
  } catch (error) {
    console.error("FrozenRun konnte nicht gestartet werden:", error);
    app.quit();
  }
});

app.on("activate", () => mainWindow?.show());
app.on("before-quit", () => {
  quitting = true;
  if (updateCheckTimer) clearInterval(updateCheckTimer);
});
