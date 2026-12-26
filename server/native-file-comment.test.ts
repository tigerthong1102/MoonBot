// Modified for StartupBot.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { fileCommentPairing, nativeFileCommentDigest, nativeFileCommentMatches, nativeFileCommentSnapshot, parseNativeFileComment, type NativeFileCommentRequest } from "./native-file-comment.ts";

const root = mkdtempSync(join(tmpdir(), "native-file-review-unit-"));
const workspace = join(root, "workspace");
mkdirSync(workspace);
afterAll(() => rmSync(root, { recursive: true, force: true }));
const source = "prefix\r\nTiếng Việt 🌍\r\nLast";
const quote = "Tiếng Việt 🌍";
const create = (path = "article.md", src = source): NativeFileCommentRequest => {
  const start = src.indexOf(quote), end = start + quote.length;
  const request = {
    text: "" as const, threadId: "thread-a", pointed: [{ kind: "file" as const, threadId: "thread-a", path,
      quote, before: src.slice(0, start), after: src.slice(end),
      anchor: { kind: "lines" as const, startLine: 2, endLine: 2, start, end }, note: "Sửa lại ✓" }] as NativeFileCommentRequest["pointed"],
    nativeFileComment: { sourceMessageId: "source-a", sha256: createHash("sha256").update(src).digest("hex") },
  };
  return { ...request, sendId: "nfc1_0123456789abcdef_" + nativeFileCommentDigest("bot-a", request) };
};

// Pause at the actual decode, after the complete byte stream matched the digest.
// Make the change synchronously so the race never depends on timers or file size.
async function changeAfterRead(name: string, roots: string[], change: () => void) {
  let changed = false;
  const decode = TextDecoder.prototype.decode;
  const spy = vi.spyOn(TextDecoder.prototype, "decode").mockImplementation(function (this: InstanceType<typeof TextDecoder>, ...args) {
    const text = decode.apply(this, args);
    if (!changed && text === source) {
      change();
      changed = true;
    }
    return text;
  });
  try {
    const accepted = await nativeFileCommentSnapshot(create(name), roots);
    expect(changed).toBe(true);
    expect(accepted).toBe(false);
  } finally {
    spy.mockRestore();
  }
}

