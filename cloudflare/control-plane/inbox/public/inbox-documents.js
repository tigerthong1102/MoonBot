import { t } from "./inbox-i18n.js";

const desktop = window.startupbotInboxFiles;
const lookups = new WeakMap();
desktop?.onSaved(key => {
  for (const card of document.querySelectorAll(".file-card")) lookups.get(card)?.(key);
});

export function revealFile(card, post, url) {
  if (!desktop) return;
  const keys = [url];
  if (post.clientNonce) keys.push("picked:" + post.clientNonce);
  const link = document.createElement("button");
  link.type = "button";
  link.className = "reveal-file";
  link.textContent = t(desktop.mac ? "attach.showInFinder" : "attach.showInFolder");
  link.onclick = async event => {
    event.stopPropagation();
    if (!await Promise.resolve(desktop.reveal(keys)).catch(() => false)) link.remove();
  };
  const update = async key => {
    if (key && !keys.includes(key)) return;
    if (await desktop.has(keys).catch(() => false)) card.querySelector("small")?.append(link);
  };
  lookups.set(card, update);
  void update();
}

export function documentKind(name) {
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.(?:txt|csv|md|markdown|plugin\.json)$/i.test(name)) return "text";
}

async function read(source, signal, limit) {
  if (source instanceof File) return source.slice(0, limit).arrayBuffer();
  const response = await fetch(source, { signal, redirect: "error" });
  if (!response.ok) throw Error("unavailable");
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < limit) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value.subarray(0, limit - total));
      total += value.byteLength;
    }
  } finally { await reader.cancel().catch(() => {}); }
  return new Blob(chunks).arrayBuffer();
}

async function pdfDocument(bytes, signal) {
  if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") throw Error("invalid_pdf");
  const pdf = await import("./pdfjs/pdf.js");
  signal.throwIfAborted();
  pdf.GlobalWorkerOptions.workerSrc = new URL("./pdfjs/pdf.worker.js", import.meta.url).href;
  const task = pdf.getDocument({ data: bytes, useWasm: false, disableFontFace: true, isEvalSupported: false,
    maxImageSize: 8_294_400, enableXfa: false, useSystemFonts: true, stopAtErrors: true });
  signal.addEventListener("abort", () => { void task.destroy().catch(() => {}); }, { once: true });
  return task.promise;
}

async function renderPage(pdf, pageNumber, maxSide, signal) {
  const page = await pdf.getPage(pageNumber);
  signal.throwIfAborted();
  const normal = page.getViewport({ scale: 1 });
  const scale = maxSide / Math.max(normal.width, normal.height);
  if (!Number.isFinite(scale) || scale <= 0) throw Error("page_size");
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  try {
    await page.render({ canvas, viewport, annotationMode: 0 }).promise;
    return canvas;
  } finally { page.cleanup(); }
}

const thumbnails = new WeakMap();
let nextPreview = Promise.resolve();
const watched = new Set();
export function discardOldPreviews() {
  for (const icon of watched) {
    if (icon.isConnected) continue;
    observer.unobserve(icon);
    watched.delete(icon);
  }
}
const observer = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    observer.unobserve(target);
    watched.delete(target);
    nextPreview = nextPreview.then(async () => {
      if (!target.isConnected) return;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const { kind, source } = thumbnails.get(target);
        const data = await read(source, controller.signal, kind === "pdf" ? 1_000_000 : 1200);
        if (!target.isConnected) return;
        const result = kind === "pdf"
          ? await renderPage(await pdfDocument(data, controller.signal), 1, 160, controller.signal)
          : document.createElement("span");
        if (kind === "text") result.textContent = new TextDecoder().decode(data);
        result.className = "document-thumb";
        result.setAttribute("aria-hidden", "true");
        if (target.isConnected) target.replaceWith(result);
      } catch {
        return;
      } finally { clearTimeout(timer); controller.abort(); }
    });
  }
});

export function fileIcon(icon, name, size, source) {
  const kind = documentKind(name);
  if (kind && size > 0 && size <= 1_000_000 && !navigator.connection?.saveData) {
    thumbnails.set(icon, { kind, source });
    observer.observe(icon);
    watched.add(icon);
    queueMicrotask(discardOldPreviews);
  }
  return icon;
}

