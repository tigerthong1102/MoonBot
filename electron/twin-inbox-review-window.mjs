import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { app, BrowserWindow, screen } from "electron";
import chrome from "./skin-overlay.cjs";

// The isolated page has no access to the application session or its font URLs.
let fontFaces;
function bundledTextFaces() {
  if (fontFaces !== undefined) return fontFaces;
  const dir = app.isPackaged ? join(process.resourcesPath, "review-font")
    : fileURLToPath(new URL("../node_modules/@fontsource-variable/geist/", import.meta.url));
  fontFaces = readFileSync(join(dir, "index.css"), "utf8").replace(
    /url\(\.\/files\/(geist-[a-z-]+-wght-normal\.woff2)\)/g,
    (_, name) => "url(data:font/woff2;base64," + readFileSync(join(dir, "files", name)).toString("base64") + ")",
  );
  return fontFaces;
}

// No preload, app session, remote content, or renderer IPC. Only the static shell
// appears in navigation history. User content is assigned through textContent.
const shell = ({ color, symbolColor }, font) => `<!doctype html><meta charset=utf-8>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'">
<style>
${bundledTextFaces()}
body{font:13px/18px ${font};margin:20px;color:${symbolColor};background:${color}}
h1{font-size:20px;font-weight:600;line-height:26px;letter-spacing:-.01em}pre{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;
font:inherit;padding:12px;background:color-mix(in srgb, currentColor 8%, ${color});overflow:auto}
footer{display:flex;gap:14px;flex-wrap:wrap}button{font:inherit;padding:8px 14px;color:inherit;background:${color};border:1px solid currentColor;border-radius:4px}button:disabled{opacity:.55}
</style><h1></h1><pre></pre><footer><button></button><button disabled></button></footer>`;

// Serialized into the isolated window. Re-measure on click, including after zoom
// or font changes. A clipped page can only be cancelled.
async function present({ message, detail, buttons }) {
  const title = document.querySelector("h1"), text = document.querySelector("pre");
  const [cancel, allow] = document.querySelectorAll("button");
  title.textContent = message;
  text.textContent = detail;
  cancel.textContent = buttons[0];
  allow.textContent = buttons[1];
  await document.fonts.ready;
  cancel.focus();
  const fits = () => [title, text, cancel, allow].every(element => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.left >= 0 && box.top >= 0 &&
      box.right <= innerWidth && box.bottom <= innerHeight &&
      element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth;
  });
  const update = () => {
    const disabled = !fits();
    if (allow.disabled !== disabled) allow.disabled = disabled;
  };
  new ResizeObserver(update).observe(document.body);
  addEventListener("resize", update);
  addEventListener("scroll", update);
  const viewport = new IntersectionObserver(update, { threshold: [0, 1] });
  for (const element of [title, text, cancel, allow]) viewport.observe(element);
  visualViewport?.addEventListener("resize", update);
  const timer = setInterval(update, 200);
  addEventListener("pagehide", () => clearInterval(timer), { once: true });
  update();
  return new Promise(resolve => {
    cancel.onclick = () => resolve(false);
    allow.onclick = event => resolve(event.isTrusted && document.hasFocus() && fits());
    addEventListener("keydown", event => { if (event.key === "Escape") resolve(false); });
  });
}

export async function showInboxReview(parent, { signal, message, detail, buttons }, skin) {
  if (signal.aborted || parent.isDestroyed()) return { response: 0 };
  const palette = chrome.skinChrome(skin);
  const win = new BrowserWindow({
    parent, modal: true, show: false, backgroundColor: palette.color, width: 760, height: 640, autoHideMenuBar: true,
    title: message, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      devTools: false, webviewTag: false, backgroundThrottling: false, partition: "twin-private-review" },
  });
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  signal.addEventListener("abort", close, { once: true });
  const contents = win.webContents;
  try {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(shell(palette, chrome.skinTextFont(skin))));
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
