import { createHash } from "node:crypto";

async function transfer(url, request, signal, timer) {
  const response = await request(url, {
    headers: { "user-agent": "StartupBot-packager" },
    signal,
  });
  if (!response.ok) throw new Error(`CUA Driver download failed: HTTP ${response.status}`);
  if (!response.body) throw new Error("CUA Driver download returned no response body");
  timer?.refresh();
  const chunks = [];
  for await (const chunk of response.body) {
    timer?.refresh();
    chunks.push(chunk);
  }
  signal.throwIfAborted();
  return Buffer.concat(chunks);
}

export async function downloadWindowsDriver(url, sha256, {
  request = fetch, deadline = AbortSignal.timeout(120_000), log = console.warn,
} = {}) {
  const stalled = new AbortController();
  const timer = setTimeout(() => stalled.abort(), 30_000);
  let bytes;
  try {
    bytes = await transfer(url, request, AbortSignal.any([deadline, stalled.signal]), timer);
  } catch (error) {
    if (deadline.aborted || !stalled.signal.aborted || error !== stalled.signal.reason) throw error;
    log("CUA Driver download stalled for 30 seconds. Retrying once within the original deadline.");
    bytes = await transfer(url, request, deadline);
  } finally {
    clearTimeout(timer);
  }
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== sha256) {
    throw new Error(`CUA Driver checksum mismatch: expected ${sha256}, got ${digest}`);
  }
  return bytes;
}
