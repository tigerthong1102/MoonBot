importScripts("engine.js");

async function get(url, signal) {
  const response = await fetch(url, { signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
  if (!response.ok) throw Error("TinyASR unavailable");
  return response;
}

async function verified(response, spec) {
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== spec.bytes) throw Error("TinyASR length");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  if (hex !== spec.sha256) throw Error("TinyASR checksum");
  return bytes;
}

async function modelBytes(catalog, name, signal) {
  const spec = catalog.models[name];
  const url = "https://raw.githubusercontent.com/dkaraush/tinyasr/" + catalog.revision + "/models/" + name + ".tzf.gz";
  let cache, saved;
  try {
    cache = await caches.open("startupbot-dictation-v1");
    saved = await cache.match(url);
  } catch { /* Private browsing can disable Cache Storage. */ }
  if (saved) {
    try { return await verified(saved, spec); }
    catch { await cache.delete(url).catch(() => {}); }
  }
  const model = await verified(await get(url, signal), spec);
  if (cache) await cache.put(url, new Response(model)).catch(() => {});
  return model;
}

async function open(tag) {
  const signal = AbortSignal.timeout(90000);
  const catalog = await (await get("tinyasr-catalog.json", signal)).json();
  const id = TinyASR.route(tag);
  if (!Object.hasOwn(catalog.routes, id)) throw Error("TinyASR language");
  const { language, model } = catalog.routes[id];
  const blob = path => get(path, signal).then(r => r.arrayBuffer());
  return TinyASR.create(await blob("tinyasr.wasm"), await blob("vad.bin"),
    await modelBytes(catalog, model, signal), language);
}

let session;
self.onmessage = async ({ data }) => {
  try {
    if (data.tag) {
      session = await open(data.tag);
      postMessage({ ready: true });
    } else if (data.finish) {
      postMessage({ final: true, text: session.finish() });
    } else {
      postMessage({ text: session.push(data) });
    }
  } catch {
    postMessage({ failed: true });
  }
};
