// Modified for StartupBot.
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { pairedTwinIdentities } from "./phone-twin-grants.ts";
import { FILE_COMMENT_LIMITS, lineAt } from "../shared/file-comment.ts";
import { messageReferencesFile, openMessageFile } from "./message-file.ts";
import type { Message } from "./store.ts";

export const NATIVE_FILE_COMMENT_MAX_BYTES = 512 * 1024;
export const NATIVE_FILE_COMMENT_PREFIX = "nfc1_";
const id = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const offset = z.number().int().min(0).max(NATIVE_FILE_COMMENT_MAX_BYTES);
const anchor = z.object({ kind: z.literal("lines"), startLine: offset.min(1), endLine: offset.min(1), start: offset, end: offset }).strict();
const fileComment = z.object({
  kind: z.literal("file"), threadId: id, path: z.string().min(1).max(FILE_COMMENT_LIMITS.path),
  quote: z.string().min(1).max(FILE_COMMENT_LIMITS.quote),
  before: z.string().max(FILE_COMMENT_LIMITS.context), after: z.string().max(FILE_COMMENT_LIMITS.context),
  anchor, note: z.string().min(1).max(FILE_COMMENT_LIMITS.note),
}).strict();
const request = z.object({
  text: z.literal(""), threadId: id, sendId: z.string().regex(/^nfc1_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/),
  pointed: z.tuple([fileComment]), nativeFileComment: z.object({ sourceMessageId: id, sha256: hash }).strict(),
}).strict();
export type NativeFileCommentRequest = z.infer<typeof request>;

// Pin the pairing before reading the request. The same device ID can be paired again
// while we wait for the file snapshot or for the send sequencer.
export function fileCommentPairing(device: string, closed: () => boolean): () => boolean {
  const identity = pairedTwinIdentities().get(device);
  return () => !!identity && !closed() && pairedTwinIdentities().get(device) === identity;
}

function utf16Boundary(source: string, position: number): boolean {
  return !(position > 0 && position < source.length &&
    source.charCodeAt(position - 1) >= 0xd800 && source.charCodeAt(position - 1) <= 0xdbff &&
    source.charCodeAt(position) >= 0xdc00 && source.charCodeAt(position) <= 0xdfff);
}
function wellFormed(value: string): boolean {
  return Buffer.from(value, "utf8").toString("utf8") === value;
}
function plainText(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13) continue;
    if (code < 32 || (code >= 127 && code <= 159) || code === 0xfeff) return false;
  }
  return true;
}

/** Length-prefixed UTF-8 fields avoid JSON escaping/canonicalization differences between server and native clients. */
export function nativeFileCommentDigest(botId: string, body: Omit<NativeFileCommentRequest, "sendId">): string {
  const c = body.pointed[0], a = c.anchor, source = body.nativeFileComment;
  const fields = [botId, body.threadId, source.sourceMessageId, source.sha256, c.path, c.quote, c.before, c.after,
    String(a.startLine), String(a.endLine), String(a.start), String(a.end), c.note];
  const framed = createHash("sha256");
  for (const field of fields) {
    const bytes = Buffer.from(field, "utf8");
    framed.update(String(bytes.length) + ":").update(bytes);
  }
  return framed.digest("base64url");
}

export function parseNativeFileComment(botId: string, value: unknown): NativeFileCommentRequest | null {
  const parsed = request.safeParse(value);
  if (!parsed.success) return null;
  const body = parsed.data, c = body.pointed[0];
  if (c.threadId !== body.threadId || c.anchor.end <= c.anchor.start || c.anchor.endLine < c.anchor.startLine ||
    !c.quote.trim() || !c.note.trim() ||
    ![c.path, c.quote, c.before, c.after, c.note].every(value => wellFormed(value) && plainText(value)) ||
    !body.sendId.endsWith("_" + nativeFileCommentDigest(botId, body))) return null;
  return body;
}

