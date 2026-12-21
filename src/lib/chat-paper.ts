export const paperColors = {
  blue: "var(--color-chat-paper-blue)",
  green: "var(--color-chat-paper-green)",
  purple: "var(--color-chat-paper-purple)",
  pink: "var(--color-chat-paper-pink)",
};
export type Paper = keyof typeof paperColors | "photo" | "default";
export const zoomSteps = [90, 100, 110, 125, 140, 150];
let objectUrl: string | undefined;
let revision = 0;

export function applyZoom(percent: number) {
  if (!zoomSteps.includes(percent) || !window.ogb?.appZoom) return;
  window.ogb.appZoom(percent);
  try { localStorage.setItem("startupbot-app-zoom", String(percent)); } catch { /* Session only. */ }
}

function paperStore(value?: Blob | Paper): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("startupbot-reading", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("appearance");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("appearance", value ? "readwrite" : "readonly");
      const store = tx.objectStore("appearance");
      const result = !value ? store.get("paper") : value === "default" ? store.delete("paper") : store.put(value, "paper");
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

async function show(value: unknown, action: number) {
  const root = document.documentElement;
  const previous = objectUrl;
  if (value instanceof Blob && value.type === "image/jpeg") {
    const url = URL.createObjectURL(value);
    const image = new Image();
    image.src = url;
    try { await image.decode(); }
    catch (error) { URL.revokeObjectURL(url); throw error; }
    if (action !== revision) { URL.revokeObjectURL(url); return; }
    objectUrl = url;
    root.style.setProperty("--chat-paper-fit", Math.max(image.naturalWidth, image.naturalHeight) < 640 ? "auto" : "cover");
    root.style.setProperty("--chat-paper", 'url("' + objectUrl + '")');
    root.dataset.chatPaper = "photo";
  } else if (typeof value === "string" && Object.hasOwn(paperColors, value)) {
    const color = paperColors[value as keyof typeof paperColors];
    root.style.setProperty("--chat-paper", "linear-gradient(" + color + ", " + color + ")");
    root.dataset.chatPaper = value;
  } else {
    root.style.removeProperty("--chat-paper");
    delete root.dataset.chatPaper;
  }
  if (root.dataset.chatPaper !== "photo") {
    root.style.removeProperty("--chat-paper-fit");
    objectUrl = undefined;
  }
  if (previous) URL.revokeObjectURL(previous);
  window.dispatchEvent(new Event("startupbot-reading"));
}

export function restoreReading() {
  try { applyZoom(Number(localStorage.getItem("startupbot-app-zoom"))); } catch { /* Use the current window zoom. */ }
  const opening = revision;
  void paperStore().then(value => { if (opening === revision) return show(value, opening); }).catch(() => {});
}

export async function choosePaper(value: Exclude<Paper, "photo"> | File) {
  const action = ++revision;
  let paper: Paper | Blob = value;
  if (value instanceof File) {
    if (value.size > 10 * 1024 * 1024) throw Error("tooLarge");
    if (!["image/png", "image/jpeg", "image/webp"].includes(value.type)) throw Error("format");
    const image = await createImageBitmap(value);
    try {
      if (Math.max(image.width, image.height) > 8192) throw Error("tooLargeDimensions");
      const scale = Math.min(1, 3840 / Math.max(image.width, image.height), Math.sqrt(8_294_400 / (image.width * image.height)));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw Error("canvas");
      context.imageSmoothingQuality = "high";
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      paper = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(Error("encode")), "image/jpeg", 0.92));
    } finally { image.close(); }
  }
  if (action !== revision) return;
  await paperStore(paper);
  if (action === revision) await show(paper, action);
}
