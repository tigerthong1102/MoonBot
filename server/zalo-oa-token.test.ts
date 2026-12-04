import { afterEach, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZaloOaCodeExchange, rotateZaloOaToken } from "./zalo-oa-token.ts";
import { createZaloOaRotationLedger } from "./zalo-oa-rotation-ledger.ts";

const credentials = () => ({ appId: "123", secretKey: "secret-fixture", code: "code-fixture", verifier: "a".repeat(43) });
const signal = () => new AbortController().signal;
const databases: DatabaseSync[] = [];
afterEach(() => { for (const db of databases.splice(0)) db.close(); });
function exchangeForTest(input: ReturnType<typeof credentials>, request: typeof fetch) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  return createZaloOaCodeExchange(input, createZaloOaRotationLedger(db), request);
}

it("posts the documented OA PKCE form once and returns validated tokens", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "90000" }));
  const input = credentials();
  const exchange = exchangeForTest(input, request);
  input.appId = "changed";
  expect(await exchange(signal())).toEqual({ accessToken: "access", refreshToken: "refresh", expiresIn: 90000 });
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(url).toBe("https://oauth.zaloapp.com/v4/oa/access_token");
  expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { secret_key: "secret-fixture", "content-type": "application/x-www-form-urlencoded" } });
  expect(Object.fromEntries(init!.body as URLSearchParams)).toEqual({ app_id: "123", code: "code-fixture", code_verifier: "a".repeat(43), grant_type: "authorization_code" });
  await expect(exchange(signal())).rejects.toThrow("already-attempted");
});

it.each([
  async () => { throw new Error("secret-fixture"); },
  async () => new Response("secret-fixture", { status: 503 }),
  async () => new Response("x".repeat(16_385)),
  async () => new Response(Buffer.concat([Buffer.from('{"access_token":"'), Buffer.from([0xff]), Buffer.from('","refresh_token":"refresh","expires_in":"90000"}')])),
  async () => Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "0" }),
  async () => Response.json({ access_token: "khóa", refresh_token: "refresh", expires_in: "90000" }),
  async () => Response.json({ access_token: "access", expires_in: "90000" }),
  async () => Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "90000", error: -1 }),
])("does not leak or retry an ambiguous exchange", async response => {
  const request = vi.fn<typeof fetch>(response);
  const exchange = exchangeForTest(credentials(), request);
  await expect(exchange(signal())).rejects.toThrow(/^outcome-unknown$/);
  await expect(exchange(signal())).rejects.toThrow(/^already-attempted$/);
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects malformed inputs and a cancelled request before calling the provider", async () => {
  const request = vi.fn<typeof fetch>();
  expect(() => exchangeForTest({ ...credentials(), appId: "123/invalid" }, request)).toThrow("invalid-input");
  const controller = new AbortController();
  controller.abort();
  const exchange = exchangeForTest(credentials(), request);
  await expect(exchange(controller.signal)).rejects.toThrow("cancelled");
  expect(request).not.toHaveBeenCalled();
});

it("does not retry after cancellation during the provider request", async () => {
  const controller = new AbortController();
  const request = vi.fn<typeof fetch>(async () => {
    controller.abort();
    return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "90000" });
  });
  const exchange = exchangeForTest(credentials(), request);
  await expect(exchange(controller.signal)).rejects.toThrow("outcome-unknown");
  await expect(exchange(signal())).rejects.toThrow("already-attempted");
  expect(request).toHaveBeenCalledTimes(1);
});

it("does not resend an ambiguous authorization code after reopening the ledger", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zalo-oa-code-"));
  const path = join(dir, "ledger.sqlite");
  const request = vi.fn<typeof fetch>(async () => { throw new Error("network"); });
  try {
    const first = new DatabaseSync(path);
    const initial = createZaloOaCodeExchange(credentials(), createZaloOaRotationLedger(first), request);
    await expect(initial(signal())).rejects.toThrow("outcome-unknown");
    first.close();
    const reopened = new DatabaseSync(path);
    try {
      const retry = createZaloOaCodeExchange(credentials(), createZaloOaRotationLedger(reopened), request);
      await expect(retry(signal())).rejects.toThrow("already-attempted");
      expect(request).toHaveBeenCalledTimes(1);
      const stored = reopened.prepare("SELECT fingerprint FROM zalo_oa_code_exchange").get() as { fingerprint: string };
      expect(stored.fingerprint).not.toContain(credentials().code);
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("allows only one exchange across independent ledger connections", async () => {
  const dir = mkdtempSync(join(tmpdir(), "zalo-oa-concurrent-"));
  const path = join(dir, "ledger.sqlite");
  const first = new DatabaseSync(path), second = new DatabaseSync(path);
  try {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "90000" }));
    const a = createZaloOaCodeExchange(credentials(), createZaloOaRotationLedger(first), request);
    const b = createZaloOaCodeExchange(credentials(), createZaloOaRotationLedger(second), request);
    const results = await Promise.allSettled([a(signal()), b(signal())]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    first.close(); second.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("refuses to regenerate the fingerprint key when an exchange record exists", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    expect(ledger.reserveCode("123", "code-fixture")).toBe(true);
    db.exec("DELETE FROM zalo_oa_rotation_key");
    expect(() => createZaloOaRotationLedger(db)).toThrow("missing-key");
  } finally { db.close(); }
});

it("fences concurrent refreshes and commits only after replacement credentials are saved", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: "90000" }));
    let release!: () => void;
    let began!: () => void;
    const started = new Promise<void>(resolve => { began = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    const saveReplacement = vi.fn(async () => { began(); await wait; });
    const options = { appId: "123", accountId: "456", secretKey: "secret", refreshToken: "old-refresh", ledger, request, saveReplacement, readStoredRefreshToken: async () => "new-refresh", signal: signal() };
    const first = rotateZaloOaToken(options);
    await started;
    expect(await rotateZaloOaToken(options)).toBe("blocked");
    expect(request).toHaveBeenCalledTimes(1);
    release();
    expect(await first).toBe("rotated");
    expect(saveReplacement).toHaveBeenCalledWith({ accessToken: "new-access", refreshToken: "new-refresh", expiresIn: 90000 }, options.signal);
    expect(ledger.reserve("123", "456", "new-refresh")).toBeTypeOf("string");
  } finally { db.close(); }
});

