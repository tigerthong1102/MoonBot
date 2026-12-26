import { Fault } from "./fault.mjs";

export async function readBody(req,limit=512 * 1024) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new Fault(413, "request_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export async function readObject(req,limit) {
  let body;
  try {
    body = JSON.parse(await readBody(req,limit));
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw new Fault(400, "invalid_json");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Fault(400, "invalid_json");

  return body;
}
