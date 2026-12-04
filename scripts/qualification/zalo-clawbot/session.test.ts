import { describe, expect, it, vi } from "vitest";
import { clawbotQualification } from "./session.ts";

describe("Zalo ClawBot qualification session", () => {
  it("accepts a bounded test login with optional reported identities", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: true, result: { loginUrl: "https://zalo.me/s/fixture", zbsk: "fake-session" } }))
      .mockResolvedValueOnce(Response.json({ error_code: 202, result: {} }))
      .mockResolvedValueOnce(Response.json({ ok: true, result: { isLogin: true, botToken: "123:fake-token", botId: "123", ownerId: "456" } }));
    const client = clawbotQualification(request, () => 1000), signal = new AbortController().signal;
    const session = await client.begin(signal);
    expect(session.expires).toBe(301000);
    expect(await client.check(session.session, session.expires, signal)).toEqual({ state: "pending" });
    expect(await client.check(session.session, session.expires, signal)).toEqual({ state: "candidate", botToken: "123:fake-token", botId: "123", ownerId: "456" });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("fails closed for untrusted QR hosts and missing bot credentials", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ loginUrl: "https://example.invalid/qr", zbsk: "fake-session" }))
      .mockResolvedValueOnce(Response.json({ result: { isLogin: true, botId: "123" } }));
    const client = clawbotQualification(request, () => 1000), signal = new AbortController().signal;
    await expect(client.begin(signal)).rejects.toThrow("protocol");
    await expect(client.check("fake-session", 2000, signal)).rejects.toThrow("protocol");
    expect(await client.check("fake-session", 1000, signal)).toEqual({ state: "expired" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("treats a token-only login as an unverified candidate", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, error_code: 0,
      result: { isLogin: true, botToken: "123:fake-token" } }));
    const candidate = await clawbotQualification(request, () => 1000).check("fake-session", 2000, new AbortController().signal);
    expect(candidate).toEqual({ state: "candidate", botToken: "123:fake-token" });
  });

  it("does not expose provider error contents or follow redirects", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("sensitive-provider-data", { status: 500 }));
    const client = clawbotQualification(request), signal = new AbortController().signal;
    await expect(client.begin(signal)).rejects.toThrow(/^unavailable$/);
    expect(request.mock.calls[0][1]).toMatchObject({ method: "GET", redirect: "error" });
  });

  it("recognizes pending envelopes and refuses an unknown response", async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: false, error_code: 202 }))
      .mockResolvedValueOnce(Response.json({ error_code: 202 }))
      .mockResolvedValueOnce(Response.json({ message: "unknown" }));
    const client = clawbotQualification(request, () => 1000), signal = new AbortController().signal;
    expect(await client.check("fake-session", 2000, signal)).toEqual({ state: "pending" });
    expect(await client.check("fake-session", 2000, signal)).toEqual({ state: "pending" });
    await expect(client.check("fake-session", 2000, signal)).rejects.toThrow("protocol");
  });

  it("does not accept a login completed after its deadline", async () => {
    let time = 1000;
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      time = 2000;
      return Response.json({ result: { isLogin: true, botToken: "123:fake-token", botId: "123", ownerId: "456" } });
    });
    const client = clawbotQualification(request, () => time);
    expect(await client.check("fake-session", 2000, new AbortController().signal)).toEqual({ state: "expired" });
  });

  it("starts the session lifetime before requesting the QR", async () => {
    let time = 1000;
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      time += 9000;
      return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "fake-session" });
    });
    const session = await clawbotQualification(request, () => time).begin(new AbortController().signal);
    expect(session.expires).toBe(301000);
  });

  it("fails closed if the clock moves backwards while checking a session", async () => {
    let time = 1000;
    const request = vi.fn<typeof fetch>().mockImplementation(async () => {
      time = 999;
      return Response.json({ result: { isLogin: true, botToken: "123:fake-token" } });
    });
    expect(await clawbotQualification(request, () => time).check("fake-session", 2000, new AbortController().signal)).toEqual({ state: "expired" });
  });

  it("rejects malformed envelopes and cancellation during login", async () => {
    const controller = new AbortController();
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: false, error_code: "invalid", loginUrl: "https://zalo.me/s/fixture", zbsk: "fake-session" }))
      .mockImplementationOnce(async () => {
        controller.abort();
        return Response.json({ loginUrl: "https://zalo.me/s/fixture", zbsk: "fake-session" });
      });
    const client = clawbotQualification(request);
    await expect(client.begin(new AbortController().signal)).rejects.toThrow("unavailable");
    await expect(client.begin(controller.signal)).rejects.toThrow("cancelled");
  });

  it("rejects oversized provider data without returning its contents", async () => {
    const body = (size: number) => {
      const base = JSON.stringify({ loginUrl: "https://zalo.me/s/fixture", zbsk: "fake-session", padding: "" });
      return JSON.stringify({ loginUrl: "https://zalo.me/s/fixture", zbsk: "fake-session", padding: "x".repeat(size - base.length) });
    };
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(body(16_384), { status: 200 }))
      .mockResolvedValueOnce(new Response(body(16_385), { status: 200 }));
    const client = clawbotQualification(request);
    expect((await client.begin(new AbortController().signal)).session).toBe("fake-session");
    await expect(client.begin(new AbortController().signal)).rejects.toThrow(/^unavailable$/);
  });
});
