// Electron 43 does not cancel a native Keychain request when its caller times out.
// An already-running Chromium Keychain worker blocks process shutdown until macOS answers.
export function createMacKeychainQuit({ platform, storage, quit, windowForDialog, dialog, t, isClosing, promptDelay = 300 }) {
  if (platform !== "darwin") return { storage, deferQuit: () => false, showIfWaiting() {} };

  let pending = 0;
  let waiting = null;

  function clear(request) {
    if (waiting !== request) return;
    waiting = null;
    clearTimeout(request.timer);
    request.sheet?.abort();
  }

  function showIfWaiting() {
    const request = waiting;
    if (!request || !request.ready || request.shown || !pending) return;
    const parent = windowForDialog();
    // Electron runs a parentless macOS message box synchronously and ignores its AbortSignal.
    if (!parent || parent.isDestroyed() || !parent.isVisible()) return;
    request.shown = true;
    const sheet = new AbortController();
    request.sheet = sheet;
    const options = {
      type: "info",
      message: t("native.dialog.keychainQuit.title"),
      detail: t("native.dialog.keychainQuit.detail"),
      buttons: request.committed ? [t("native.common.ok")] : [t("native.dialog.keychainQuit.wait"), t("native.dialog.keychainQuit.cancel")],
      defaultId: 0,
      cancelId: request.committed ? 0 : 1,
      signal: sheet.signal,
    };
    void (async () => {
      try {
        const { response } = await dialog.showMessageBox(parent, options);
        if (response === 1 && !request.committed && !sheet.signal.aborted) clear(request);
      } catch {
        // A parent can disappear while its sheet is opening. Keep the queued quit.
        if (waiting === request) request.shown = false;
      }
    })();
  }

  async function track(invoke) {
    if (isClosing()) throw new Error("The credential store is closing");
    pending++;
    try {
      return await invoke();
    } finally {
      pending--;
      const request = waiting;
      if (!pending && request) {
        // Let consumers finish a chained availability check, encryption and atomic save.
        setImmediate(() => {
          if (waiting !== request || pending) return;
          clear(request);
          quit();
        });
      }
    }
  }

  function deferQuit(event, committed = false) {
    if (!pending) {
      if (waiting) clear(waiting);
      return false;
    }
    event.preventDefault();
    if (waiting && committed && !waiting.committed) clear(waiting);
    if (!waiting) {
      const request = { committed, ready: false, shown: false };
      waiting = request;
      request.timer = setTimeout(() => {
        if (waiting !== request) return;
        request.ready = true;
        showIfWaiting();
      }, promptDelay);
    } else {
      showIfWaiting();
    }
    return true;
  }

  return {
    pending: () => pending > 0,
    storage: {
      isAsyncEncryptionAvailable: () => track(() => storage.isAsyncEncryptionAvailable()),
      encryptStringAsync: value => track(() => storage.encryptStringAsync(value)),
      decryptStringAsync: value => track(() => storage.decryptStringAsync(value)),
    },
    deferQuit,
    showIfWaiting,
  };
}

export function installQuitSignals(target, platform, quit) {
  if (platform === "darwin") {
    target.on("SIGINT", quit);
    target.on("SIGTERM", quit);
    return;
  }
  // A second signal retains Node's default forced exit for Linux package managers and watchdogs.
  let requested = false;
  const once = () => {
    if (requested) return;
    requested = true;
    quit();
  };
  target.once("SIGINT", once);
  target.once("SIGTERM", once);
}
