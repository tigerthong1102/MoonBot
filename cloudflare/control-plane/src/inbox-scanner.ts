import { Buffer } from "node:buffer";
import { HTTPError } from "./http";
import { checkAttachmentBytes } from "./inbox-safety";

export type ScanConfig = {
  INBOX_SCAN_MODE?: string;
  INBOX_SCAN_URL?: string;
  INBOX_SCAN_TOKEN?: string;
};

const unavailable = () => new HTTPError(503, "scan_unavailable");
const blocked = () => new HTTPError(415, "attachment_blocked");

function scanner(config: ScanConfig) {
  const { INBOX_SCAN_MODE: mode, INBOX_SCAN_URL: url, INBOX_SCAN_TOKEN: token } = config;
  if (mode === undefined && url === undefined && token === undefined) return null;
  const endpoint = url && URL.parse(url);
  if (mode !== "required" || !endpoint || endpoint.protocol !== "https:" || endpoint.username ||
      endpoint.password || endpoint.search || endpoint.hash || !token || !/^[!-~]{32,256}$/.test(token)) throw unavailable();
  return { url: endpoint.href, token };
}

export function requiresScan(config: ScanConfig, checked: number) {
  return scanner(config) ? checked < Date.now() - 86_400_000 : checked === 0;
}

// This is an early content policy, independent of the optional antivirus.
// Keep overlap between chunks so an object name can span two upload parts.
function policy(name: string) {
  const extension = name.normalize("NFKC").split(".").pop()?.toLowerCase();
  const requiredPart = new Map([
    ["docx", "word/document.xml"], ["pptx", "ppt/presentation.xml"], ["xlsx", "xl/workbook.xml"],
  ]).get(extension ?? "");
  let previous = Buffer.alloc(0);
  let format: "pdf" | "office" | "other" | undefined;
  let contentTypes = false, document = false;
  return {
    push(bytes: Uint8Array) {
      const part = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (!format) {
        checkAttachmentBytes(bytes);
        const zip = part.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]));
        if (zip && !requiredPart) throw blocked();
        format = zip ? "office" : extension === "pdf" || part.subarray(0, 1024).includes("%PDF-") ? "pdf" : "other";
      }
      if (format === "other") return;
      const data = previous.length ? Buffer.concat([previous, part]) : part;
      if (format === "office") {
        if (/vbaProject\.bin|\/activeX\/|\/embeddings\/oleObject/i.test(data.toString("latin1"))) throw blocked();
        contentTypes ||= data.includes("[Content_Types].xml");
        document ||= Boolean(requiredPart && data.includes(requiredPart));
      } else if (data.includes(47)) {
        const text = data.toString("latin1").replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
        if (/\/(?:JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|SubmitForm|ImportData)\b/i.test(text)) throw blocked();
      }
      previous = Buffer.from(data.subarray(-96));
    },
    finish() {
      if (format === "office" && !(contentTypes && document)) throw blocked();
    },
  };
}

export async function inspectAttachment(
  config: ScanConfig, name: string, size: number, source: AsyncIterable<Uint8Array> | Uint8Array,
) {
  const target = scanner(config);
  const check = policy(name);
  let seen = 0;
  async function* chunks() {
    const input = source instanceof Uint8Array ? [source] : source;
    for await (const part of input) {
      if (!part.length || (seen += part.length) > size) throw blocked();
      // Bound normalization memory even when a single POST contains 20 MB.
      for (let offset = 0; offset < part.length; offset += 65536) check.push(part.subarray(offset, offset + 65536));
      yield part;
    }
    if (!seen || seen !== size) throw new HTTPError(409, "upload_unavailable");
    check.finish();
  }
  if (!target) {
    for await (const _part of chunks()) { /* policy only */ }
    return -1; // Local policy only. Never valid as an antivirus receipt.
  }

  const id = crypto.randomUUID();
  const iterator = chunks();
  let complete = false;
  let failure: unknown;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const result = await iterator.next();
        if (result.done) {
          complete = true;
          controller.close();
        } else controller.enqueue(result.value);
      } catch (error) {
        failure = error;
        controller.error(error);
      }
    },
    async cancel() { await iterator.return(undefined); },
  });
  try {
    const response = await fetch(target.url, {
      method: "POST", body: stream, redirect: "manual", signal: AbortSignal.timeout(45000),
      headers: { authorization: "Bearer " + target.token, "content-type": "application/octet-stream",
        "x-scan-id": id, "x-scan-size": String(size) },
    });
    await response.body?.cancel();
    if (response.headers.get("x-scan-id") !== id) throw unavailable();
    if (response.status === 422) throw blocked();
    if (response.status !== 204 || !complete || seen !== size) throw unavailable();
    return Date.now();
  } catch (error) {
    if (failure instanceof HTTPError) throw failure;
    throw error instanceof HTTPError ? error : unavailable();
  }
}

export async function inspectSkill(config: ScanConfig, text: string) {
  const bytes = new TextEncoder().encode(text);
  await inspectAttachment(config, "SKILL.md", bytes.length, bytes);
}
