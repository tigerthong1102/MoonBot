const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("account", {
  request: (operation, args) => ipcRenderer.invoke("account-request", operation, args),
  listen: (notify) => {
    ipcRenderer.on("account-update", (_event, change) => notify(change));
  },
});
