"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("frozenRunDesktop", Object.freeze({
  openView: view => ipcRenderer.invoke("frozenrun:window:open", view),
  getSettings: () => ipcRenderer.invoke("frozenrun:settings:get"),
  saveSettings: value => ipcRenderer.invoke("frozenrun:settings:save", value),
  restartApp: () => ipcRenderer.invoke("frozenrun:app:restart"),
  getBotConfigStatus: () => ipcRenderer.invoke("frozenrun:bot-config:status"),
  saveBotConfig: value => ipcRenderer.invoke("frozenrun:bot-config:save", value),
  getUpdateStatus: () => ipcRenderer.invoke("frozenrun:update:status"),
  checkForUpdates: () => ipcRenderer.invoke("frozenrun:update:check"),
  installUpdate: () => ipcRenderer.invoke("frozenrun:update:install"),
  onUpdateStatus(callback) {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("frozenrun:update-status", listener);
    return () => ipcRenderer.removeListener("frozenrun:update-status", listener);
  }
}));

// Sidebar links in standalone screens open their matching native app windows.
window.addEventListener("DOMContentLoaded", () => {
  const routes = new Map([["/", "overview"], ["/chat", "chat"], ["/terminal", "terminal"], ["/developer", "developer"], ["/#events", "events"], ["/#discord", "discord"]]);
  document.addEventListener("click", event => {
    const link = event.target.closest("nav a[href]");
    if (!link) return;
    const view = routes.get(link.getAttribute("href"));
    if (!view) return;
    event.preventDefault();
    ipcRenderer.invoke("frozenrun:window:open", view).catch(error => console.error("FrozenRun-Fenster konnte nicht geöffnet werden:", error));
  });
});
