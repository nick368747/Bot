"use strict";
const { app, BrowserWindow, Tray, Menu, nativeImage, session, shell } = require("electron");
const crypto = require("crypto");
const http = require("http");
const path = require("path");
let mainWindow, tray, quitting = false;
const port = 18764;
const password = crypto.randomBytes(32).toString("base64url");
process.env.HOST = "127.0.0.1";
process.env.PORT = String(port);
process.env.WEB_PASSWORD = password;
function requestLogin() {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ password });
    const req = http.request({ hostname: "127.0.0.1", port, path: "/api/login", method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } }, res => {
      res.resume();
      const cookie = (res.headers["set-cookie"] || []).find(v => v.startsWith("frozenrun_session="));
      if (res.statusCode !== 200 || !cookie) return reject(new Error("Lokale Anmeldung fehlgeschlagen"));
      const pair = cookie.split(";")[0].split("=");
      resolve({ name: pair[0], value: decodeURIComponent(pair.slice(1).join("=")) });
    });
    req.on("error", reject); req.end(body);
  });
}
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1050, minHeight: 680,
    show: false, backgroundColor: "#080d18", title: "FrozenRun",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("close", event => { if (!quitting) { event.preventDefault(); mainWindow.hide(); } });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  requestLogin().then(async cookie => {
    await mainWindow.webContents.session.cookies.set({
      url: `http://127.0.0.1:${port}`, name: cookie.name, value: cookie.value,
      httpOnly: true, sameSite: "strict", path: "/"
    });
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(`http://127.0.0.1:${port}/`);
  }).catch(err => { console.error(err); app.quit(); });
}
function createTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, "../app-icon.svg"));
  tray = new Tray(icon);
  tray.setToolTip("FrozenRun läuft");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "FrozenRun öffnen", click: () => mainWindow?.show() },
    { type: "separator" },
    { label: "Beenden", click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on("double-click", () => mainWindow?.show());
}
app.whenReady().then(() => {
  app.setAppUserModelId("de.frozenrun.desktop");
  app.setLoginItemSettings({ openAtLogin: true });
  process.env.DATA_DIR = path.join(app.getPath("userData"), "data");
  process.env.MC_PROFILES_FOLDER = path.join(app.getPath("userData"), "minecraft");
  require("../index.js");
  const started = Date.now();
  const poll = setInterval(() => {
    const req = http.get(`http://127.0.0.1:${port}/health`, res => {
      res.resume();
      if (res.statusCode === 200) { clearInterval(poll); createWindow(); createTray(); }
    });
    req.on("error", () => { if (Date.now() - started > 20000) { clearInterval(poll); app.quit(); } });
    req.setTimeout(800, () => req.destroy());
  }, 250);
});
app.on("activate", () => mainWindow?.show());
app.on("before-quit", () => { quitting = true; });
