import { createPublicKey, verify } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { safeStorage } from "electron";

const fixture = vi.hoisted(() => ({ home: "", menu: null, destroyed: null, response: 0 }));
vi.mock("electron", () => ({
  app: { getPath: () => fixture.home },
  dialog: { showMessageBox: async () => ({ response: fixture.response }) },
  Menu: { buildFromTemplate: menu => { fixture.menu = menu; return { popup: () => {} }; } },
  safeStorage: { isAsyncEncryptionAvailable: async () => true, encryptStringAsync: async text => Buffer.from(`fixture:${text}`), decryptStringAsync: async bytes => bytes.toString().slice(8), getSelectedStorageBackend: () => "keychain" },
}));
import { personalInboxBots } from "./personal-inbox-bots.mjs";

afterEach(() => { fixture.destroyed?.(); fixture.response = 0; vi.restoreAllMocks(); vi.useRealTimers(); if (fixture.home) rmSync(fixture.home, { recursive: true, force: true }); });

it("shows a disabled choice when the operating system key store does not answer", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-key-store-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  vi.useFakeTimers();
  const probe = vi.spyOn(safeStorage, "isAsyncEncryptionAvailable").mockImplementation(() => new Promise(() => {}));
  const workspaceId = "33333333-3333-4333-8333-333333333333";
  const localFetch = async endpoint => ({ ok: true, json: async () => endpoint.endsWith("bot-identity") ? { workspaceId } : { bots: [{ id: "fixture-bot", name: "Fixture" }] } });
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async () => ({ ok: true, json: async () => ({ id: "owner-fixture" }) }) }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch);
  instance.invite("11111111-1111-4111-8111-111111111111");
  await vi.advanceTimersByTimeAsync(4_000);
  expect(fixture.menu).toHaveLength(1);
  expect(fixture.menu[0].enabled).toBe(false);
  expect(probe).toHaveBeenCalledTimes(1);
});

it.each([["rejected", "short"], ["response lost", "short"], ["response lost", "vietnamese"], ["challenge failed", "short"], ["rejected", "long"]])('keeps the original account binding after %s with %s scope', async (failure, size) => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-account-retry-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = size === "long" ? "w".repeat(512) : "33333333-3333-4333-8333-333333333333", origin = size === "long" ? `https://${Array(4).fill("a".repeat(50)).join(".")}.test` : "https://fixture.invalid", room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  const file = join(fixture.home, ".startupbot", "personal-inbox-bots.json");
  let owner = "account-a", anchored, rejected = 0, accepted = 0, firstUsername;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    const body = JSON.parse(init.body);
    if (body.action === "challenge") return owner === "account-a" && failure === "challenge failed" ? { ok: false, status: 503 } : { ok: true, json: async () => ({ nonce }) };
    if (owner === "account-a") { rejected++; firstUsername = body.username; if (failure === "response lost") throw Error("fixture response lost"); return { ok: false, status: 403 }; }
    accepted++; return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, origin, localFetch, size === "vietnamese" ? "vi" : "en");
  instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(rejected).toBe(failure === "challenge failed" ? 0 : 1); expect(fixture.menu[0].enabled).toBe(false);
  const before = JSON.parse(readFileSync(file, "utf8"));
  owner = "account-b"; fixture.menu = null; instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  const after = JSON.parse(readFileSync(file, "utf8"));
  if (failure === "response lost") {
    expect(fixture.menu[0].enabled).toBe(false);
    expect(fixture.menu[0].label).toContain(size === "vietnamese" ? "Chưa rõ kết quả trước; đăng nhập lại tài khoản và dịch vụ gốc" : "Previous result is unknown; sign in to the original account and service");
    expect(accepted).toBe(0); expect(anchored).toBeUndefined(); expect(after).toEqual(before);
    return;
  }
  expect(fixture.menu[0].enabled).toBe(true);
  expect(accepted).toBe(1); expect(anchored.username).toMatch(/^bot_k[a-f0-9]{64}$/); expect(anchored.username).not.toBe(firstUsername);
  expect(after[JSON.stringify([workspaceId, "fixture-bot"])]).toEqual(before[JSON.stringify([workspaceId, "fixture-bot"])]);
  const alternate = after[JSON.stringify([workspaceId, "fixture-bot", origin, "account-b"])];
  expect(alternate.owner).toBe("account-b"); expect(alternate.id).not.toBe(before[JSON.stringify([workspaceId, "fixture-bot"])].id);
});

