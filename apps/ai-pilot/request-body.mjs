import { Fault } from "./ledger.mjs";

export async function readBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 512 * 1024) throw new Fault(413, "request_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function readObject(req) {
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw new Fault(400, "invalid_json");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Fault(400, "invalid_json");

  return body;
}
