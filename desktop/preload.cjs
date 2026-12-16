"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("frozenRunDesktop", Object.freeze({
  getRemoteAccessToken: () => ipcRenderer.invoke("frozenrun:remote-access:get-token"),
  getRemoteAccessInfo: () => ipcRenderer.invoke("frozenrun:remote-access:get-info"),
  rotateRemoteAccessToken: () => ipcRenderer.invoke("frozenrun:remote-access:rotate-token"),
  getSettings: () => ipcRenderer.invoke("frozenrun:settings:get"),
  saveSettings: value => ipcRenderer.invoke("frozenrun:settings:save", value),
  restartApp: () => ipcRenderer.invoke("frozenrun:app:restart"),
  getBotConfigStatus: () => ipcRenderer.invoke("frozenrun:bot-config:status"),
  saveBotConfig: value => ipcRenderer.invoke("frozenrun:bot-config:save", value),
  checkForUpdates: () => ipcRenderer.invoke("frozenrun:update:check"),
  installUpdate: () => ipcRenderer.invoke("frozenrun:update:install"),
  onUpdateStatus(callback) {
    if (typeof callback !== "function") return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on("frozenrun:update-status", listener);
    return () => ipcRenderer.removeListener("frozenrun:update-status", listener);
  }
}));