it("does not switch an unconfirmed identity when two windows overlap accounts", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-account-race-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = "33333333-3333-4333-8333-333333333333", room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  let owner = "account-a", release, firstSent = false, requestsB = 0, anchored = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored++; return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture" }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const callbacks = [];
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    const body = JSON.parse(init.body);
    if (owner === "account-b") requestsB++;
    if (body.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    firstSent = true; await gate; return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => callbacks.push(cb) };
  fixture.destroyed = () => callbacks.forEach(callback => callback());
  const first = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch);
  const second = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch);
  first.invite(room);
  await vi.waitFor(() => expect(firstSent).toBe(true));
  owner = "account-b"; second.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1), { timeout: 4_000 });
  expect(fixture.menu[0].enabled).toBe(false); expect(requestsB).toBe(0); expect(anchored).toBe(0);
  release();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(anchored).toBe(0); expect(requestsB).toBe(0);
});

it("blocks a third account while an alternate registration has an ambiguous result", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-alternate-account-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = "33333333-3333-4333-8333-333333333333", room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  let owner = "account-a", lost = true, requestsC = 0, anchored, firstB;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    const body = JSON.parse(init.body);
    if (owner === "account-c") requestsC++;
    if (body.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    if (owner === "account-a") return { ok: false, status: 403 };
    if (owner === "account-b" && lost) { firstB = body.username; throw Error("fixture response lost"); }
    expect(body.username).toBe(firstB);
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch);
  const open = async () => { fixture.menu = null; instance.invite(room); await vi.waitFor(() => expect(fixture.menu).toHaveLength(1)); };
  await open(); expect(fixture.menu[0].enabled).toBe(false);
  owner = "account-b"; await open(); expect(fixture.menu[0].enabled).toBe(false); expect(firstB).toMatch(/^bot_k[a-f0-9]{64}$/);
  owner = "account-c"; await open(); expect(fixture.menu[0].enabled).toBe(false); expect(requestsC).toBe(0); expect(anchored).toBeUndefined();
  owner = "account-b"; lost = false; await open(); expect(fixture.menu[0].enabled).toBe(true); expect(anchored.username).toBe(firstB);
});

it("allows an explicit signed invitation when the preparation quota is full", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-identity-capacity-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = "33333333-3333-4333-8333-333333333333", room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  let anchored, invited = 0;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: "owner-fixture" }) };
    const body = JSON.parse(init.body);
    if (body.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    if (url.endsWith("/bot-identities")) return { ok: false, status: 409, json: async () => ({ error: "identity_capacity" }) };
    expect(body.username).toMatch(/^bot_k[a-f0-9]{64}$/); expect(body.proof.signature).toMatch(/^[a-f0-9]{128}$/); invited++;
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch);
  instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(fixture.menu[0].label).toBe("Fixture (ID: fixture-bot)"); expect(fixture.menu[0].enabled).toBe(true); expect(invited).toBe(0);
  fixture.menu[0].click();
  await vi.waitFor(() => expect(invited).toBe(1));
  await vi.waitFor(() => expect(anchored?.username).toMatch(/^bot_k[a-f0-9]{64}$/));
});

it.each(["response lost", "rejected", "superseded rejection"])('handles a signed fallback invitation when its response is %s', async failure => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-fallback-claim-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = "33333333-3333-4333-8333-333333333333", room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  let owner = "account-a", fallback = false, signedInvites = 0, requestsB = 0, anchored;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    const body = JSON.parse(init.body);
    if (owner === "account-b") requestsB++;
    if (url.endsWith("/bot-identities") && fallback) return { ok: false, status: 404 };
    if (body.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    if (url.endsWith("/bot-identities")) return owner === "account-a" ? { ok: false, status: 403 } : { ok: true, json: async () => ({ ok: true }) };
    expect(body.proof.signature).toMatch(/^[a-f0-9]{128}$/); signedInvites++;
    if (failure === "response lost") throw Error("fixture response lost");
    if (failure === "superseded rejection") {
      const file = join(fixture.home, ".startupbot", "personal-inbox-bots.json"), rows = JSON.parse(readFileSync(file, "utf8")), key = JSON.stringify([workspaceId, "fixture-bot"]);
      rows[key].pendingClaim = "newer-fixture-claim"; writeFileSync(file, JSON.stringify(rows));
    }
    return { ok: false, status: 403 };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch);
  const open = async () => { fixture.menu = null; instance.invite(room); await vi.waitFor(() => expect(fixture.menu).toHaveLength(1)); };
  await open(); expect(fixture.menu[0].enabled).toBe(false);
  fallback = true; await open(); expect(fixture.menu[0].enabled).toBe(true); fixture.menu[0].click();
  await vi.waitFor(() => expect(signedInvites).toBe(1));
  const records = JSON.parse(readFileSync(join(fixture.home, ".startupbot", "personal-inbox-bots.json"), "utf8"));
  expect(records[JSON.stringify([workspaceId, "fixture-bot"])].registrationState).toBe(failure === "rejected" ? "rejected" : "pending");
  expect(records[JSON.stringify([workspaceId, "fixture-bot"])].definitiveRejected).toBe(failure === "rejected");
  owner = "account-b"; fallback = false; await open();
  expect(fixture.menu[0].enabled).toBe(failure === "rejected");
  if (failure !== "rejected") { expect(requestsB).toBe(0); expect(anchored).toBeUndefined(); }
  else { expect(requestsB).toBeGreaterThan(0); expect(anchored?.username).toMatch(/^bot_k[a-f0-9]{64}$/); }
});

