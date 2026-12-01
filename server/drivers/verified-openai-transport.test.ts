import { createServer, type Server, type RequestListener } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { prepareVerifiedOpenAITransport } from "./verified-openai-transport.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";

const servers: Server[] = [];
async function serve(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing fixture address");
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve())))); });

it("pins the endpoint, model and credential to a one-use text-only request", async () => {
  const received: Array<{ path?: string; authorization?: string; body: unknown }> = [];
  const origin = await serve(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    received.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content: "fixture answer" } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }));
  });
  const transport = prepareVerifiedOpenAITransport({ url: origin + "/v1", key: "fixture-key", model: "fixture-model" })!;
  const beforeRequest = vi.fn(), onUsage = vi.fn();
  expect(transport.destination).toBe(origin + "/");
  expect(await transport.generateText("fixture source", { beforeRequest, onUsage, model: "fixture-model" })).toBe("fixture answer");
  expect(beforeRequest).toHaveBeenCalledOnce();
  expect(received).toEqual([{ path: "/v1/chat/completions", authorization: "Bearer fixture-key", body: { model: "fixture-model", messages: [{ role: "user", content: "fixture source" }], stream: false } }]);
  expect(onUsage).toHaveBeenCalledWith({ model: "fixture-model", input: 4, output: 2 });
  await expect(transport.generateText("again", { beforeRequest })).rejects.toThrow("already used");
  expect(received).toHaveLength(1);
});

it.each([301, 302, 303, 307, 308])("never follows a %i redirect with source or credentials", async status => {
  let forwarded = 0;
  const target = await serve((_req, res) => { forwarded++; res.end("unexpected"); });
  const origin = await serve((_req, res) => { res.writeHead(status, { location: target + "/collect" }); res.end(); });
  const transport = prepareVerifiedOpenAITransport({ url: origin + "/v1", key: "fixture-key", model: "fixture-model" })!;
  await expect(transport.generateText("fixture source", { beforeRequest() {} })).rejects.toThrow();
  expect(forwarded).toBe(0);
});

it("fails closed for invalid destinations and checks authority before egress", async () => {
  for (const url of ["https://example.com/v1", "https://user:pass@api.openai.com/v1", "https://api.openai.com/v1?key=secret", "http://localhost:1234/v1", "https://api.openai.com/private"]) {
    expect(prepareVerifiedOpenAITransport({ url, key: "fixture", model: "model" })).toBeNull();
  }
  let requests = 0;
  const origin = await serve((_req, res) => { requests++; res.end(); });
  const transport = prepareVerifiedOpenAITransport({ url: origin + "/v1", key: "fixture", model: "model" })!;
  await expect(transport.generateText("source", { beforeRequest() { throw new Error("revoked"); } })).rejects.toThrow("revoked");
  expect(requests).toBe(0);
});

it("rejects a changed model and invalid or oversized responses", async () => {
  let requests = 0;
  const onUsage = vi.fn();
  const origin = await serve((_req, res) => {
    requests++;
    res.setHeader("content-type", "application/json");
    res.end(requests === 1 ? JSON.stringify({ choices: [{ message: { content: "text", tool_calls: [{}] } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }) : "x".repeat(100_001));
  });
  const make = () => prepareVerifiedOpenAITransport({ url: origin + "/v1", key: "fixture", model: "model" })!;
  await expect(make().generateText("source", { model: "other", beforeRequest() {} })).rejects.toThrow("model changed");
  expect(requests).toBe(0);
  await expect(make().generateText("source", { beforeRequest() {}, onUsage })).rejects.toThrow("Invalid verified provider response");
  await expect(make().generateText("source", { beforeRequest() {}, onUsage })).rejects.toThrow("too large");
  expect(onUsage.mock.calls).toEqual([[{ model: "model", input: 3, output: 2 }], [{ model: "model" }]]);
  expect(requests).toBe(2);
});

it("permits only one dispatch when callers race", async () => {
  let requests = 0, unblock!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  const origin = await serve(async (req, res) => {
    req.resume(); await once(req, "end"); requests++;
    await waiting;
    res.end(JSON.stringify({ choices: [{ message: { content: "fixture" } }] }));
  });
  const transport = prepareVerifiedOpenAITransport({ url: origin + "/v1", key: "fixture", model: "model" })!;
  const first = transport.generateText("source", { beforeRequest() {} });
  await expect(transport.generateText("source", { beforeRequest() {} })).rejects.toThrow("already used");
  unblock();
  expect(await first).toBe("fixture");
  expect(requests).toBe(1);
});

it("prepares the same guarded transport through the actual compatible driver", async () => {
  let posts = 0;
  const origin = await serve(async (req, res) => {
    if (req.method === "POST") posts++;
    req.resume();
    await once(req, "end");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.method === "POST" ? { choices: [{ message: { content: "driver fixture" } }] } : { data: [] }));
  });
  const instance = await OpenAICompatDriver.create({ instanceId: "fixture", enabled: true, displayName: "Fixture",
    config: OpenAICompatDriver.decodeConfig({ url: origin + "/v1", key: "fixture-key", model: "fixture-model", managedModels: ["fixture-model"] }), environment: {} });
  try {
    const transport = instance.prepareVerifiedText?.("fixture-model");
    expect(transport?.destination).toBe(origin + "/");
    expect(await transport!.generateText("fixture", { beforeRequest() {} })).toBe("driver fixture");
    expect(posts).toBe(1);
  } finally { await instance.dispose(); }
});
