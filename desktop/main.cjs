"use strict";

const { app, BrowserWindow, Tray, Menu, nativeImage, shell, session, Notification, ipcMain, safeStorage } = require("electron");
const { autoUpdater } = require("electron-updater");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

let mainWindow;
let tray;
let quitting = false;
let port;
let updateCheckTimer;
let updateDownloaded = false;
let desktopSettings = { closeToTray: true, startWithWindows: false, manualUpdateInstall: true };
function writeDesktopDiagnostic(label, details) {
  try {
    const directory = path.join(app.getPath("userData"), "logs");
    fs.mkdirSync(directory, { recursive: true });
    fs.appendFileSync(path.join(directory, "frozenrun-desktop.log"),
      `[${new Date().toISOString()}] ${label}: ${JSON.stringify(details ?? {})}\\n`, "utf8");
  } catch (error) {
    console.error("FrozenRun-Desktopprotokoll konnte nicht geschrieben werden:", error?.message || error);
  }
}
const desktopSettingsFile = () => path.join(app.getPath("userData"), "desktop-settings.json");
const botConfigFile = () => path.join(app.getPath("userData"), "bot-config.enc");
const remoteAccessTokenFile = () => path.join(app.getPath("userData"), "remote-access.enc");
const BOT_CONFIG_KEYS = ["MC_HOST","MC_PORT","MC_USERNAME","DISCORD_TOKEN","DISCORD_CLIENT_ID","DISCORD_GUILD_ID","DISCORD_CHAT_CHANNEL_ID","DISCORD_LOG_CHANNEL_ID","DISCORD_DASHBOARD_CHANNEL_ID","DISCORD_ALLOWED_USER_IDS","DISCORD_ALLOWED_ROLE_IDS","MONEY_TARGET","TPA_PLAYER_NAME","MC_AUTH_FLOW","MC_AUTH_DEVICE"];
function loadOrCreateRemoteAccessToken() {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Windows-Verschlüsselung ist nicht verfügbar; Fernzugriff bleibt deaktiviert.");
  }
  try {
    const token = safeStorage.decryptString(fs.readFileSync(remoteAccessTokenFile()));
    if (/^[A-Za-z0-9_-]{40,}$/.test(token)) return token;
  } catch {}
  const token = crypto.randomBytes(32).toString("base64url");
  fs.mkdirSync(path.dirname(remoteAccessTokenFile()), { recursive: true });
  fs.writeFileSync(remoteAccessTokenFile(), safeStorage.encryptString(token), { mode: 0o600 });
  return token;
}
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
    return event.sender === mainWindow?.webContents &&
      new URL(event.senderFrame?.url || "").origin === localOrigin();
  } catch { return false; }
}