it("rechecks competing account bindings immediately before a signed invitation", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-claim-race-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = "33333333-3333-4333-8333-333333333333", room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  let owner = "account-a", fallback = false, roomChallenge = false, release, anchored, signedInvites = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    const body = JSON.parse(init.body);
    if (url.endsWith("/bot-identities") && fallback && owner === "account-a") return { ok: false, status: 404 };
    if (body.action === "challenge") {
      if (!url.endsWith("/bot-identities")) { roomChallenge = true; await gate; }
      return { ok: true, json: async () => ({ nonce }) };
    }
    if (url.endsWith("/bot-identities")) return owner === "account-a" ? { ok: false, status: 403 } : { ok: true, json: async () => ({ ok: true }) };
    signedInvites++; return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch);
  const open = async () => { fixture.menu = null; instance.invite(room); await vi.waitFor(() => expect(fixture.menu).toHaveLength(1)); };
  await open(); fallback = true; await open(); fixture.menu[0].click();
  await vi.waitFor(() => expect(roomChallenge).toBe(true));
  owner = "account-b"; await open(); expect(fixture.menu[0].enabled).toBe(true); expect(anchored).toBeDefined();
  owner = "account-a"; release();
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(signedInvites).toBe(0);
});

it("registers same-name bots before selection without joining a room", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-pick-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot"));
  const room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222", workspaceId = "33333333-3333-4333-8333-333333333333";
  const origin = "https://fixture.invalid", owner = "owner-fixture";
  const anchored = new Map(); let registered = 0, sent = 0;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { const value = JSON.parse(init.body); anchored.set(value.id, value); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: ["fixture-bot", "fixture-bot-two"].map(id => ({ id, name: "Fixture", ...(anchored.has(id) ? { username: anchored.get(id).username } : {}) })) }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const cloudFetch = async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    const body = JSON.parse(init.body);
    if (body.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    expect(["register", "invite"]).toContain(body.action);
    if (body.action === "register") expect(body.name).toBe("Bot");
    else expect(body.name).toBe("Fixture");
    const key = createPublicKey({ key: Buffer.from(`302a300506032b6570032100${body.proof.publicKey}`, "hex"), format: "der", type: "spki" });
    const scope = body.action === "register" ? "00000000-0000-4000-8000-000000000000" : room;
    const payload = Buffer.from(JSON.stringify(["startupbot-inbox-bot-claim-v1", origin, owner, body.bot, scope, nonce]));
    expect(verify(null, payload, key, Buffer.from(body.proof.signature, "hex"))).toBe(true);
    if (body.action === "register") registered++; else sent++;
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const page = { isDestroyed: () => false, session: { fetch: cloudFetch }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, origin, (endpoint, init) => localFetch(endpoint, init));
  instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(2));
  expect(registered).toBe(2);
  expect(sent).toBe(0);
  expect(fixture.menu[0].label).toMatch(/^Fixture \(@bot_k[a-f0-9]{64}\)$/);
  expect(fixture.menu[1].label).toMatch(/^Fixture \(@bot_k[a-f0-9]{64}\)$/);
  expect(fixture.menu[0].label).not.toBe(fixture.menu[1].label);
  fixture.menu[0].click();
  await vi.waitFor(() => expect(sent).toBe(1));
  expect(anchored.get("fixture-bot").workspaceId).toBe(workspaceId);
});

