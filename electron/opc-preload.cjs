const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("company", {
  run: body => ipcRenderer.invoke("opc:local", body),
});
