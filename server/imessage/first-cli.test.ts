import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { desktopFirstMessage, firstMessage } from "./first-cli.ts";
import { firstMessageRefusal, runFirstMessageCli, runTextingCli } from "../texting-cli.ts";
import { messagingOwnerHome } from "./owner-workspace.ts";
import { firstMessageProgram, type FirstRequest } from "./first-message.ts";

const payload = { from: "+12025550100", to: "+12025550101", text: "Hello from a test" };
const folders: string[] = [];
afterEach(() => { for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "first-message-"));
  folders.push(dir);
  let account = "one";
  const transport = vi.fn(async (_input: FirstRequest) => "submitted");
  const call = async (m: FirstRequest) => m.mode === "review" ? JSON.stringify({ account }) : transport(m);
  const review = async () => (await firstMessage(["review"], payload, dir, call)).review;
  const send = (id: string, data = payload) => firstMessage(["send", "--review", id], data, dir, call);
  return { dir, review, send, transport, switchAccount() { account = "two"; } };
}
it("does not access the real account from a custom workspace or test environment", () => {
  const normal = fixture().dir, other = fixture().dir;
  const owner = () => normal;
  expect(messagingOwnerHome({ HOME: normal }, owner, owner)).toBe(realpathSync(normal));
  expect(messagingOwnerHome({ HOME: other }, owner, owner)).toBeUndefined();
  expect(messagingOwnerHome({}, () => other, owner)).toBeUndefined();
  expect(messagingOwnerHome({}, owner, () => { throw new Error("No account"); })).toBeUndefined();
  for (const env of [{ OMB_ADMIN_WORKSPACE: "demo" }, { OMB_ADMIN_URL: "" }, { OMB_ADMIN_MEMBERSHIP: "portal" }, { OMB_DATA_DIR: "/isolated" }, { NODE_ENV: "test" }, { OMB_BENCH: "1" }, { VITEST: "1" }]) {
    expect(messagingOwnerHome(env, owner, owner)).toBeUndefined();
  }
});
it("refuses CLI dispatch even with a real review ID before reading stdin", async () => {
  const f = fixture(), token = await f.review();
  const output = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await runFirstMessageCli(["send", "--review", token])).toBe(2);
    expect(output).toHaveBeenCalledWith(expect.stringContaining("cannot send"));
    expect(readdirSync(f.dir)).toEqual([token]);
  } finally { output.mockRestore(); }
});
it("requires fresh native owner approval and rechecks authorization before dispatch", async () => {
  for (const choice of ["cancel", "revoked", "confirmed"]) {
    const f = fixture();
    let allowed = true;
    const dispatch = vi.fn(async (req: FirstRequest) => {
      if (req.mode === "review") return JSON.stringify({ account: "owner" });
      if (req.mode === "confirm") {
        expect(req).toEqual({ ...payload, mode: "confirm", vi: false });
        allowed = choice !== "revoked";
        return choice === "cancel" ? "cancel" : "confirmed";
      }
      return f.transport(req);
    });
    const start = desktopFirstMessage(payload, false, new AbortController().signal, () => allowed, dispatch, f.dir);
    if (choice === "revoked") await expect(start).rejects.toThrow("permission_changed");
    else expect(await start).toBe(choice === "cancel" ? "cancelled" : "submitted");
    expect(f.transport).toHaveBeenCalledTimes(choice === "confirmed" ? 1 : 0);
  }
});
it("binds the local review to one exact route, account and body", async () => {
  const f = fixture(), id = await f.review();
  for (const change of [{ text: "Different" }, { to: "+12025550102" }, { from: "+12025550102" }, { to: payload.from }]) {
    await expect(f.send(id, { ...payload, ...change })).rejects.toThrow();
  }
  f.switchAccount();
  await expect(f.send(id)).rejects.toThrow();
  expect(f.transport).not.toHaveBeenCalled();
  const saved = readFileSync(join(f.dir, id), "utf8");
  for (const item of Object.values(payload)) expect(saved).not.toContain(item);
});
it("submits once even when two processes claim the review", async () => {
  const f = fixture(), id = await f.review();
  const outcomes = await Promise.allSettled([f.send(id), f.send(id)]);
  expect(outcomes.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(f.transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...payload, mode: "send" }));
});
it("submits at most once across independently approved first-contact reviews", async () => {
  const f = fixture(), a = await f.review(), b = await f.review();
  expect(a).not.toBe(b);
  const results = await Promise.allSettled([f.send(a), f.send(b)]);
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(f.transport).toHaveBeenCalledOnce();
});
it("a new approval cannot replay an uncertain dispatch to the same participant", async () => {
  const f = fixture(), id = await f.review();
  f.transport.mockRejectedValueOnce(new Error("response unavailable"));
  expect((await f.send(id)).state).toBe("uncertain");
  await expect(f.send(await f.review())).rejects.toThrow();
  expect(f.transport).toHaveBeenCalledOnce();
});
it("keeps the claim after a lost response and rejects expired previews", async () => {
  const f = fixture(), id = await f.review();
  f.transport.mockRejectedValueOnce(new Error("lost response"));
  expect((await f.send(id)).state).toBe("uncertain");
  await expect(f.send(id)).rejects.toThrow();
  const another = await f.review();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
  try { await expect(f.send(another)).rejects.toThrow("Expired"); } finally { now.mockRestore(); }
  expect(f.transport).toHaveBeenCalledTimes(1);
});
function native() {
  const list = (items: unknown[]) => ({ count: items.length, objectAtIndex: (i: number) => items[i] });
  const tree = (items: unknown[]) => ({ AXChildren: list(items) });
  const group = (item: unknown) => tree([tree([item])]);
  const source = { AXRole: "AXPopUpButton", AXValue: payload.from };
  const target = { AXRole: "AXPopUpButton", AXDescription: payload.to };
  const field = { AXRole: "AXTextField", AXValue: "" as string | null, AXNumberOfCharacters: 0, AXPlaceholderValue: "iMessage" };
  const prefs = { ...group(tree([...Array(8), source])), AXTitle: "iMessage" };
  const main = group(tree([{}, target, {}, tree([tree([{}, tree([{}, field])])])]));
  const root = { AXWindows: list([prefs, main]) };
  const id = "one";
  const recipient = { id: () => id + ":" + payload.to, exists: () => true, handle: () => payload.to, account: () => account };
  const account = { id: () => id, enabled: () => true, connectionStatus: () => "connected", serviceType: () => "iMessage",
    participants: { byName: () => recipient } };
  const send = vi.fn(), exists = vi.fn(() => false);
  const run = (mode = "send") => runInNewContext(firstMessageProgram + "\nrun()", {
    Ref: () => [], ObjC: { import: vi.fn(), unwrap: (v: unknown) => v, castRefToObject: (v: unknown) => v },
    Application: () => ({ accounts: () => [account], chats: { byId: () => ({ exists }) }, send }),
    $: Object.assign((key: string) => key, { NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: JSON.stringify({ ...payload, mode, account: id, expires: Date.now() + 5000 }) } },
      NSString: { alloc: { initWithDataEncoding: (s: string) => s } }, NSRunningApplication: { runningApplicationsWithBundleIdentifier: () => list([{}]) },
      AXUIElementCreateApplication: () => root, AXUIElementCopyAttributeValue: (el: Record<string, unknown>, k: string, out: unknown[]) => {
        out[0] = el[k]; return el[k] === undefined ? 1 : 0;
      } }),
  });
  return { source, target, field, send, exists, run, recipient };
}
it("refuses carrier paths, other senders, multiple recipients, drafts and existing conversations", () => {
  for (const arrange of [
    (f: ReturnType<typeof native>) => { f.source.AXValue = "+12025550102"; },
    (f: ReturnType<typeof native>) => { f.target.AXDescription += ", +12025550102"; },
    (f: ReturnType<typeof native>) => { f.field.AXValue = "Draft"; },
    (f: ReturnType<typeof native>) => { f.field.AXNumberOfCharacters = 7; f.field.AXValue = null; },
    (f: ReturnType<typeof native>) => { f.field.AXPlaceholderValue = "SMS"; },
    (f: ReturnType<typeof native>) => { f.exists.mockReturnValue(true); },
  ]) {
    const f = native(); arrange(f); expect(() => f.run()).toThrow(); expect(f.send).not.toHaveBeenCalled();
  }
});
it("checks the open composer without clicking it and submits to the pinned account participant", () => {
  const f = native();
  expect(JSON.parse(f.run("review"))).toEqual({ account: "one" });
  expect(f.send).not.toHaveBeenCalled();
  f.field.AXValue = null;
  expect(f.run()).toBe("submitted");
  expect(f.send).toHaveBeenCalledExactlyOnceWith(payload.text, { to: f.recipient });
});