it("explains an anchored identity belongs to another account or cannot be verified", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-anchored-owner-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = "33333333-3333-4333-8333-333333333333", room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  let owner = "account-a", anchored, invites = 0;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    const body = JSON.parse(init.body);
    if (body.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    if (body.action === "invite") invites++;
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", localFetch, "vi");
  const open = async () => { fixture.menu = null; instance.invite(room); await vi.waitFor(() => expect(fixture.menu).toHaveLength(1)); };
  await open(); expect(fixture.menu[0].enabled).toBe(true); expect(fixture.menu[0].label).toContain(anchored.username);
  const unavailable = vi.spyOn(safeStorage, "isAsyncEncryptionAvailable").mockResolvedValue(false);
  await open(); expect(fixture.menu[0].enabled).toBe(false); expect(fixture.menu[0].label).toContain("Kho khóa hệ thống chưa sẵn sàng");
  unavailable.mockRestore();
  owner = "account-b"; await open();
  expect(fixture.menu[0].enabled).toBe(false); expect(fixture.menu[0].label).toContain("Bot gắn với tài khoản hoặc dịch vụ khác"); expect(invites).toBe(0);
  owner = "account-a"; await open(); expect(fixture.menu[0].enabled).toBe(true);
  rmSync(join(fixture.home, "bot-public-identities"), { recursive: true, force: true });
  await open(); expect(fixture.menu[0].enabled).toBe(false); expect(fixture.menu[0].label).toContain("Không xác minh được định danh"); expect(invites).toBe(0);
  rmSync(join(fixture.home, ".startupbot", "personal-inbox-bots.json"));
  await open(); expect(fixture.menu[0].enabled).toBe(false); expect(fixture.menu[0].label).toContain("Không xác minh được định danh"); expect(invites).toBe(0);
});

it("does not invite the same bot ID from a different workspace after the menu opens", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-pick-switch-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot"));
  fixture.menu = null;
  const room = "11111111-1111-4111-8111-111111111111", nonce = "22222222-2222-4222-8222-222222222222";
  let workspaceId = "33333333-3333-4333-8333-333333333333", invited = 0, anchored, errors = 0;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const cloudFetch = async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: "owner-fixture" }) };
    const action = JSON.parse(init.body).action;
    if (action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    if (action === "invite") invited++;
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const page = { isDestroyed: () => false, session: { fetch: cloudFetch }, executeJavaScript: async text => { if (text.includes("inbox-bots-error")) errors++; }, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", (endpoint, init) => localFetch(endpoint, init));
  instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(fixture.menu[0].enabled).toBe(true);
  workspaceId = "44444444-4444-4444-8444-444444444444";
  fixture.menu[0].click();
  await vi.waitFor(() => expect(errors).toBe(1));
  expect(invited).toBe(0);
  expect(anchored.workspaceId).toBe("33333333-3333-4333-8333-333333333333");
});

it("does not open a stale menu when the workspace changes while identities register", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-menu-switch-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  let workspaceId = "33333333-3333-4333-8333-333333333333", joined = 0, saved = 0, errors = 0;
  const localFetch = async endpoint => ({ ok: true, json: async () => endpoint.endsWith("bot-identity") ? { workspaceId } : { bots: [{ id: "fixture-bot", name: "Fixture" }] } });
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: "owner-fixture" }) };
    if (JSON.parse(init.body).action === "challenge") { workspaceId = "44444444-4444-4444-8444-444444444444"; return { ok: true, json: async () => ({ nonce: "22222222-2222-4222-8222-222222222222" }) }; }
    joined++; return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async text => { if (text.includes("inbox-bots-error")) errors++; }, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", async () => { saved++; return { ok: true }; });
  instance.invite("11111111-1111-4111-8111-111111111111");
  await vi.waitFor(() => expect(errors).toBe(1));
  expect(fixture.menu).toBeNull();
  expect(joined).toBe(0);
  expect(saved).toBe(0);
});

it("does not poll an unscoped legacy bot binding in an unknown workspace", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-legacy-switch-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot"));
  writeFileSync(join(fixture.home, ".startupbot", "personal-inbox-bots.json"), JSON.stringify({ "fixture-bot": { id: "11111111-1111-4111-8111-111111111111", owner: "owner-fixture", origin: "https://fixture.invalid" } }));
  let polls = 0;
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: async () => ({ ok: true, json: async () => ({ workspaceId: "44444444-4444-4444-8444-444444444444" }) }) }) };
  const page = { isDestroyed: () => false, session: { fetch: async url => { if (url.endsWith("/bot-turns")) polls++; return { ok: true, json: async () => ({ jobs: [] }) }; } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  vi.useFakeTimers();
  personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", async () => ({ ok: true }));
  await vi.advanceTimersByTimeAsync(8000);
  expect(polls).toBe(0);
});

