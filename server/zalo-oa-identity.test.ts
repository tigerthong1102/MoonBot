import { expect, it } from "vitest";
import { verifyZaloOaIdentity } from "./zalo-oa-identity.ts";

it("accepts only the OA identity bound to the requested token", async () => {
  const response = (oaid: string): typeof fetch => async (_url, init) => {
    expect(init?.headers).toEqual({ access_token: "fixture" });
    return new Response(JSON.stringify({ error: 0, data: { oaid, name: "Example OA", is_verified: true } }));
  };
  expect(await verifyZaloOaIdentity("123", "fixture", new AbortController().signal, response("123")))
    .toMatchObject({ accountId: "123", name: "Example OA", verified: true });
  await expect(verifyZaloOaIdentity("123", "fixture", new AbortController().signal, response("456")))
    .rejects.toThrow("oa-identity-unverified");
  await expect(verifyZaloOaIdentity("123", "fixture", new AbortController().signal,
    async () => { throw Error("fixture secret must not escape"); })).rejects.toThrow(/^oa-identity-unverified$/);
});
