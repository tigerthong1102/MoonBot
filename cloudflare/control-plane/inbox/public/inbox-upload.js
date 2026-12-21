export const isMarkdown = name => /\.(?:md|markdown)$/i.test(name);

async function smallerBody(blob, markdown = false) {
  if (typeof CompressionStream !== "function" || blob.size < (markdown ? 2048 : 128 * 1024)) return blob;
  const packed = await new Response(blob.stream().pipeThrough(new CompressionStream("gzip"))).blob();
  return packed.size <= blob.size * 0.95 ? packed : blob;
}

async function compressMixedRegion(blob) {
  const width = 8192;
  if (blob.size <= width * 3) return smallerBody(blob, true);
  const middle = Math.floor((blob.size - width) / 2);
  const samples = new Blob([blob.slice(0, width), blob.slice(middle, middle + width), blob.slice(-width)]);
  const packedSample = await smallerBody(samples, true);
  return packedSample.size <= samples.size * 0.88 ? smallerBody(blob, true) : blob;
}

function fileCompressor() {
  const worker = new Worker("/file-compressor.js", { type: "module" });
  let next = 0;
  let failed = false;
  const pending = new Map();
  worker.onmessage = ({ data }) => {
    pending.get(data.id)?.(data.bytes);
    pending.delete(data.id);
  };
  worker.onerror = () => {
    failed = true;
    for (const finish of pending.values()) finish(null);
    pending.clear();
  };
  return {
    async compress(blob) {
      if (failed) return blob;
      const id = next++;
      const bytes = await new Promise((finish) => {
        pending.set(id, finish);
        worker.postMessage({ id, blob });
      });
      return bytes && bytes.length <= blob.size * 0.95 ? new Blob([bytes]) : blob;
    },
    close() { worker.terminate(); },
  };
}