it("does not present a fabricated username when the cloud cannot register it", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-legacy-cloud-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const room = "11111111-1111-4111-8111-111111111111", workspaceId = "33333333-3333-4333-8333-333333333333";
  let invited = 0, anchored = 0, changed = 0;
  const localFetch = async endpoint => ({ ok: true, json: async () => endpoint.endsWith("bot-identity") ? { workspaceId } : { bots: [{ id: "fixture-bot", name: "Fixture" }] } });
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: "owner-fixture" }) };
    const body = JSON.parse(init.body);
    if (body.action === "challenge") return { ok: false, status: 400 };
    expect(body.action).toBe("invite"); expect(body.username).toBeUndefined(); invited++;
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async text => { if (text.includes("inbox-bots-changed")) changed++; }, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", async () => { anchored++; return { ok: true }; });
  instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(fixture.menu[0].enabled).toBe(false);
  expect(fixture.menu[0].label).toBe("Fixture (…)");
  expect(changed).toBe(0);
  expect(invited).toBe(0);
  expect(anchored).toBe(0);
});

it("uses an honest local ID to select a bot when the older cloud supports only signed invitations", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-old-cloud-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const room = "11111111-1111-4111-8111-111111111111", workspaceId = "33333333-3333-4333-8333-333333333333", nonce = "22222222-2222-4222-8222-222222222222";
  let anchored, sent = 0, identityStatus = 404, challengeStatus = 200, errors = 0;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const origin = "https://fixture.invalid", owner = "owner-fixture";
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: owner }) };
    if (url.endsWith("/bot-identities")) return { ok: false, status: identityStatus };
    const input = JSON.parse(init.body);
    if (input.action === "challenge") return challengeStatus === 200 ? { ok: true, json: async () => ({ nonce }) } : { ok: false, status: challengeStatus };
    expect(input.action).toBe("invite");
    const key = createPublicKey({ key: Buffer.from(`302a300506032b6570032100${input.proof.publicKey}`, "hex"), format: "der", type: "spki" });
    const payload = Buffer.from(JSON.stringify(["startupbot-inbox-bot-claim-v1", origin, owner, input.bot, room, nonce]));
    expect(verify(null, payload, key, Buffer.from(input.proof.signature, "hex"))).toBe(true);
    sent++; return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async text => { if (text.includes("inbox-bots-error")) errors++; }, once: (_event, cb) => { fixture.destroyed = cb; } };
  const instance = personalInboxBots({ webContents: workspace }, page, origin, (endpoint, init) => localFetch(endpoint, init));
  instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(fixture.menu[0].label).toBe("Fixture (ID: fixture-bot)");
  expect(fixture.menu[0].enabled).toBe(true);
  expect(sent).toBe(0);
  identityStatus = 403; fixture.menu = null; instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(fixture.menu[0].enabled).toBe(false);
  expect(fixture.menu[0].label).toBe("Fixture (…)");
  identityStatus = 404; fixture.menu = null; instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  challengeStatus = 400; fixture.menu[0].click();
  await vi.waitFor(() => expect(errors).toBe(1));
  expect(sent).toBe(0);
  expect(anchored).toBeUndefined();
  challengeStatus = 200;
  fixture.menu[0].click();
  await vi.waitFor(() => expect(anchored?.username).toMatch(/^bot_k[a-f0-9]{64}$/));
  expect(sent).toBe(1);
});

it("retries identity registration after offline recovery without joining a group", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-identity-retry-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot"));
  const workspaceId = "33333333-3333-4333-8333-333333333333", nonce = "22222222-2222-4222-8222-222222222222";
  let offline = true, anchored, registered = 0, invited = 0, polls = 0;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { cookies: { get: async () => [{ name: "fixture" }] }, fetch: async (url, init) => {
    if (offline) throw Error("fixture_offline");
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: "owner-fixture" }) };
    if (url.endsWith("/bot-turns")) { polls++; return { ok: true, json: async () => ({ jobs: [] }) }; }
    const input = JSON.parse(init.body);
    if (input.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    if (input.action === "register") registered++; else invited++;
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  vi.useFakeTimers();
  personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", (endpoint, init) => localFetch(endpoint, init), "en", { identityOnly: true });
  await vi.advanceTimersByTimeAsync(8000);
  expect(registered).toBe(0);
  offline = false;
  await vi.advanceTimersByTimeAsync(40_000);
  expect(registered).toBe(1);
  expect(anchored?.username).toMatch(/^bot_k[a-f0-9]{64}$/);
  expect(invited).toBe(0);
  expect(polls).toBe(0);
});

it("does not contact the cloud in the identity-only watcher without an inbox session", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-identity-signed-out-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot"));
  let requests = 0;
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: async () => ({ ok: true, json: async () => ({ bots: [{ id: "fixture", name: "Fixture" }] }) }) }) };
  const page = { isDestroyed: () => false, session: { cookies: { get: async () => [] }, fetch: async () => { requests++; throw Error("unexpected request"); } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  vi.useFakeTimers();
  personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", async () => ({ ok: true }), "en", { identityOnly: true });
  await vi.advanceTimersByTimeAsync(80_000);
  expect(requests).toBe(0);
});

