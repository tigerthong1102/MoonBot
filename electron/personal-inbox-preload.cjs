const { contextBridge, ipcRenderer, webUtils } = require("electron");

const origin = process.argv.find(arg => arg.startsWith("--startupbot-inbox-origin="))?.slice("--startupbot-inbox-origin=".length);
if (process.isMainFrame && origin && location.origin === origin) {
  contextBridge.exposeInMainWorld("startupbotPrivateTwin", {
    draft: input => navigator.userActivation.isActive ? ipcRenderer.invoke("personal-inbox:private-draft",input) : Promise.resolve(null),
  });
  contextBridge.exposeInMainWorld("startupbotInboxSkills", {
    choose: input => navigator.userActivation.isActive ? ipcRenderer.invoke("personal-inbox:choose-skill", input) : Promise.resolve(null),
  });
  contextBridge.exposeInMainWorld("startupbotInboxFiles", {
    mac: process.platform === "darwin",
    present: (path, action) => {
      if (!navigator.userActivation.isActive || process.platform !== "darwin") return Promise.resolve(false);
      return ipcRenderer.invoke("personal-inbox:present-file", path, action);
    },
    track: (file, nonce) => {
      if (!(file instanceof File) || typeof nonce !== "string") return;
      const path = webUtils.getPathForFile(file);
      if (path) ipcRenderer.send("personal-inbox:file-picked", "picked:" + nonce, path);
    },
    has: keys => ipcRenderer.invoke("personal-inbox:file-lookup", keys, false),
    reveal: keys => navigator.userActivation.isActive && ipcRenderer.invoke("personal-inbox:file-lookup", keys, true),
    onSaved: listener => { ipcRenderer.on("personal-inbox:file-saved", (_event, key) => listener(key)); },
  });
  contextBridge.exposeInMainWorld("startupbotInboxVoice", {
    requestMicrophone: () => navigator.userActivation.isActive &&
      ipcRenderer.invoke("personal-inbox:request-microphone"),
    dictate: (action, id) => {
      if (action === "start" && !navigator.userActivation.isActive) return Promise.resolve(false);
      return ipcRenderer.invoke("personal-inbox:dictate", action, id);
    },
    captionPCM: (id, pcm) => {
      if (!navigator.userActivation.isActive || typeof pcm !== "string" || !pcm || pcm.length > 2645336) return Promise.resolve(false);
      return ipcRenderer.invoke("personal-inbox:dictate", "caption", id, pcm);
    },
    onDictation: (listener) => {
      const receive = (_event, message) => listener(message);
      ipcRenderer.on("personal-inbox:dictation", receive);
      return () => ipcRenderer.removeListener("personal-inbox:dictation", receive);
    },
  });
}