export function nativeFileCommentMatches(source: string, c: NativeFileCommentRequest["pointed"][0]): boolean {
  const { start, end, startLine, endLine } = c.anchor;
  if (!source || !plainText(source) || start < 0 || end > source.length || start >= end ||
    !utf16Boundary(source, start) || !utf16Boundary(source, end)) return false;
  let beforeStart = Math.max(0, start - FILE_COMMENT_LIMITS.context);
  let afterEnd = Math.min(source.length, end + FILE_COMMENT_LIMITS.context);
  if (!utf16Boundary(source, beforeStart)) beforeStart++;
  if (!utf16Boundary(source, afterEnd)) afterEnd--;
  return c.quote === source.slice(start, end) && c.before === source.slice(beforeStart, start) &&
    c.after === source.slice(end, afterEnd) && startLine === lineAt(source, start) && endLine === lineAt(source, end - 1);
}

/** Only the exact direct bot-authored workspace link. No delivered-copy, attachment, run or outside-file fallback. */
export function nativeFileCommentLinked(message: Message | undefined, path: string): boolean {
  return Boolean(message && message.kind === "text" && message.role === "bot" && !message.automation &&
    !message.attachments?.some(a => a.path === path) && message.text && messageReferencesFile(message.text, path));
}

export async function nativeFileCommentSnapshot(body: NativeFileCommentRequest, roots: readonly string[], excluded: readonly string[] = []): Promise<boolean> {
  const canonical = async (paths: readonly string[]) => Promise.all(paths.map(path => realpath(path).catch(() => null)));
  const inside = (root: string, candidate: string) => {
    const path = relative(root, candidate);
    return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep));
  };
  const beforeRoots = await canonical(roots);
  const beforeExcluded = await canonical(excluded);
  const blocked = (candidate: string, resolved: Array<string | null>) =>
    [...excluded.map(path => resolve(path)), ...resolved.filter((path): path is string => path !== null)].some(root => inside(root, candidate));
  const c = body.pointed[0];
  let file: Awaited<ReturnType<typeof openMessageFile>> | undefined;
  try {
    file = await openMessageFile(c.path, roots, NATIVE_FILE_COMMENT_MAX_BYTES);
    if (!beforeRoots.some(root => root !== null && inside(root, file!.path)) ||
      blocked(file.path, beforeExcluded) || ![".md", ".txt"].includes(extname(file.path).toLowerCase())) return false;
    const before = await file.handle.stat({ bigint: true });
    if (before.size !== BigInt(file.bytes)) return false;
    const bytes = Buffer.alloc(NATIVE_FILE_COMMENT_MAX_BYTES + 1);
    let used = 0;
    while (used < bytes.length) {
      const result = await file.handle.read(bytes, used, bytes.length - used, used);
      if (!result.bytesRead) break;
      used += result.bytesRead;
    }
    if (used === 0 || used !== file.bytes || used > NATIVE_FILE_COMMENT_MAX_BYTES) return false;
    const snapshot = bytes.subarray(0, used);
    if (createHash("sha256").update(snapshot).digest("hex") !== body.nativeFileComment.sha256) return false;
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(snapshot);
    if (!nativeFileCommentMatches(source, c)) return false;
    const afterRoots = await canonical(roots), afterExcluded = await canonical(excluded);
    if (JSON.stringify(beforeRoots) !== JSON.stringify(afterRoots) ||
      JSON.stringify(beforeExcluded) !== JSON.stringify(afterExcluded) ||
      !afterRoots.some(root => root !== null && inside(root, file!.path)) || blocked(file.path, afterExcluded)) return false;
    // An editor can replace the file while the old handle still yields the exact
    // signed bytes. Resolve the original link again, including relative-root order.
    const current = await openMessageFile(c.path, roots, NATIVE_FILE_COMMENT_MAX_BYTES);
    try {
      if (current.path !== file.path) return false;
      const after = await current.handle.stat({ bigint: true });
      return before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
        before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
    } finally {
      await current.handle.close();
    }
  } catch {
    return false;
  } finally {
    await file?.handle.close().catch(() => undefined);
  }
}
