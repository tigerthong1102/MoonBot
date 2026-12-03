import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { newZaloOaAuthorization, parseZaloOaCallback } from "./zalo-oa-pkce.ts";

describe("Zalo OA authorization", () => {
  it("generates fresh PKCE values with the provider's verifier format", () => {
    const first = newZaloOaAuthorization(1000), second = newZaloOaAuthorization(1000);
    expect(first.verifier).toMatch(/^[A-Za-z0-9]{43}$/);
    expect(first.verifier).toMatch(/[A-Z]/);
    expect(first.verifier).toMatch(/[a-z]/);
    expect(first.verifier).toMatch(/[0-9]/);
    expect(first.verifier).not.toBe(second.verifier);
    expect(first.state).not.toBe(second.state);
    expect(first.challenge).toBe(createHash("sha256").update(first.verifier, "ascii").digest("base64url"));
    expect(first.expires).toBe(601000);
  });

  it("accepts only the matching unexpired callback with one account and one code", () => {
    const auth = newZaloOaAuthorization(1000);
    const code = "x".repeat(40);
    const callback = new URLSearchParams({ state: auth.state, code, oa_id: "12345" });
    expect(parseZaloOaCallback(callback, auth.state, auth.expires, 2000)).toEqual({ code, accountId: "12345" });
    expect(parseZaloOaCallback(callback, auth.state, auth.expires, auth.expires)).toBeUndefined();
    expect(parseZaloOaCallback(callback, "y".repeat(43), auth.expires, 2000)).toBeUndefined();
    callback.append("state", auth.state);
    expect(parseZaloOaCallback(callback, auth.state, auth.expires, 2000)).toBeUndefined();
    callback.delete("state"); callback.set("state", auth.state); callback.append("code", code);
    expect(parseZaloOaCallback(callback, auth.state, auth.expires, 2000)).toBeUndefined();
    callback.delete("code"); callback.set("code", code);
    callback.append("oa_id", "67890");
    expect(parseZaloOaCallback(callback, auth.state, auth.expires, 2000)).toBeUndefined();
    callback.delete("oa_id"); callback.set("oa_id", "12345"); callback.set("error", "denied");
    expect(parseZaloOaCallback(callback, auth.state, auth.expires, 2000)).toBeUndefined();
  });
});
