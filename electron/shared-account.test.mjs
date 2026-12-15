import { describe, expect, it, vi } from "vitest";
import { sharedAccount, sharedIssuer } from "./shared-account.mjs";

const origin = "https://accounts.example.test";
const email = "owner@example.test";
const user = { id: "mobile-user", email, emailVerified: true };
function fixture() {
  const storage = { cookies: { get: vi.fn().mockResolvedValue([]) }, clearStorageData: vi.fn(), fetch: vi.fn() };
  return { storage, account: sharedAccount(origin, () => storage) };
}

describe("StartupBot shared email account", () => {
  it("restricts the packaged issuer to canonical HTTPS", () => {
    expect(sharedIssuer("")).toBeNull();
    expect(sharedIssuer(origin)).toBe(origin);
    for (const value of ["http://example.test", origin + "/login", "https://user@example.test", "https://api.openmausbot.com"])
      expect(() => sharedIssuer(value)).toThrow();
  });

  it("verifies the signed session for the same person without exposing credentials or granting Inbox access", async () => {
    const { storage, account } = fixture();
    storage.fetch.mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ token: "private" }))
      .mockResolvedValueOnce(Response.json({ user, session: { userId: user.id, token: "private" } }))
      .mockResolvedValueOnce(Response.json({ user, session: { userId: user.id } }));
    storage.cookies.get.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([{}]);
    expect(await account.auth(email.toUpperCase())).toBe("ok");
    expect(await account.auth(email, "12345678")).toBe("ok");
    expect(await account.profile()).toEqual({ email, username: null, usernameRequired: false });
    expect(storage.fetch.mock.calls.map(([url]) => url)).toEqual([
      origin + "/api/auth/email-otp/send-verification-otp", origin + "/api/auth/sign-in/email-otp",
      origin + "/api/auth/get-session", origin + "/api/auth/get-session",
    ]);
    for (const [, options] of storage.fetch.mock.calls) expect(options).toMatchObject({ credentials: "include", redirect: "error" });
  });

  it("rejects a different account or unverified identity", async () => {
    for (const change of [{ email: "other@example.test" }, { emailVerified: false }, { id: "other" }]) {
      const { storage, account } = fixture();
      storage.cookies.get.mockResolvedValueOnce([]).mockResolvedValue([{}]);
      storage.fetch.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({
        user: { ...user, ...change }, session: { userId: user.id },
      }));
      expect(await account.auth(email, "12345678")).not.toBe("ok");
      expect(storage.clearStorageData).toHaveBeenCalledWith({ storages: ["cookies"] });
    }
  });

  it("does not call mobile logout, which cancels account schedules", async () => {
    const { storage, account } = fixture();
    storage.fetch.mockResolvedValueOnce(Response.json({ ok: true }));
    await account.signOut();
    expect(storage.fetch).toHaveBeenCalledExactlyOnceWith(origin + "/api/auth/sign-out", expect.objectContaining({ method: "POST" }));
    expect(storage.clearStorageData).toHaveBeenCalledOnce();
  });

  it("does not retry a rejected code or a throttled request", async () => {
    const { storage, account } = fixture();
    expect(await account.auth(email, "12")).toBe("invalid");
    storage.fetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
    expect(await account.auth(email)).toBe("limited");
    expect(storage.fetch).toHaveBeenCalledOnce();
  });
});
