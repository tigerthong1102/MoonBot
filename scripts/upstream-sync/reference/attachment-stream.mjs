import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

function pngChunk(name, data) {
  const payload = Buffer.concat([Buffer.from(name), data]);
  const chunk = Buffer.alloc(8 + payload.length);
  chunk.writeUInt32BE(data.length);
  payload.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(payload), 4 + payload.length);
  return chunk;
}

function grayImage(size) {
  const geometry = Buffer.alloc(13);
  geometry.writeUInt32BE(size);
  geometry.writeUInt32BE(size, 4);
  geometry[8] = 8;
  const rows = Buffer.alloc(size * (size + 1));
  for (let row = 0; row < size; row++) rows.fill(row % 256, row * (size + 1) + 1, (row + 1) * (size + 1));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", geometry),
    pngChunk("IDAT", deflateSync(rows, { level: 0 })), pngChunk("IEND", Buffer.alloc(0))]);
}

export async function measureAttachments({ roots, report, destination }) {
  const png = grayImage(1024);
  const digest = createHash("sha256").update(png).digest("hex");
  const trials = [];
  for (const side of ["reference", "candidate", "candidate", "reference", "reference", "candidate"]) {
    const { launchVerificationServer } = await import(pathToFileURL(join(roots[side], "scripts/control-omb.ts")));
    const server = await launchVerificationServer({});
    try {
      const { url } = server.info;
      assert.equal(new URL(url).hostname, "127.0.0.1");
      const start = performance.now();
      const upload = await fetch(url + "/api/attachments", { method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { origin: url, "content-type": "image/png" }, body: png });
      assert.equal(upload.status, 201);
      const saved = await upload.json();
      const uploaded = performance.now();
      const response = await fetch(url + "/api/attachments/" + encodeURIComponent(basename(saved.path)), {
        redirect: "error", signal: AbortSignal.timeout(15000),
      });
      assert.equal(response.status, 200);
      const hash = createHash("sha256");
      let first, bytes = 0;
      for await (const chunk of response.body) {
        first ??= performance.now();
        bytes += chunk.length;
        hash.update(chunk);
      }
      const end = performance.now();
      assert.equal(bytes, png.length);
      assert.equal(hash.digest("hex"), digest);
      trials.push({ side, bytes, uploadMs: uploaded - start, firstChunkMs: first - uploaded, downloadMs: end - uploaded });
    } finally { await server.close(); }
  }
  writeFileSync(destination, JSON.stringify({ reference: report.reference, candidate: report.candidate, host: report.host,
    versions: report.versions, referenceAdapter: report.referenceAdapter, sha256: digest, trials,
    conditions: "Three interleaved trials per revision. Upload one generated 1024x1024 grayscale PNG to a fresh loopback server, download in chunks and verify byte count and digest. Timings include local HTTP transport and filesystem cache. No remote storage or provider." }, null, 2) + "\n");
}