it("continues registering later bots when the first bot has a permanent conflict", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-identity-conflict-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot"));
  const workspaceId = "33333333-3333-4333-8333-333333333333", nonce = "22222222-2222-4222-8222-222222222222";
  const anchors = new Map(); let conflicted;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { const item = JSON.parse(init.body); anchors.set(item.id, item.username); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: ["broken-bot", "healthy-bot"].map(id => ({ id, name: id, ...(anchors.has(id) ? { username: anchors.get(id) } : {}) })) }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: "owner-fixture" }) };
    if (url.endsWith("/bot-turns")) return { ok: true, json: async () => ({ jobs: [] }) };
    const input = JSON.parse(init.body);
    if (input.action === "challenge") { conflicted ??= input.bot; return { ok: true, json: async () => ({ nonce }) }; }
    if (input.bot === conflicted) return { ok: false, status: 409 };
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  vi.useFakeTimers();
  personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", (endpoint, init) => localFetch(endpoint, init));
  await vi.advanceTimersByTimeAsync(16_000);
  expect(anchors.has("broken-bot")).toBe(false);
  expect(anchors.get("healthy-bot")).toMatch(/^bot_k[a-f0-9]{64}$/);
});

it("bounds concurrent identity challenges before opening the selection menu", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-identity-bounded-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const workspaceId = "33333333-3333-4333-8333-333333333333", nonce = "22222222-2222-4222-8222-222222222222";
  const anchors = new Map(); let active = 0, maximum = 0;
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { const item = JSON.parse(init.body); anchors.set(item.id, item.username); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: Array.from({ length: 10 }, (_, i) => ({ id: `fixture-${i}`, name: `Fixture ${i}`, ...(anchors.has(`fixture-${i}`) ? { username: anchors.get(`fixture-${i}`) } : {}) })) }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: "owner-fixture" }) };
    const input = JSON.parse(init.body);
    if (input.action === "challenge") { active++; maximum = Math.max(maximum, active); await new Promise(resolve => setTimeout(resolve, 10)); active--; return { ok: true, json: async () => ({ nonce }) }; }
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async () => {}, once: (_event, cb) => { fixture.destroyed = cb; } };
  vi.useFakeTimers();
  const instance = personalInboxBots({ webContents: workspace }, page, "https://fixture.invalid", (endpoint, init) => localFetch(endpoint, init));
  instance.invite("11111111-1111-4111-8111-111111111111");
  await vi.advanceTimersByTimeAsync(100);
  expect(fixture.menu).toHaveLength(10);
  expect(maximum).toBeLessThanOrEqual(4);
  expect(maximum).toBeGreaterThan(1);
  expect(anchors.size).toBe(10);
});