it("guides existing conversations to a verified preview without creating a review or dispatching", async () => {
  const { dir } = fixture();
  const call = vi.fn(async () => { throw new Error("mac_route_existing"); });
  const message = await firstMessage(["review"], payload, dir, call).catch(firstMessageRefusal);
  expect(message).toContain("Settings → Your account → Texting");
  expect(message).toContain("Check Messages for prior delivery");
  expect(message).toContain("Verify the existing conversation and recipients");
  expect(message).not.toContain("mac_route_");
  expect(message).not.toContain(payload.to);
  expect(firstMessageRefusal(new Error(payload.text))).not.toContain(payload.text);
  expect(call).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledWith({ ...payload, mode: "review" });
  expect(readdirSync(dir)).toEqual([]);
});

it("keeps the packaged desktop and its helpers outside personal Messages automation", () => {
  const root = new URL("../../", import.meta.url);
  const { mac } = parse(readFileSync(new URL("electron-builder.yml", root), "utf8"));
  expect(mac.hardenedRuntime).toBe(true);
  expect(mac.extendInfo?.NSAppleEventsUsageDescription).toBeUndefined();
  for (const path of [mac.entitlements, mac.entitlementsInherit]) {
    expect(path).toMatch(/^build\/[\w.-]+\.plist$/);
    const profile = readFileSync(new URL(path, root), "utf8");
    expect(profile).toContain("<plist");
    expect(profile).not.toContain("com.apple.security.automation.apple-events");
  }
});

it("never requests Messages or disk access for a local review or status check", () => {
  const output = vi.spyOn(console, "error").mockImplementation(() => {});
  const status = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(runFirstMessageCli(["review"])).toBe(2);
    expect(output).toHaveBeenCalledWith(expect.stringContaining("Do not resend"));
    expect(runTextingCli(["messages-access"])).toBe(1);
    expect(JSON.parse(status.mock.calls[0]![0])).toMatchObject({ contentRead: false, access: "unavailable" });
  } finally { output.mockRestore(); status.mockRestore(); }
});
