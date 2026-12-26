// Modified for StartupBot.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createProxyHandler } from "../companion/src/proxy.ts";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { nativeFileCommentDigest, type NativeFileCommentRequest } from "./native-file-comment.ts";

it("accepts a verified paired exact review once, rejects altered IDs and unrelated/changed files", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "native-file-review-http-"));
  const replyFile = join(scratch, "reply.md");
  writeFileSync(replyFile, "Fixture ready");
  const ownerToken = randomBytes(32).toString("base64url"), companionToken = randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({ OMB_TEST_DESKTOP_OWNER_TOKEN: ownerToken, OMB_TEST_COMPANION_OWNER_TOKEN: companionToken,
    OMB_DEV_TRUST_LOCAL_BROWSER: "0", FAKE_CLAUDE_REPLY_FILE: replyFile, FAKE_CLAUDE_TOOL_CALLS: "[]" });
  const deviceToken = randomBytes(32).toString("base64url");
  const sidecar = createServer(createProxyHandler({
    harnessPort: Number(new URL(fixture.info.url).port), mutationToken: () => companionToken,
    authenticate: token => token === deviceToken ? { id: "fixture-phone", cloudDesktopAccess: false, browserControlAccess: false } : null,
    redeem: () => ({ error: "fixture only", code: "pairing_code_wrong" }), serverName: () => "Review fixture",
  }));
  try {
    await new Promise<void>((done, fail) => { sidecar.once("error", fail); sidecar.listen(0, "127.0.0.1", done); });
    const address = sidecar.address();
    if (!address || typeof address === "string") throw new Error("fixture sidecar did not bind");
    const proxyUrl = "http://127.0.0.1:" + address.port;
    const registry = join(fixture.info.dataDir, ".startupbot-companion");
    mkdirSync(registry, { recursive: true });
    const pair = (active: boolean) => writeFileSync(join(registry, "devices.json"), JSON.stringify({
      devices: active ? [{ id: "fixture-phone", tokenHash: createHash("sha256").update(deviceToken).digest("hex") }] : [],
    }));
    pair(true);
    const owner = { "x-openmausbot-desktop-owner": ownerToken };
    const phone = { authorization: "Bearer " + deviceToken };
    const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = owner) => {
      const response = await fetch((headers.authorization ? proxyUrl : fixture.info.url) + path, { method, headers: { ...headers, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, body: await response.json() as any };
    };
    const created = await api("POST", "/api/bots", { name: "Review fixture" });
    expect(created.status).toBe(201);
    const bot = created.body.bot, thread = bot.threadId;
    const other = (await api("POST", "/api/bots", { name: "Other fixture" })).body.bot;
    const dir = join(fixture.info.dataDir, "workspaces", bot.id);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, "article.md"), unlinked = join(dir, "unlinked.md");
    const source = "Bài báo\r\nTiếng Việt 🌍\r\nEnd", quote = "Tiếng Việt 🌍";
    writeFileSync(path, source); writeFileSync(unlinked, source);
    writeFileSync(replyFile, `[Review article](${path})`);
    const send = await api("POST", `/api/bots/${bot.id}/messages`, { text: "Show article", threadId: thread });
    expect(send.status).toBe(202);
    const messages = async () => (await api("GET", `/api/threads/${thread}/messages?limit=100`)).body.messages as any[];
    await expect.poll(async () => (await messages()).find(m => m.role === "bot" && m.text?.includes(path))?.id, { timeout: 20_000 }).toBeTruthy();
    const linked = (await messages()).find(m => m.role === "bot" && m.text?.includes(path));
    const download = await fetch(proxyUrl + `/api/threads/${thread}/messages/${linked.id}/file`, {
      method: "POST", headers: { ...phone, "content-type": "application/json" }, body: JSON.stringify({ path }),
    });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe(source);
    const start = source.indexOf(quote), end = start + quote.length;
    const data = {
      text: "" as const, threadId: thread, pointed: [{ kind: "file" as const, threadId: thread, path, quote,
        before: source.slice(0, start), after: source.slice(end), anchor: { kind: "lines" as const, start, end, startLine: 2, endLine: 2 },
        note: "Vui lòng rút gọn." }] as NativeFileCommentRequest["pointed"],
      nativeFileComment: { sourceMessageId: linked.id, sha256: createHash("sha256").update(source).digest("hex") },
    };
    const withId = (payload: typeof data, botId = bot.id): NativeFileCommentRequest => ({
      ...payload, sendId: "nfc1_" + randomBytes(8).toString("hex") + "_" + nativeFileCommentDigest(botId, payload),
    });
    const valid = withId(data), route = `/api/bots/${bot.id}/messages/file-comment`;
    expect((await api("POST", route, valid, owner)).status).toBe(403);
    expect((await api("POST", route, valid, { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await api("POST", route, valid, { "x-openmausbot-companion": "1", "x-openmausbot-companion-auth": "wrong", "x-openmausbot-companion-device": "fixture-phone" })).status).toBe(403);
    expect((await api("POST", `/api/bots/${bot.id}/messages`, valid, phone)).status).toBe(400);
    const { nativeFileComment: _snapshot, ...noEnvelope } = valid;
    expect((await api("POST", route, noEnvelope, phone)).status).toBe(400);
    expect((await api("POST", `/api/bots/${bot.id}/messages`, noEnvelope, phone)).status).toBe(400);
    const wrong = structuredClone(data); wrong.pointed[0].path = unlinked;
    expect((await api("POST", route, withId(wrong), phone)).status).toBe(409);
    const cross = structuredClone(data); cross.threadId = other.threadId; cross.pointed[0].threadId = other.threadId;
    expect((await api("POST", `/api/bots/${other.id}/messages/file-comment`, withId(cross, other.id), phone)).status).toBe(409);
    const forged = structuredClone(data); forged.pointed[0].quote = "not the selected text";
    expect((await api("POST", route, withId(forged), phone)).status).toBe(409);
    // The proxy fixture still recognizes the bearer after the host withdraws the pairing.
    pair(false);
    const withdrawn = withId(data);
    expect((await api("POST", route, withdrawn, phone)).status).toBe(403);
    expect((await messages()).some(message => message.sendId === withdrawn.sendId)).toBe(false);
    pair(true);
    const accepted = await api("POST", route, valid, phone);
    expect(accepted.status).toBe(202);
    expect(accepted.body).toMatchObject({ ok: true, threadId: thread });
    const again = await api("POST", route, valid, phone);
    expect(again.status).toBe(202);
    if (accepted.body.queued === true) {
      expect(accepted.body.queueId).toMatch(/^[A-Za-z0-9_-]+$/);
      if (again.body.queued === true) expect(again.body.queueId).toBe(accepted.body.queueId);
    } else {
      expect(accepted.body.message).toMatchObject({ role: "user", kind: "text", text: "", sendId: valid.sendId,
        pointed: [{ appId: "", label: expect.stringContaining("Vui lòng rút gọn.") }] });
      expect(again.body.message.id).toBe(accepted.body.message.id);
    }
    const altered = structuredClone(valid); altered.pointed[0].note = "Different note";
    expect((await api("POST", route, altered, phone)).status).toBe(400);
    await expect.poll(async () => (await messages()).filter(m => m.sendId === valid.sendId).length, { timeout: 20_000 }).toBe(1);
    expect((await messages()).find(m => m.sendId === valid.sendId)).toMatchObject({
      role: "user", text: "", pointed: [{ appId: "", label: expect.stringContaining("Vui lòng rút gọn.") }],
    });
    const sentRow = (await messages()).find(m => m.sendId === valid.sendId);
    expect((await api("POST", `/api/bots/${bot.id}/messages/${sentRow.id}/edit`, { threadId: thread, text: "drop the anchor" }, phone)).status).toBe(409);
    writeFileSync(path, source + " changed");
    expect((await api("POST", route, withId(data), phone)).status).toBe(409);
    expect((await api("POST", route, valid, phone)).status).toBe(409);
    expect((await messages()).filter(m => m.sendId === valid.sendId)).toHaveLength(1);
  } finally {
    sidecar.closeAllConnections();
    await new Promise<void>(done => sidecar.close(() => done()));
    await fixture.close(); rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);