it("reconnects a legacy bot only after explicit confirmation and keeps its cloud ID across restart", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-legacy-rebind-fixture-"));
  mkdirSync(join(fixture.home, ".startupbot")); fixture.menu = null;
  const file = join(fixture.home, ".startupbot", "personal-inbox-bots.json"), origin = "https://fixture.invalid", owner = "owner-fixture";
  const bot = "11111111-1111-4111-8111-111111111111", room = "22222222-2222-4222-8222-222222222222", sourceWorkspace = "33333333-3333-4333-8333-333333333333", nonce = "44444444-4444-4444-8444-444444444444";
  let workspaceId = "66666666-6666-4666-8666-666666666666";
  const otherRoom = "55555555-5555-4555-8555-555555555555", members = new Map([[room, new Set([bot, "person-fixture-a"])], [otherRoom, new Set([bot, "person-fixture-b"])]]);
  const old = { "fixture-bot": { id: bot, owner, origin } }; writeFileSync(file, JSON.stringify(old));
  let anchored, invited = 0, autoRegistered = 0, anchorFailure = true, changeOwner = true, errors = 0, present = true, account = "other-owner";
  const claimedNames = [];
  const localFetch = async (endpoint, init) => {
    if (endpoint.endsWith("bot-identity")) {
      if (init?.method === "POST") { anchored = JSON.parse(init.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: true, json: async () => ({ workspaceId }) };
    }
    return { ok: true, json: async () => ({ bots: present ? [{ id: "fixture-bot", name: "Fixture", ...(anchored ? { username: anchored.username } : {}) }] : [] }) };
  };
  const workspace = { getURL: () => "http://127.0.0.1:4000", isDestroyed: () => false, executeJavaScript: code => runInNewContext(code, { location: { origin: "http://127.0.0.1:4000" }, fetch: localFetch }) };
  const page = { isDestroyed: () => false, session: { fetch: async (url, init) => {
    if (url.endsWith("/me")) return { ok: true, json: async () => ({ id: account }) };
    if (url.endsWith("/bot-identities")) { autoRegistered++; return { ok: false, status: 500 }; }
    const body = JSON.parse(init.body);
    expect(body.bot).toBe(bot);
    if (body.action === "challenge") return { ok: true, json: async () => ({ nonce }) };
    expect(body.action).toBe("invite"); expect(body.username).toMatch(/^bot_k[a-f0-9]{64}$/); claimedNames.push(body.username); members.get(room).add(body.bot); invited++;
    return { ok: true, json: async () => ({ ok: true }) };
  } }, executeJavaScript: async text => { if (text.includes("inbox-bots-error")) errors++; }, once: (_event, cb) => { fixture.destroyed = cb; } };
  const anchor = (endpoint, init) => {
    if (anchorFailure) { anchorFailure = false; return Promise.resolve({ ok: false }); }
    if (changeOwner) { changeOwner = false; writeFileSync(file, JSON.stringify({ "fixture-bot": { ...old["fixture-bot"], owner: "other-owner" } })); }
    return localFetch(endpoint, init);
  };
  const instance = personalInboxBots({ webContents: workspace }, page, origin, anchor);
  instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(fixture.menu[0].enabled).toBe(false);
  expect(fixture.menu[0].label).toContain("Bot is linked to another account or service; sign in to the original");
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(old);
  expect(autoRegistered).toBe(0);
  account = owner; fixture.menu = null; instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  present = false; fixture.menu[0].click();
  await vi.waitFor(() => expect(errors).toBe(1));
  expect(invited).toBe(0);
  present = true; fixture.menu = null; instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  fixture.menu[0].click();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(invited).toBe(0); expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(old);
  workspaceId = sourceWorkspace; fixture.menu = null; instance.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  fixture.response = 1; fixture.menu[0].click();
  await vi.waitFor(() => expect(invited).toBe(1));
  await vi.waitFor(() => expect(errors).toBe(2));
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(old);
  fixture.destroyed(); fixture.menu = null;
  const resumed = personalInboxBots({ webContents: workspace }, page, origin, anchor);
  resumed.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  fixture.menu[0].click();
  await vi.waitFor(() => expect(invited).toBe(2));
  await vi.waitFor(() => expect(errors).toBe(3));
  expect(JSON.parse(readFileSync(file, "utf8"))[JSON.stringify([workspaceId, "fixture-bot"])]).toBeUndefined();
  writeFileSync(file, JSON.stringify(old));
  fixture.destroyed(); fixture.menu = null;
  const retry = personalInboxBots({ webContents: workspace }, page, origin, anchor);
  retry.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  fixture.menu[0].click();
  await vi.waitFor(() => expect(invited).toBe(3));
  await vi.waitFor(() => expect(JSON.parse(readFileSync(file, "utf8"))[JSON.stringify([workspaceId, "fixture-bot"])]?.id).toBe(bot));
  expect(claimedNames[0]).toBe(claimedNames[1]);
  expect(claimedNames[1]).toBe(claimedNames[2]);
  expect(JSON.parse(readFileSync(file, "utf8"))["fixture-bot"]).toBeUndefined();
  expect([...members.get(room)]).toEqual([bot, "person-fixture-a"]);
  expect([...members.get(otherRoom)]).toEqual([bot, "person-fixture-b"]);
  expect(autoRegistered).toBe(0);
  fixture.destroyed(); fixture.menu = null;
  const restarted = personalInboxBots({ webContents: workspace }, page, origin, (endpoint, init) => localFetch(endpoint, init));
  restarted.invite(room);
  await vi.waitFor(() => expect(fixture.menu).toHaveLength(1));
  expect(fixture.menu[0].label).toContain(anchored.username);
  expect(JSON.parse(readFileSync(file, "utf8"))[JSON.stringify([workspaceId, "fixture-bot"])].id).toBe(bot);
});