it.each(["network", "save", "same-token"] as const)("holds uncertain refresh after %s failure", async failure => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const request = vi.fn<typeof fetch>(async () => {
      if (failure === "network") throw new Error("private token");
      return Response.json({ access_token: "access", refresh_token: failure === "same-token" ? "old-refresh" : "new-refresh", expires_in: "90000" });
    });
    const saveReplacement = vi.fn(async () => { if (failure === "save") throw new Error("private token"); });
    const options = { appId: "123", accountId: "456", secretKey: "secret", refreshToken: "old-refresh", ledger, request, saveReplacement, readStoredRefreshToken: async () => "new-refresh", signal: signal() };
    expect(await rotateZaloOaToken(options)).toBe("outcome-unknown");
    expect(await rotateZaloOaToken(options)).toBe("blocked");
    expect(request).toHaveBeenCalledTimes(1);
    if (failure !== "save") expect(saveReplacement).not.toHaveBeenCalled();
  } finally { db.close(); }
});

it("finalizes a saved replacement even when cancellation arrives during the save", async () => {
  const db = new DatabaseSync(":memory:");
  const controller = new AbortController();
  try {
    const ledger = createZaloOaRotationLedger(db);
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "access", refresh_token: "new-refresh", expires_in: "90000" }));
    const saveReplacement = vi.fn(async () => { controller.abort(); });
    expect(await rotateZaloOaToken({ appId: "123", accountId: "456", secretKey: "secret", refreshToken: "old-refresh", ledger, request, saveReplacement, readStoredRefreshToken: async () => "new-refresh", signal: controller.signal })).toBe("rotated");
    expect(ledger.pending("123", "456")).toBeUndefined();
    expect(ledger.reserve("123", "456", "new-refresh")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("does not save a previously consumed replacement", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const old = ledger.reserve("123", "456", "old-refresh")!;
    expect(ledger.claimReplacement(old, "new-refresh")).toBe(true);
    expect(ledger.committed(old, "new-refresh")).toBe(true);
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "access", refresh_token: "old-refresh", expires_in: "90000" }));
    const saveReplacement = vi.fn(async () => {});
    expect(await rotateZaloOaToken({ appId: "123", accountId: "456", secretKey: "secret", refreshToken: "new-refresh", ledger, request, saveReplacement, readStoredRefreshToken: async () => "old-refresh", signal: signal() })).toBe("outcome-unknown");
    expect(saveReplacement).not.toHaveBeenCalled();
  } finally { db.close(); }
});

it("rejects an invalid secret header before reserving the refresh token", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const request = vi.fn<typeof fetch>();
    const options = { appId: "123", accountId: "456", secretKey: "khóa", refreshToken: "refresh", ledger, request,
      saveReplacement: async () => {}, readStoredRefreshToken: async () => "refresh", signal: signal() };
    expect(await rotateZaloOaToken(options)).toBe("invalid-input");
    expect(request).not.toHaveBeenCalled();
    expect(ledger.reserve("123", "456", "refresh")).toBeTypeOf("string");
  } finally { db.close(); }
});

it("holds the receipt when independent storage readback does not match the replacement", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    const ledger = createZaloOaRotationLedger(db);
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "access", refresh_token: "new-refresh", expires_in: "90000" }));
    const result = await rotateZaloOaToken({ appId: "123", accountId: "456", secretKey: "secret", refreshToken: "old-refresh", ledger, request,
      saveReplacement: async () => {}, readStoredRefreshToken: async () => "old-refresh", signal: signal() });
    expect(result).toBe("outcome-unknown");
    expect(ledger.pending("123", "456")).toBeTypeOf("string");
  } finally { db.close(); }
});
