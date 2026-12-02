"use strict";
const { app, BrowserWindow, Tray, Menu, nativeImage, shell } = require("electron");
const crypto = require("crypto");
const path = require("path");
let mainWindow, tray, quitting = false;
const port = 18764;
process.env.HOST = "127.0.0.1";
process.env.PORT = String(port);
process.env.WEB_PASSWORD = process.env.WEB_PASSWORD || crypto.randomBytes(24).toString("base64url");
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
  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
}
function createTray() {
  tray = new Tray(nativeImage.createEmpty());
  tray.setToolTip("FrozenRun läuft");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "FrozenRun öffnen", click: () => mainWindow?.show() },
    { label: "Beenden", click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on("double-click", () => mainWindow?.show());
}
app.whenReady().then(() => {
  process.env.DATA_DIR = path.join(app.getPath("userData"), "data");
  require("../index.js");
  const started = Date.now();
  const poll = setInterval(() => {
    const http = require("http");
    const req = http.get(`http://127.0.0.1:${port}/`, res => {
      res.resume(); clearInterval(poll); createWindow(); createTray();
    });
    req.on("error", () => { if (Date.now() - started > 20000) { clearInterval(poll); app.quit(); } });
    req.setTimeout(800, () => req.destroy());
  }, 250);
});
app.on("activate", () => mainWindow?.show());
app.on("before-quit", () => { quitting = true; });
