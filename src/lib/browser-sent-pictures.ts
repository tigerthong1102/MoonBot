// Keep previews out of messages, exports, and subsequent model requests.
// sessionStorage is tab-scoped and optional. Large batches still work in memory.
const prefix = "startupbot.web.sent-pictures.";
const budget = 3_000_000;
const live = new Map<string, string[]>();
let scope: string | undefined;

function valid(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 10 &&
    value.every(src => typeof src === "string" && src.length <= 850000 &&
      src.startsWith("data:image/jpeg;base64,/9j/") && !/[^a-zA-Z0-9+/=]/.test(src.slice(23)));
}

export function scopePictures(session?: string) {
  live.clear();
  scope = session ? prefix + encodeURIComponent(session) + "." : undefined;
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix) && (!scope || !key.startsWith(scope))) sessionStorage.removeItem(key);
    }
  } catch { /* Private browsing can disable storage. */ }
}

function pictureKey(thread: string, sendId: string) {
  return scope + JSON.stringify([thread, sendId]);
}

export function rememberPictures(thread: string, sendId: string, input: string | string[]) {
  const pictures = Array.isArray(input) ? input : [input];
  if (!scope || !valid(pictures)) return;
  const key = pictureKey(thread, sendId);
  live.delete(key);
  live.set(key, pictures);
  let bytes = 0;
  for (const [id, batch] of Array.from(live).reverse()) {
    for (const src of batch) bytes += src.length;
    if (bytes > 17000000) live.delete(id);
  }
  try {
    sessionStorage.removeItem(key);
    const encoded = JSON.stringify(pictures);
    if (encoded.length > budget) return;
    let used = encoded.length;
    for (const id of Object.keys(sessionStorage).filter(id => id.startsWith(prefix)).reverse()) {
      const size = sessionStorage.getItem(id)?.length ?? 0;
      if (used + size > budget) sessionStorage.removeItem(id);
      else used += size;
    }
    sessionStorage.setItem(key, encoded);
  } catch { /* Quota must never block a send. */ }
}

export function sentPictures(thread: string, sendId?: string): string[] | undefined {
  if (!scope || !sendId) return;
  const key = pictureKey(thread, sendId);
  const found = live.get(key);
  if (found) return found;
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (valid(value)) return value;
  } catch { /* Corrupt or unavailable cache. */ }
}