export async function uploadFile(room, item, me, signal, signedOut) {
  let committed = false;
  async function postFile(url, body, headers) {
    if (item.saved) await item.saved;
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        signal.throwIfAborted();
        response = await fetch(url, { method: "POST", headers, body, signal });
      } catch (error) {
        if (!(error instanceof TypeError) || attempt >= 2) throw error;
      }
      if (response?.ok) {
        if (response.headers.get("x-inbox-published") === "1") committed = true;
        return response;
      }
      if (attempt < 2 && (!response || [502, 503, 504].includes(response.status))) {
        signal.throwIfAborted();
        await new Promise(resolve => {
          const timer = setTimeout(finish, 500 * 2 ** attempt);
          function finish() {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          }
          signal.addEventListener("abort", finish, { once: true });
        });
        continue;
      }
      if (!signal.aborted && response.status === 401) signedOut();
      const details = await response.json().catch(() => ({}));
      throw Error(details.error || "upload_failed");
    }
  }

  async function uploadParts(url, item, headers, partSize, batchParts, compressor, mixed = false) {
    const pack = compressor ? (blob) => compressor.compress(blob) : mixed ? compressMixedRegion : smallerBody;
    const encoding = compressor ? "br" : "gzip";
    const rawBatchParts = me.fileRawBatchParts ?? 0;
    const parts = Array.from({ length: Math.ceil(item.file.size / partSize) },
      (_, i) => item.file.slice(i * partSize, (i + 1) * partSize));
    // A File is immutable. Keep the manifest on this queued upload until success or dismissal.
    if (item.manifest?.partSize !== partSize) {
      const hashes = [];
      let index = 0;
      async function hashNext() {
        while (index < parts.length) {
          signal.throwIfAborted();
          const i = index++;
          const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await parts[i].arrayBuffer()));
          hashes[i] = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, parts.length) }, hashNext));
      item.manifest = { partSize, json: JSON.stringify({ size: item.file.size, hashes }) };
      item.checkpoint?.(item.manifest);
    }
    const manifest = item.manifest.json;
    const start = await postFile(url + "/start", manifest, { ...headers, "content-type": "application/json" });
    const { published, received } = await start.json();
    if (published) return;
    const partHeaders = me.fileAutoPublish ? { ...headers, "x-inbox-publish": "1" } : headers;
    let uploaded = received.reduce((sum, index) => sum + parts[index].size, 0);
    const progress = (index, count) => {
      uploaded += Math.min(count * partSize, item.file.size - index * partSize);
      item.progress?.(Math.floor(uploaded * 100 / item.file.size));
    };
    progress(0, 0);
    const missing = parts.map((_, i) => i).filter((i) => !received.includes(i));
    const groups = [];
    for (const index of missing) {
      const last = groups.at(-1);
      if (last && last.length < batchParts && last.at(-1) + 1 === index) last.push(index);
      else groups.push([index]);
    }
    async function sendPart(group) {
      const index = group[0];
      if (mixed || group.length > 1) {
        const slice = item.file.slice(index * partSize, (group.at(-1) + 1) * partSize);
        const packed = await pack(slice);
        const acceptsRawBatch = group.length <= rawBatchParts;
        if (acceptsRawBatch || (packed !== slice && packed.size <= partSize)) {
          await postFile(url + "/" + index, packed, {
            ...partHeaders, "x-inbox-encoding": packed === slice ? "identity" : encoding, "x-inbox-parts": String(group.length),
          });
          progress(index, group.length);
          return;
        }
      }
      const width = Math.max(rawBatchParts, 1);
      for (let offset = 0; offset < group.length; offset += width) {
        const first = group[offset];
        const span = Math.min(width, group.length - offset);
        const slice = span === 1 ? parts[first] : item.file.slice(first * partSize, (first + span) * partSize);
        const body = await pack(slice);
        await postFile(url + "/" + first, body, {
          ...partHeaders, "x-inbox-encoding": body === slice ? "identity" : encoding, "x-inbox-parts": String(span),
        });
        progress(first, span);
      }
    }
    let next = 0;
    let failure;
    async function sendNext() {
      while (!failure && next < groups.length) {
        const group = groups[next++];
        try {
          await sendPart(group);
        } catch (error) {
          failure = error;
        }
      }
    }
    const connection = globalThis.navigator?.connection;
    const constrained = connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? "");
    const parallel = constrained ? 2 : !compressor && batchParts <= rawBatchParts ? 4 : 3;
    await Promise.all(Array.from({ length: Math.min(parallel, groups.length) }, sendNext));
    if (committed) return;
    if (failure) throw failure;
    await postFile(url + "/complete", null, headers);
  }

  if (item.share) {
    const { kind, bot, afterSeq } = item.share;
    const body = new TextDecoder("utf-8", { fatal:true, ignoreBOM:true }).decode(await item.file.arrayBuffer());
    return postFile("/api/rooms/" + room + "/shares", JSON.stringify({ kind, bot, afterSeq, nonce:item.nonce, body }),
      { "content-type":"application/json", "x-inbox-sender":me.id });
  }
  const url = "/api/rooms/" + room + "/files/" + item.nonce;
  const headers = { "content-type": "application/octet-stream", "x-inbox-name": encodeURIComponent(item.file.name) };
  if (me.id) headers["x-inbox-sender"] = me.id;
  if (item.sender) {
    headers["x-inbox-bot"] = item.sender.bot;
    headers["x-inbox-after"] = String(item.sender.afterSeq);
  }
  const partSize = me.filePartBytes;
  if (partSize && item.manifest?.partSize === partSize && me.fileRawBatchParts)
    return uploadParts(url, item, headers, partSize, me.fileRawBatchParts, null, me.fileGzip);
  if (partSize && item.file.size > 2 * partSize) {
    const middle = Math.floor(item.file.size / 2);
    const sample = new Blob([item.file.slice(0, 65536), item.file.slice(middle, middle + 65536), item.file.slice(-65536)]);
    const packedSample = me.fileGzip ? await smallerBody(sample) : sample;
    const compressible = packedSample !== sample;
    if (item.file.size <= Math.min(3_000_000, (me.fileRawBatchParts ?? 0) * partSize)) {
      const body = compressible ? await smallerBody(item.file) : item.file;
      return postFile(body === item.file ? url : url + "/gzip", body, headers);
    }
    if (!compressible && me.fileRawBatchParts)
      return uploadParts(url, item, headers, partSize, me.fileRawBatchParts, null, me.fileGzip);
    if (!compressible || item.file.size > 20_000_000 || item.file.size * packedSample.size / sample.size > 2 * partSize) {
      const codec = compressible && me.fileBrotli && typeof Worker === "function" ? fileCompressor() : null;
      try {
        const br = codec ? await codec.compress(sample) : sample;
        const useBr = codec && br.size < packedSample.size * 0.98;
        const ratio = sample.size / (useBr ? br.size : packedSample.size);
        const batch = Math.min(me.fileBatchParts ?? 1, Math.max(me.fileRawBatchParts ?? 1, Math.floor(ratio * 0.85)));
        await uploadParts(url, item, headers, partSize, batch, useBr ? codec : null);
      } finally {
        codec?.close();
      }
      return;
    }
  }
  const body = me.fileGzip ? await smallerBody(item.file, isMarkdown(item.file.name)) : item.file;
  if (partSize && body.size > 2 * partSize)
    return uploadParts(url, item, headers, partSize, me.fileBatchParts ?? 1);
  await postFile(body === item.file ? url : url + "/gzip", body, headers);
}