export function fileActions(item, icon) {
  const controls = document.createElement("div");
  controls.className = "file-actions";
  const ios = new URLSearchParams(location.search).get("mobile") === "ios";
  function add(key, action) {
    const control = document.createElement("button");
    control.type = "button";
    control.title = t(key);
    control.setAttribute("aria-label", t(key));
    control.append(action === "share" ? icon("share") : t(key));
    control.onclick = async () => {
      control.disabled = true;
      try {
        if (desktop?.mac) {
          if (!await desktop.present(item.url, action)) throw Error("unavailable");
        } else if (ios) {
          const download = document.createElement("a");
          download.href = item.url;
          download.download = item.post.body;
          download.click();
        }
      } catch {
        if (controls.isConnected) {
          const dialog = controls.closest("dialog");
          const error = dialog.querySelector(".file-action-error") ?? document.createElement("div");
          error.className = "file-action-error";
          error.setAttribute("role", "alert");
          error.textContent = t("personalInbox.unavailable");
          dialog.append(error);
          setTimeout(() => error.remove(), 4500);
        }
      } finally { control.disabled = false; }
    };
    controls.append(control);
  }
  if (item.post.privateURL) return controls;
  if (desktop?.mac || ios) add("chat.preview.share", "share");
  if (desktop?.mac && /\.(?:pdf|png|jpe?g|gif|webp)$/i.test(item.post.body)) add("personalInbox.openWithPreview", "preview");
  return controls;
}

export async function showDocument({ dialog, item, exit, save, signal, icon }) {
  const bar = document.createElement("div");
  bar.className = "document-bar";
  const title = document.createElement("strong");
  title.textContent = item.post.body;
  const body = document.createElement("div");
  body.className = "document-content";
  body.textContent = t("settings.customThemes.loading");
  bar.append(title, fileActions(item, icon), exit);
  dialog.append(bar, body);
  dialog.showModal();
  try {
    const kind = documentKind(item.post.body);
    const bytes = await read(item.url, signal, kind === "text" ? 512_000 : 100_000_000);
    signal.throwIfAborted();
    if (kind === "text") {
      const pre = document.createElement("pre");
      const text = new TextDecoder().decode(bytes);
      pre.textContent = (item.post.body.endsWith(".plugin.json") ? JSON.stringify(JSON.parse(text), null, 2) : text) + (item.post.fileSize > bytes.byteLength ? "\n…" : "");
      body.replaceChildren(pre);
      return;
    }
    const pdf = await pdfDocument(bytes, signal);
    signal.throwIfAborted();
    const zoom = document.createElement("button");
    zoom.textContent = t("pdf.zoomIn");
    zoom.onclick = () => {
      const enlarged = body.classList.toggle("zoomed");
      zoom.textContent = t(enlarged ? "pdf.fitWidth" : "pdf.zoomIn");
      body.scrollLeft = 0;
      body.scrollTop = enlarged ? body.scrollTop * 2 : body.scrollTop / 2;
    };
    bar.insertBefore(zoom, bar.querySelector(".file-actions"));
    let index = 1;
    function step(key, distance) {
      const control = document.createElement("button");
      control.textContent = t(key);
      control.onclick = () => turn(index + distance);
      return control;
    }
    const previous = step("inbox.action.previous", -1);
    const next = step("inbox.action.next", 1);
    const count = document.createElement("span");
    const controls = document.createElement("div");
    controls.className = "document-pages";
    controls.append(previous, count, next);
    if (pdf.numPages > 1 && !signal.aborted) dialog.append(controls);
    async function turn(number) {
      if (signal.aborted || number < 1 || number > pdf.numPages) return;
      previous.disabled = next.disabled = true;
      try {
        const canvas = await renderPage(pdf, number, 2048, signal);
        if (signal.aborted) return;
        index = number;
        count.textContent = index + " / " + pdf.numPages;
        body.replaceChildren(canvas);
        body.scrollTo(0, 0);
      } catch {
        if (!signal.aborted) body.replaceChildren(t("remoteDesktop.previewUnavailable"), save);
      } finally {
        previous.disabled = index === 1;
        next.disabled = index === pdf.numPages;
      }
    }
    await turn(1);
  } catch {
    if (!signal.aborted) body.replaceChildren(t("remoteDesktop.previewUnavailable"), save);
  }
}