it.each(["file","skill","plugin"])("relays one scoped %s request and publishes only the result under its claim", async artifact => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-artifact-"));
  mkdirSync(join(fixture.home,".startupbot"));
  const workspaceId = "33333333-3333-4333-8333-333333333333", origin = "https://fixture.invalid";
  const room = "11111111-1111-4111-8111-111111111111", bot = "22222222-2222-4222-8222-222222222222";
  writeFileSync(join(fixture.home,".startupbot","personal-inbox-bots.json"),JSON.stringify({
    [bot]:{id:bot, owner:"test-owner", origin, workspaceId, localBotId:"local-planner"},
  }));
  const denied = "44444444-4444-4444-8444-444444444444";
  const local=[],sent=[],attempted=[];
  const localFetch=async (endpoint,init)=>{
    if (endpoint.endsWith("bot-identity")) return {ok:true,json:async()=>({workspaceId})};
    if (!init?.body) return {ok:true,json:async()=>({bots:[]})};
    local.push(JSON.parse(init.body));
    return {ok:true,json:async()=>({text:"Generated output"})};
  };
  const workspace={getURL:()=>"http://127.0.0.1:4000",isDestroyed:()=>false,
    executeJavaScript:code=>runInNewContext(code,{location:{origin:"http://127.0.0.1:4000"},fetch:localFetch})};
  const page={isDestroyed:()=>false,once:(_event,cb)=>{fixture.destroyed=cb;},session:{
    fetch:async(url,init)=>{
      if (url.endsWith("/bot-turns")) return {ok:true,json:async()=>({jobs:[{bot,room:denied},{bot,room}]})};
      const payload=JSON.parse(init.body);
      if (payload.action==="claim") {
        attempted.push(url);
        if (url.includes(denied)) return {ok:false,status:403};
      }
      if (payload.action==="claim") return {ok:true,json:async()=>({job:{
        id:"round",claim:"ticket",topic:"Prepare launch",artifact,locale:"en",prior:null,history:"PRIVATE",
      }})};
      sent.push(payload);
      return {ok:true,json:async()=>({ok:true})};
    },
  }};
  vi.useFakeTimers();
  personalInboxBots({webContents:workspace},page,origin,localFetch);
  await vi.advanceTimersByTimeAsync(8000);
  expect(attempted).toEqual([denied,room].map(id=>origin+"/api/rooms/"+id+"/bots"));
  expect(local).toEqual([{id:"local-planner",workspaceId,topic:"Prepare launch",prior:null,locale:"en",artifact}]);
  expect(sent).toEqual([{action:"reply",bot,round:"round",claim:"ticket",text:"Generated output"}]);
});


it("picks up pending turns on open and hands off to a second local bot without waiting for the idle timer", async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "startupbot-turn-"));
  mkdirSync(join(fixture.home,".startupbot"));
  const workspaceId = "33333333-3333-4333-8333-333333333333", origin = "https://fixture.invalid";
  const room = "11111111-1111-4111-8111-111111111111";
  const bots = ["22222222-2222-4222-8222-222222222222","44444444-4444-4444-8444-444444444444"];
  const records = Object.fromEntries(bots.map((id,i) => [id,{ id, owner:"test-owner", origin, workspaceId, localBotId:"local-"+i }]));
  writeFileSync(join(fixture.home,".startupbot","personal-inbox-bots.json"), JSON.stringify(records));
  const sent = [], inputs = [], handlers = {};
  const workspace = {
    getURL:()=> "http://127.0.0.1:4000", isDestroyed:()=>false,
    executeJavaScript:code=>runInNewContext(code,{location:{origin:"http://127.0.0.1:4000"},fetch:async (path,init)=>{
      if (path.endsWith("bot-identity")) return {ok:true,json:async()=>({workspaceId})};
      inputs.push(JSON.parse(init.body));
      return {ok:true,json:async()=>({text:"Reply "+inputs.length})};
    }}),
  };
  const page={isDestroyed:()=>false,once:(event,callback)=>{handlers[event]=callback;},session:{
    fetch:async(url,init)=>{
      const i=sent.length;
      if (url.endsWith("/bot-turns")) return {ok:true,json:async()=>({jobs:i<2?[{bot:bots[i],room}]:[]})};
      const payload=JSON.parse(init.body);
      if(payload.action==="claim")return {ok:true,json:async()=>({job:{
        id:"round",claim:"claim-"+i,topic:"Launch",locale:"fil",prior:i===0?null:sent[0].text,
      }})};
      sent.push(payload);
      return {ok:true,json:async()=>({ok:true})};
    },
  }};
  vi.useFakeTimers();
  personalInboxBots({webContents:workspace},page,origin);
  handlers["did-finish-load"]();
  await vi.advanceTimersByTimeAsync(1);
  expect(sent.map(s=>s.bot)).toEqual(bots);
  expect(inputs.map(i=>[i.id,i.locale,i.prior])).toEqual([["local-0","fil",null],["local-1","fil","Reply 1"]]);
  handlers.destroyed();
  await vi.advanceTimersByTimeAsync(9000);
  expect(sent).toHaveLength(2);
});