function isTrustedRemoteAccessIpc(event) {
  if (!isTrustedIpc(event)) return false;
  try {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) return false;
    const url = new URL(frame.url);
    return url.origin === localOrigin() &&
      (url.pathname === "/remote-access" || url.pathname === "/remote-access/");
  } catch { return false; }
}
function sendUpdateStatus(status, detail = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("frozenrun:update-status", { status, ...detail });
}
const password = crypto.randomBytes(32).toString("base64url");
const TRAY_ICON_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAABmJLR0QA/wD/AP+gvaeTAAAD/UlEQVRYhcWXbWhVdRzHP/9zH9fKxtR793DTag+mLRaUt7GNsBdulotkTYIWbBBLiOpNPqziKgT2BL6IYVCYQylBQrFMM4t56UHRSnTLW7Yl4bbG7r1n25m6tnvvOb9emGK53d3FGfu+OfDn+/t9P4dzzv/8f4p/JCIefZR1Cp4GyoBs7JWhFKfFYvv8HLXv2qICiI9JoUpxCKHcNE06z56m9+IfjE+M25Ls9XgpKb2Hpcvuu7a0N3ceTUqpCSUinqFLnEQoP3H8G7aE1jPwZz8LfT7cLrctAIlkgujgIEuXlfHm220UlyxB4OMFt6tniBvykm6IHDwclkAgIKFQSHRdF7vV19cnzc3NUlJSKl2/9IpuiAwZshrdkJPRoZQ8uDwooVDI9uAbZZqmNDQ0yJr6taIbIrohX6AbcunrY6ekoKBgVu78v+rp6ZG8vDw5fuqc6IYMa8CtfX0XWejzkZuba8szT6eioiJ8fj893ecBcpwAZiqF0+G8ydzR0cGrr21mcdGSSZu5nC4W35HPE48/SjAYzBjC5XSRTCQAuDn1BkUiEXr7+rlctGFyQ9Lkp85+9n++icdWVrLtna0ZQ1xTWgAATXPgya9Ibyqu5/CxZ1l55EtWraqdEYA2I/eUXZw4Sp9j955903tnBQDQshYyMDAwdwCp+GnuLy+bcd2070AmSsQ7Mbt3sX77QXsBdF3HSowxcaBmSo9YE1gOxYaNL1NYWGgvQHZ2Ni5N4w2fb0pPCmEgMcEn77bxw7ff8d7OD3E4HPYAeL1enJpGxW050zZ6UvxsPPszO3fsoGXduowB7PsKlGLj/ALeb2ubWZ1dAAA+l4dUIsnY2NjcACTFImlZZGVlzQ3A/pE4D1dXo5TKuMaWfWDMMvl0JMbuK8McemvvjGrTArjdbq6kklT/+mPaJh63m0dWrOCzLZvJy8uzD6ClpYXGxkays6c/oYsI7e3t1NTUcPToUWprazPamNICKKUyCgewLItwOIzf7yccDpOfn58RgAbgdLlIppIZBaVTXV0dIyMj169TKZlK4nS5rgOMFhWXEh0c5MKFC/87XNM0LMuiqqoKy7KorKyc1BePx4lFoyxadCfAKLohR3RDZE39WmloaBDTNGf1VNza2irBYIXEhk3RDTnBkCGrdUOkM3JRSkpKpampSXp7e20PjsVi0traKoFAQI589b3ohkjckBeuzoaGfKSg8fee33hl04tEznXh8/ttHc1i0SiBwCJe37qN5cFKgDO583hIwdXJeGiUXcBTAJFIFz3d5xkf/8sWAK/Hy113F3NvWTmapgGcERd1C25R/f/aM+PDUq80ngceAKb/B89Ml4EugT3z5/GBUioB8Dfm4WH5rGlF6gAAAABJRU5ErkJggg==";
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const window = mainWindow;
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
}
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

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    writeDesktopDiagnostic("Renderer-Prozess beendet", details);
  });
  mainWindow.webContents.on("unresponsive", () => {
    writeDesktopDiagnostic("Fenster reagiert nicht", { url: mainWindow?.webContents.getURL() });
  });
  mainWindow.webContents.on("responsive", () => {
    writeDesktopDiagnostic("Fenster reagiert wieder", { url: mainWindow?.webContents.getURL() });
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
  autoUpdater.on("update-available", info => sendUpdateStatus("available", { version: info.version }));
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

  const checkForUpdates = () => {
    autoUpdater.checkForUpdates().catch(error => {
      console.error("FrozenRun-Updateprüfung fehlgeschlagen:", error.message);
    });
  };

  // Erst nach dem Start prüfen; danach regelmäßig, ohne den Bot-Betrieb zu unterbrechen.
  setTimeout(checkForUpdates, 15000);
  updateCheckTimer = setInterval(checkForUpdates, 6 * 60 * 60 * 1000);
}

function createTray() {
  // Electron nativeImage unterstützt PNG/JPEG und unter Windows zusätzlich ICO, aber kein SVG.
  const icon = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_PNG_BASE64, "base64"));
  if (icon.isEmpty()) {
    console.error("FrozenRun-Tray-Symbol konnte nicht geladen werden; Schließen beendet die App statt sie unsichtbar zu verstecken.");
    desktopSettings.closeToTray = false;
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
  if (!hasSingleInstanceLock) return;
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
    try {
      process.env.REMOTE_API_TOKEN = loadOrCreateRemoteAccessToken();
    } catch (remoteError) {
      process.env.REMOTE_API_TOKEN = "";
      console.error("Android-Fernzugriff deaktiviert:", remoteError?.message || remoteError);
    }
    app.setLoginItemSettings({ openAtLogin: desktopSettings.startWithWindows });
    ipcMain.handle("frozenrun:remote-access:get-info", event => { if (!isTrustedRemoteAccessIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf."); return { token: process.env.REMOTE_API_TOKEN || "", port }; });
    ipcMain.handle("frozenrun:remote-access:rotate-token", event => { if (!isTrustedRemoteAccessIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf."); if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows-Verschlüsselung ist nicht verfügbar."); const token = crypto.randomBytes(32).toString("base64url"); fs.writeFileSync(remoteAccessTokenFile(), safeStorage.encryptString(token), { mode: 0o600 }); app.relaunch(); app.exit(0); return { ok: true }; });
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
      const next = readBotConfig();
      for (const key of BOT_CONFIG_KEYS) {
        const raw = value?.[key];
        if (typeof raw === "string" && raw.trim()) next[key] = raw.trim().slice(0, key === "DISCORD_TOKEN" ? 256 : 200);
      }
      if (next.MC_PORT && (!/^[0-9]+$/.test(next.MC_PORT) || Number(next.MC_PORT) < 1 || Number(next.MC_PORT) > 65535)) throw new Error("Minecraft-Port muss zwischen 1 und 65535 liegen.");
      fs.mkdirSync(path.dirname(botConfigFile()), { recursive: true });
      fs.writeFileSync(botConfigFile(), safeStorage.encryptString(JSON.stringify(next)), { mode: 0o600 });
      return { ok: true, restartRequired: true };
    });
    ipcMain.handle("frozenrun:update:check", async event => {
      if (!isTrustedIpc(event)) throw new Error("Nicht autorisierter IPC-Aufruf.");
      if (!app.isPackaged || process.platform !== "win32") throw new Error("Updates sind nur in der installierten Windows-Version verfügbar.");
      const result = await autoUpdater.checkForUpdates();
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
app.on("child-process-gone", (_event, details) => {
  writeDesktopDiagnostic("Electron-Unterprozess beendet", details);
});
process.on("uncaughtException", error => {
  writeDesktopDiagnostic("Electron UNCAUGHT EXCEPTION", { message: error?.message, stack: error?.stack });
});
process.on("unhandledRejection", reason => {
  writeDesktopDiagnostic("Electron UNHANDLED REJECTION", { message: reason?.message || String(reason), stack: reason?.stack });
});
app.on("before-quit", () => {
  quitting = true;
  if (updateCheckTimer) clearInterval(updateCheckTimer);
});
