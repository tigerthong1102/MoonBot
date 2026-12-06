import { BrowserWindow, screen } from "electron";

// No preload, app session, remote content, or renderer IPC. Only the static shell
// appears in navigation history. User content is assigned through textContent.
const shell = `<!doctype html><meta charset=utf-8>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>
body{font:17px/1.45 system-ui;margin:20px;color:#162436;background:white}
h1{font-size:19px}pre{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;
font:18px/1.6 monospace;padding:12px;background:#edf3f9;overflow:auto}
footer{display:flex;gap:14px;flex-wrap:wrap}button{font:inherit;padding:8px 14px}
</style><h1></h1><pre></pre><footer><button></button><button disabled></button></footer>`;

// Serialized into the isolated window. Re-measure on click, including after zoom
// or font changes. A clipped page can only be cancelled.
function present({ message, detail, buttons }) {
  const title = document.querySelector("h1"), text = document.querySelector("pre");
  const [cancel, allow] = document.querySelectorAll("button");
  title.textContent = message;
  text.textContent = detail;
  cancel.textContent = buttons[0];
  allow.textContent = buttons[1];
  cancel.focus();
  const fits = () => [title, text, cancel, allow].every(element => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
      box.right <= innerWidth && box.bottom <= innerHeight &&
      element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth;
  });
  const update = () => { allow.disabled = !fits(); };
  new ResizeObserver(update).observe(document.body);
  addEventListener("resize", update);
  addEventListener("scroll", update);
  update();
  return new Promise(resolve => {
    cancel.onclick = () => resolve(false);
    allow.onclick = event => resolve(event.isTrusted && document.hasFocus() && fits());
    addEventListener("keydown", event => { if (event.key === "Escape") resolve(false); });
  });
}

export async function showInboxReview(parent, { signal, message, detail, buttons }) {
  if (signal.aborted || parent.isDestroyed()) return { response: 0 };
  const win = new BrowserWindow({
    parent, modal: true, show: false, width: 760, height: 640, autoHideMenuBar: true,
    title: message, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      devTools: false, webviewTag: false, partition: "twin-private-review" },
  });
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  signal.addEventListener("abort", close, { once: true });
  const contents = win.webContents;
  try {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(shell));
    if (signal.aborted || parent.isDestroyed() || win.isDestroyed()) return { response: 0 };
    parent.webContents.send("twin:review-focus", true);
    win.once("closed", () => {
      if (!parent.isDestroyed()) parent.webContents.send("twin:review-focus", false);
    });
    win.show();
    const closed = new Promise(resolve => win.once("closed", () => resolve(false)));
    const result = await Promise.race([closed, contents.executeJavaScript(
      "(" + present.toString() + ")(" + JSON.stringify({ message, detail, buttons }) + ")",
    )]);
    if (result !== true || signal.aborted || parent.isDestroyed() || win.isDestroyed() || !win.isVisible() || !win.isFocused())
      return { response: 0 };
    const box = win.getContentBounds(), area = screen.getDisplayMatching(box).workArea;
    const visible = box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width &&
      box.y + box.height <= area.y + area.height;
    return { response: visible ? 1 : 0 };
  } catch {
    return { response: 0 };
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}
