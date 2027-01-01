(() => {
  const entry = document.querySelector('script[type="module"][src^="/assets/index-"]');
  const opening = document.getElementById("web-opening");
  if (!opening) return;

  const reload = opening.querySelector("a");
  if (reload) {
    reload.addEventListener("click", event => {
      if (!opening.isConnected || event.defaultPrevented || event.button !== 0 ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      // Keep the current fragment in the browser without exposing it in the link.
      event.preventDefault();
      location.reload();
    });
    const help = opening.querySelector("[data-reload-help]");
    if (help) help.hidden = true;
    reload.hidden = false;
  }
  if (!entry) return;

  entry.addEventListener("error", async () => {
    // A deployment can temporarily return different releases for HTML and assets.
    // Only retry the shell, never repeat an API mutation or reload a mounted chat.
    const key = "startupbot.entry-retry";
    try {
      if (Date.now() - Number(sessionStorage.getItem(key)) < 120000) return;
      sessionStorage.setItem(key, String(Date.now()));
    } catch { return; }
    for (const delay of [1200, 3500, 8000, 16000, 32000]) {
      await new Promise(resolve => setTimeout(resolve, delay));
      if (!opening.isConnected) return;
      try {
        const response = await fetch(entry.src, { method: "HEAD", cache: "no-store", credentials: "omit" });
        if (response.ok && response.headers.get("content-type")?.includes("javascript")) break;
      } catch { continue; }
    }
    if (opening.isConnected && navigator.onLine) location.reload();
  }, { once: true });
})();
