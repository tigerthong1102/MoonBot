// Runs before the hashed entry. The app's own chunk guard cannot run if the entry itself is missing.
(() => {
  const entry = document.querySelector('script[type="module"][src^="/assets/index-"]');
  const opening = document.getElementById("web-opening");
  if (!entry || !opening) return;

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
      } catch { /* The visible reload link remains usable while offline. */ }
    }
    if (opening.isConnected && navigator.onLine) location.reload();
  }, { once: true });
})();
