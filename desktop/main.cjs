"use strict";

const { app, BrowserWindow, Tray, Menu, nativeImage, shell, session, Notification } = require("electron");
const { autoUpdater } = require("electron-updater");
const crypto = require("node:crypto");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

let mainWindow;
let tray;
let quitting = false;
let port;
let updateCheckTimer;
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
    if (!quitting) {
      event.preventDefault();
      mainWindow.hide();
    }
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
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = console;

  autoUpdater.on("update-downloaded", info => {
    if (Notification.isSupported()) {
      new Notification({
        title: "FrozenRun-Update bereit",
        body: `Version ${info.version} wird beim vollständigen Beenden installiert.`
      }).show();
    }
  });

  autoUpdater.on("error", error => {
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

    // Autostart ist standardmäßig aus und wird nur bei ausdrücklicher Opt-in-Umgebung aktiviert.
    app.setLoginItemSettings({ openAtLogin: process.env.FROZENRUN_START_WITH_WINDOWS === "1" });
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
