import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createZaloOaAuthorizationAttempts, newZaloOaAuthorization, parseZaloOaCallback } from "./zalo-oa-pkce.ts";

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

describe("Zalo OA owner-bound attempts", () => {
  it("consumes a matching callback once within the authenticated session", () => {
    const attempts = createZaloOaAuthorizationAttempts(() => 1000);
    const first = attempts.start("owner-session-a");
    const callback = new URLSearchParams({ state: first.state, code: "test-code", oa_id: "123" });
    expect(attempts.consume("owner-session-b", callback)).toBeUndefined();
    const consumed = attempts.consume("owner-session-a", callback);
    expect(consumed).toEqual({ code: "test-code", accountId: "123", verifier: expect.any(String) });
    expect(createHash("sha256").update(consumed!.verifier, "ascii").digest("base64url")).toBe(first.challenge);
    expect(attempts.consume("owner-session-a", callback)).toBeUndefined();
  });

  it("rejects replacement, cancellation and expired attempts", () => {
    let time = 1000;
    const attempts = createZaloOaAuthorizationAttempts(() => time);
    const old = attempts.start("owner");
    const current = attempts.start("owner");
    const callback = (state: string) => new URLSearchParams({ state, code: "test-code", oa_id: "123" });
    expect(attempts.consume("owner", callback(old.state))).toBeUndefined();
    attempts.cancel("owner");
    expect(attempts.consume("owner", callback(current.state))).toBeUndefined();
    const expiring = attempts.start("owner");
    time = expiring.expires;
    expect(attempts.consume("owner", callback(expiring.state))).toBeUndefined();
  });

  it("bounds pending attempts and releases capacity after expiration", () => {
    let time = 1000;
    const attempts = createZaloOaAuthorizationAttempts(() => time);
    for (let i = 0; i < 64; i++) attempts.start(`owner-${i}`);
    expect(() => attempts.start("extra")).toThrow("capacity");
    expect(() => attempts.start("owner-1")).not.toThrow();
    time += 600_000;
    const extra = attempts.start("extra");
    attempts.clear();
    expect(attempts.consume("extra", new URLSearchParams({ state: extra.state, code: "test-code", oa_id: "123" }))).toBeUndefined();
    expect(() => attempts.start("fresh")).not.toThrow();
  });

  it("clears a pending verifier after its lifetime even without another request", () => {
    vi.useFakeTimers();
    try {
      const attempts = createZaloOaAuthorizationAttempts(() => 1000);
      const pending = attempts.start("owner");
      vi.advanceTimersByTime(600_000);
      expect(attempts.consume("owner", new URLSearchParams({ state: pending.state, code: "code", oa_id: "123" }))).toBeUndefined();
    } finally { vi.useRealTimers(); }
  });
});
