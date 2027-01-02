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
  it.each(["success", "offline", "unavailable"])("rejects a late owner read after sign-out (%s)", async result => {
    const {account,storage} = fixture();
    const started = Promise.withResolvers();
    const session = Promise.withResolvers();
    storage.cookies.get.mockResolvedValueOnce([{}]);
    storage.fetch.mockImplementationOnce(() => { started.resolve(); return session.promise; })
      .mockResolvedValueOnce(Response.json({ok:true}));
    const before = account.localOwner();
    await started.promise;
    await account.signOut();
    expect(await account.localOwner()).toBe("device");
    if (result === "offline") session.reject(new TypeError("offline"));
    else if (result === "unavailable") session.resolve(new Response(null,{status:503}));
    else session.resolve(Response.json({user,session:{userId:user.id}}));
    expect(await before).toBeNull();
  });

  it("preserves an account lookup failure when there was no session change", async () => {
    const {account,storage} = fixture();
    storage.cookies.get.mockResolvedValueOnce([{}]);
    storage.fetch.mockRejectedValueOnce(new TypeError("offline"));
    await expect(account.localOwner()).rejects.toThrow("offline");
  });

  it("separates verified memory owners, including users who share a display email", async () => {
    const { account, storage } = fixture();
    expect(await account.localOwner()).toBe("device");
    storage.cookies.get.mockResolvedValue([{}]);
    for (const id of ["first","first","second"]) storage.fetch.mockResolvedValueOnce(Response.json({user:{...user,id},session:{userId:id}}));
    const first = await account.localOwner();
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(await account.localOwner()).toBe(first);
    expect(await account.localOwner()).not.toBe(first);
    storage.fetch.mockResolvedValueOnce(Response.json({user,session:{userId:"different"}}));
    expect(await account.localOwner()).toBeNull();
  });

  it("binds the invitation to the displayed account and never retries or forwards private responses", async () => {
    const { account, storage } = fixture();
    const send = () => account.inviteFriend(email, "friend@example.test", "vi", "en-US");
    expect(await send()).toBe(401);
    storage.cookies.get.mockResolvedValue([{}]);
    storage.fetch.mockImplementation(async url => url.endsWith("get-session")
      ? Response.json({ user, session: { userId: user.id } })
      : Response.json({ accepted: true, token: "private" }, { status: 202 }));
    expect(await account.inviteFriend("wrong@example.test", "friend@example.test", "vi")).toBe(401);
    expect(await Promise.all([send(), send()])).toEqual([202, 429]);
    expect(storage.fetch.mock.calls.at(-1)).toMatchObject([origin + "/v1/friend-invites", {
      credentials: "include", redirect: "error", method: "POST",
      headers: { "x-inbox-language": "en-US" },
      body: JSON.stringify({ sender: email, email: "friend@example.test", lang: "vi" }),
    }]);
    storage.fetch.mockResolvedValueOnce(Response.json({ user, session: { userId: user.id } }))
      .mockRejectedValueOnce(Error("timeout"));
    expect(await send()).toBe(503);
    expect(storage.fetch.mock.calls.filter(([url]) => url.endsWith("friend-invites"))).toHaveLength(2);
  });

  it("sends shop commands through the signed partition and keeps conflict status", async () => {
    const { account, storage } = fixture();
    expect(await account.zaloShop({action:"begin", token:"x".repeat(65536)})).toEqual({status:400});
    expect(storage.fetch).not.toHaveBeenCalled();
    const body={action:"sync",binding:"previous"};
    storage.fetch.mockResolvedValueOnce(Response.json({error:{code:"account_changed"}},{status:409}));
    expect(await account.zaloShop(body)).toEqual({status:409,data:{error:{code:"account_changed"}}});
    expect(storage.fetch.mock.calls[0]).toMatchObject([origin+"/v1/connections/zalo",{
      method:"POST",body:JSON.stringify(body),credentials:"include",cache:"no-store",redirect:"error",
      headers:{Origin:origin},
    }]);
  });

  it("does not start a discovery write after the profile check exhausted its deadline", async () => {
    const { account, storage } = fixture();
    const time = vi.spyOn(Date, "now").mockReturnValue(100000);
    try {
      storage.cookies.get.mockResolvedValue([{}]);
      storage.fetch.mockImplementationOnce(async () => {
        time.mockReturnValue(116000);
        return Response.json({ user, session: { userId: user.id } });
      }).mockResolvedValueOnce(Response.json({ ok: true }));
      await expect(account.discovery({action:"disable",owner:user.id,revision:"v1"})).rejects.toThrow();
      expect(storage.fetch).toHaveBeenCalledTimes(1);
    } finally {
      time.mockRestore();
    }
  });

  it("keeps discovery in the signed account partition and rejects stale changes", async () => {
    const { account, storage } = fixture();
    const body = { action:"read", lang:"en", region:"auto" };
    expect(await account.discovery(body)).toBeNull();
    expect(storage.fetch).not.toHaveBeenCalled();
    storage.cookies.get.mockResolvedValue([{}]);
    const me = () => Response.json({ user, session:{ userId:user.id } });
    storage.fetch.mockResolvedValueOnce(me()).mockResolvedValueOnce(Response.json({ revision:"v1" }))
      .mockResolvedValueOnce(me()).mockResolvedValueOnce(new Response(null, { status:409 }));
    expect(await account.discovery(body)).toEqual({ revision:"v1" });
    expect(storage.fetch.mock.calls[1]).toMatchObject([origin+"/v1/discovery", {
      method:"POST", body:JSON.stringify(body), credentials:"include", cache:"no-store", redirect:"error",
    }]);
    await expect(account.discovery({action:"clear",owner:user.id,revision:"old"})).rejects.toThrow("Refresh updates");
  });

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

  it("binds browser approval to the expected email and only exposes the comparison code", async () => {
    const { storage, account } = fixture();
    const code = "123456ABCD", secret = "a".repeat(64);
    storage.fetch.mockResolvedValueOnce(Response.json({ code, secret, extra: "forbidden" }))
      .mockResolvedValueOnce(Response.json({ pending: true }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ user, token: "private" }))
      .mockResolvedValueOnce(Response.json({ user, session: { userId: user.id } }));
    storage.cookies.get.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([{}]);
    expect(await account.device(email)).toEqual({ code });
    expect(account.browserURL(code)).toBe(origin + "/account#code=" + code);
    expect(account.browserURL()).toBe(origin + "/account");
    expect(() => account.browserURL("https://attacker.test")).toThrow();
    expect(await account.device("other@example.test", code)).toBe("invalid");
    expect(await account.device(email, code)).toBe("pending");
    expect(await account.device(email, code)).toBe("ok");
    expect(await account.device(email, code)).toBe("invalid");
    expect(storage.fetch.mock.calls[1][0]).toBe(origin + "/v1/device/poll");
    expect(JSON.parse(storage.fetch.mock.calls[1][1].body)).toEqual({ code, secret });
  });

  it("retains a completed approval while session lookup is unavailable, without repolling", async () => {
    const { storage, account } = fixture();
    const code = "123456ABCD";
    storage.cookies.get.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([{}]);
    storage.fetch.mockResolvedValueOnce(Response.json({ code, secret: "a".repeat(64) }))
      .mockResolvedValueOnce(Response.json({ user, token: "private" }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockRejectedValueOnce(Error("timeout"))
      .mockResolvedValueOnce(Response.json({ user, session: { userId: user.id } }));
    expect(await account.device(email)).toEqual({ code });
    expect(await account.device(email, code)).toBe("unavailable");
    expect(await account.device(email, code)).toBe("unavailable");
    expect(await account.device(email, code)).toBe("ok");
    expect(storage.fetch.mock.calls.filter(([url]) => url.endsWith("/poll"))).toHaveLength(1);
    expect(storage.clearStorageData).not.toHaveBeenCalled();
  });

  it("uses one private retry key per grant and forgets expired approvals", async () => {
    const { storage, account } = fixture();
    const code = "123456ABCD", grant = { code, secret: "a".repeat(64) };
    storage.fetch.mockResolvedValueOnce(Response.json(grant))
      .mockRejectedValueOnce(Error("timeout"))
      .mockResolvedValueOnce(new Response(null, { status: 410 }))
      .mockResolvedValueOnce(Response.json(grant))
      .mockResolvedValueOnce(new Response(null, { status: 202 }));
    expect(await account.device(email)).toEqual({ code });
    expect(await account.device(email, code)).toBe("unavailable");
    expect(await account.device(email, code)).toBe("invalid");
    expect(() => account.browserURL(code)).toThrow();
    expect(await account.device(email)).toEqual({ code });
    expect(await account.device(email, code)).toBe("pending");
    const keys = storage.fetch.mock.calls.map(([, init]) => init.headers["Idempotency-Key"]);
    expect(keys[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[2]).toEqual(keys[1]);
    expect(keys[4]).not.toEqual(keys[1]);
    expect(keys[0]).toBeUndefined();
    expect(keys[3]).toBeUndefined();
  });

  it("still drops the issued cookie if a retry confirms the wrong account or no session", async () => {
    for (const response of [new Response(null, { status:401 }), Response.json(null),
      Response.json({ user: { ...user, email: "other@example.test" }, session: { userId: user.id } })]) {
      const { storage, account } = fixture();
      const code = "123456ABCD";
      storage.cookies.get.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValue([{}]);
      storage.fetch.mockResolvedValueOnce(Response.json({ code, secret: "a".repeat(64) }))
        .mockResolvedValueOnce(Response.json({ user }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(response);
      await account.device(email);
      expect(await account.device(email, code)).toBe("unavailable");
      expect(await account.device(email, code)).toBe("invalid");
      expect(storage.clearStorageData).toHaveBeenCalledExactlyOnceWith({ storages: ["cookies"] });
    }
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