it("pins the paired device across asynchronous file checks and send admission", async () => {
  const dir = join(root, "isolated-pairing");
  mkdirSync(dir);
  vi.stubEnv("OMB_COMPANION_DIR", dir);
  try {
    const pair = (digest: string) => writeFileSync(join(dir, "devices.json"), JSON.stringify({
      devices: [{ id: "phone", tokenHash: digest.repeat(64) }],
    }));
    let closed = false;
    const missing = fileCommentPairing("phone", () => closed);
    pair("a");
    expect(missing()).toBe(false);
    const current = fileCommentPairing("phone", () => closed);
    expect(current()).toBe(true);
    let finishSnapshot!: () => void;
    const snapshot = new Promise<void>(resolve => { finishSnapshot = resolve; });
    const allowed = snapshot.then(current);
    pair("b");
    finishSnapshot();
    expect(await allowed).toBe(false);
    const replacement = fileCommentPairing("phone", () => closed);
    expect(replacement()).toBe(true);
    closed = true;
    expect(replacement()).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});

describe("native review UTF-16 snapshot contract", () => {
  it("permits whitespace but rejects embedded controls and byte order marks in a signed note", () => {
    for (const code of [0, 8, 9, 10, 11, 12, 13, 14, 31, 32, 126, 127, 128, 159, 160, 0xfeff]) {
      const request = create();
      request.pointed[0].note = "First" + String.fromCharCode(code) + "second";
      request.sendId = "nfc1_0123456789abcdef_" + nativeFileCommentDigest("bot-a", request);
      expect(parseNativeFileComment("bot-a", request) !== null).toBe([9, 10, 13, 32, 126, 160].includes(code));
    }
  });
  it("binds multilingual exact content and context (including CRLF) to the send ID", () => {
    const request = create();
    expect(parseNativeFileComment("bot-a", request)).toEqual(request);
    expect(create("/workspace/article.md").sendId).toBe("nfc1_0123456789abcdef_CvD6FWnKw-XilQV3Xbg7U9fB_q4a-O2g3-F1X9mManI");
    expect(nativeFileCommentMatches(source, request.pointed[0])).toBe(true);
    expect(parseNativeFileComment("bot-b", request)).toBeNull();
    const change = structuredClone(request);
    change.pointed[0].note += " khác";
    expect(parseNativeFileComment("bot-a", change)).toBeNull();
    expect(parseNativeFileComment("bot-a", { ...request, replyToId: "other" })).toBeNull();
    expect(parseNativeFileComment("bot-a", { ...request, text: "not empty" })).toBeNull();
    expect(parseNativeFileComment("bot-a", { ...request, pointed: [request.pointed[0], request.pointed[0]] })).toBeNull();
    expect(parseNativeFileComment("bot-a", { ...request, nativeFileComment: { ...request.nativeFileComment, sourceMessageId: "other" } })).toBeNull();
  });
  it("rejects wrong anchor, split surrogate and forged preceding context", () => {
    const c = create().pointed[0];
    expect(nativeFileCommentMatches(source, { ...c, quote: "forged" })).toBe(false);
    expect(nativeFileCommentMatches(source, { ...c, before: "forged" })).toBe(false);
    expect(nativeFileCommentMatches(source, { ...c, anchor: { ...c.anchor, startLine: 1 } })).toBe(false);
    expect(nativeFileCommentMatches(source, { ...c, anchor: { ...c.anchor, end: c.anchor.end - 1 } })).toBe(false);
    const surrounded = "🌍" + "x".repeat(31) + "Q" + "x".repeat(31) + "🌍";
    const start = 33, end = 34;
    const exact = { ...c, quote: "Q", before: "x".repeat(31), after: "x".repeat(31), anchor: { kind: "lines" as const, startLine: 1, endLine: 1, start, end } };
    expect(nativeFileCommentMatches(surrounded, exact)).toBe(true);
  });
  it("rejects an editor replacing the opened file with a same-size file", async () => {
    const path = join(workspace, "replace.md"), next = join(workspace, "pending.md");
    writeFileSync(path, source);
    writeFileSync(next, source.replace("Last", "Next"));
    await changeAfterRead("replace.md", [workspace], () => {
      // Windows cannot rename over an open destination. Move it aside first.
      if (process.platform === "win32") renameSync(path, join(workspace, "previous.md"));
      renameSync(next, path);
    });
  });
  it("rejects a same-size in-place edit after reading the signed bytes", async () => {
    const path = join(workspace, "edited.md");
    writeFileSync(path, source);
    await changeAfterRead("edited.md", [workspace], () => {
      writeFileSync(path, source.replace("Last", "Next"));
      utimesSync(path, 1_700_000_000, 1_700_000_000);
    });
  });
  it("resolves the original link again if an earlier root now shadows the opened file", async () => {
    const earlier = join(root, "earlier");
    mkdirSync(earlier);
    writeFileSync(join(workspace, "shadow.md"), source);
    await changeAfterRead("shadow.md", [earlier, workspace], () => writeFileSync(join(earlier, "shadow.md"), source));
  });
  it("opens only bounded regular workspace Markdown/plaintext with an unchanged exact digest", async () => {
    writeFileSync(join(workspace, "article.md"), source);
    expect(await nativeFileCommentSnapshot(create(), [workspace])).toBe(true);
    writeFileSync(join(workspace, "article.md"), source + " changed");
    expect(await nativeFileCommentSnapshot(create(), [workspace])).toBe(false);
    writeFileSync(join(workspace, "article.md"), Buffer.from([0xff, 0xfe, 0]));
    expect(await nativeFileCommentSnapshot(create(), [workspace])).toBe(false);
    writeFileSync(join(workspace, "article.md"), Buffer.alloc(512 * 1024 + 1, 65));
    expect(await nativeFileCommentSnapshot(create(), [workspace])).toBe(false);
    writeFileSync(join(root, "outside.md"), source);
    if (process.platform !== "win32") {
      symlinkSync(join(root, "outside.md"), join(workspace, "link.md"));
      expect(await nativeFileCommentSnapshot(create("link.md"), [workspace])).toBe(false);
    }
    expect(await nativeFileCommentSnapshot(create(join(root, "outside.md")), [workspace])).toBe(false);
    const excluded = join(workspace, "attachments");
    mkdirSync(excluded);
    writeFileSync(join(excluded, "attached.md"), source);
    expect(await nativeFileCommentSnapshot(create(join(excluded, "attached.md")), [workspace], [excluded])).toBe(false);
    if (process.platform !== "win32") {
      symlinkSync(join(excluded, "attached.md"), join(workspace, "attachment-alias.md"));
      expect(await nativeFileCommentSnapshot(create("attachment-alias.md"), [workspace], [excluded])).toBe(false);
    }
    writeFileSync(join(workspace, "article.pdf"), source);
    expect(await nativeFileCommentSnapshot(create("article.pdf"), [workspace])).toBe(false);
  });
});
