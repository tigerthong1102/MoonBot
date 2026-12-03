import { expect, it, vi } from "vitest";
import { createZaloOaCodeExchange } from "./zalo-oa-token.ts";

const credentials = () => ({ appId: "123", secretKey: "secret-fixture", code: "code-fixture", verifier: "a".repeat(43) });
const signal = () => new AbortController().signal;

it("posts the documented OA PKCE form once and returns validated tokens", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "90000" }));
  const input = credentials();
  const exchange = createZaloOaCodeExchange(input, request);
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
  async () => Response.json({ access_token: "access", expires_in: "90000" }),
  async () => Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "90000", error: -1 }),
])("does not leak or retry an ambiguous exchange", async response => {
  const request = vi.fn<typeof fetch>(response);
  const exchange = createZaloOaCodeExchange(credentials(), request);
  await expect(exchange(signal())).rejects.toThrow(/^outcome-unknown$/);
  await expect(exchange(signal())).rejects.toThrow(/^already-attempted$/);
  expect(request).toHaveBeenCalledTimes(1);
});

it("rejects malformed inputs and a cancelled request before calling the provider", async () => {
  const request = vi.fn<typeof fetch>();
  expect(() => createZaloOaCodeExchange({ ...credentials(), appId: "123/invalid" }, request)).toThrow("invalid-input");
  const controller = new AbortController();
  controller.abort();
  const exchange = createZaloOaCodeExchange(credentials(), request);
  await expect(exchange(controller.signal)).rejects.toThrow("cancelled");
  expect(request).not.toHaveBeenCalled();
});

it("does not retry after cancellation during the provider request", async () => {
  const controller = new AbortController();
  const request = vi.fn<typeof fetch>(async () => {
    controller.abort();
    return Response.json({ access_token: "access", refresh_token: "refresh", expires_in: "90000" });
  });
  const exchange = createZaloOaCodeExchange(credentials(), request);
  await expect(exchange(controller.signal)).rejects.toThrow("outcome-unknown");
  await expect(exchange(signal())).rejects.toThrow("already-attempted");
  expect(request).toHaveBeenCalledTimes(1);
});
