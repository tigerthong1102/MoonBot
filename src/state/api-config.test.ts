import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

afterEach(() => vi.unstubAllGlobals());

function respondWith(response: Response) {
  const send = vi.fn(async (path: string) => path === "/api/auth/session" ? Response.json({}) : response);
  vi.stubGlobal("fetch", send);
  return send;
}

describe("configuration responses", () => {
  it.each(["GET", "PUT", "PATCH"])("rejects a truncated %s response without disclosing its contents or replaying the request", async method => {
    const send = respondWith(new Response('{"profile":{"name":"private name"'));
    const error = await api("/api/config", { method }).catch(cause => cause);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain("private name");
    expect(send.mock.calls.filter(([path]) => path === "/api/config")).toHaveLength(1);
  });

  it.each(["null", "[]", "false", '""'])("refuses %s as a configuration snapshot", async body => {
    respondWith(new Response(body));
    await expect(api("/api/config")).rejects.toBeInstanceOf(Error);
  });

  it.each(["AbortError", "TimeoutError"])("preserves %s while reading the response", async name => {
    const abort = new DOMException("Request aborted", name);
    respondWith(new Response(new ReadableStream({ start(controller) { controller.error(abort); } })));
    await expect(api("/api/config", { method: "PUT" })).rejects.toBe(abort);
  });

  it("accepts older snapshots without room preferences", async () => {
    const config = { profile: { name: "Ken" } };
    respondWith(Response.json(config));
    await expect(api("/api/config")).resolves.toEqual(config);
  });

  it("preserves HTTP errors when the server did not send JSON", async () => {
    respondWith(new Response("offline", { status: 502 }));
    await expect(api("/api/config")).rejects.toMatchObject({ name: "ApiError", status: 502 });
  });

  it("still accepts an empty response on unrelated routes", async () => {
    respondWith(new Response(null, { status: 204 }));
    await expect(api("/api/notifications", { method: "PUT" })).resolves.toEqual({});
  });
});
