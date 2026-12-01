import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { afterEach, expect, it } from "vitest";
import { OpenAICompatDriver } from "../drivers/openai-compat.ts";
import { createJobSlots } from "../job-slots.ts";
import { createSideJobs } from "../side-jobs.ts";
import { Store } from "../store.ts";
import { deferred } from "../testing/deferred.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createKnowledgeAnswers } from "./knowledge-answers.ts";

const servers: Server[] = [];
async function listen(server: Server) {
  server.listen(0, "127.0.0.1"); await once(server, "listening"); servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing fixture address");
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve())))); });

it("rechecks real queued transport access, returns a cited answer and prevents token reuse", async () => {
  let providerCalls = 0, allowed = true;
  let gate: { reached: ReturnType<typeof deferred<void>>; release: ReturnType<typeof deferred<void>> } | undefined;
  const provider = await listen(createServer(async (req, res) => {
    req.resume(); await once(req, "end");
    if (req.method === "POST") { providerCalls++; if (gate) { gate.reached.resolve(); await gate.release.promise; } }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.method === "POST" ? { choices: [{ message: { content: JSON.stringify({ paragraphs: [{ text: "Thirty days.", sources: [1] }] }) } }], usage: { prompt_tokens: 5, completion_tokens: 2 } } : { data: [] }));
  }));
  const instance = await OpenAICompatDriver.create({ instanceId: "fixture", enabled: true, displayName: "Fixture", environment: {},
    config: OpenAICompatDriver.decodeConfig({ url: provider + "/v1", key: "fixture-key", model: "fixture-model", managedModels: ["fixture-model"] }) });
  let otherCalls = 0;
  const otherProvider = await listen(createServer(async (req, res) => {
    req.resume(); await once(req, "end");
    if (req.method === "POST") otherCalls++;
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ data: [] }));
  }));
  const otherInstance = await OpenAICompatDriver.create({ instanceId: "fixture", enabled: true, displayName: "Other", environment: {},
    config: OpenAICompatDriver.decodeConfig({ url: otherProvider + "/v1", key: "other-fixture-key", model: "fixture-model", managedModels: ["fixture-model"] }) });
  let current = instance;
  const store = new Store(() => ({ instanceId: "fixture", model: "fixture-model" }));
  const bot = store.createBot({ name: "Fixture" });
  const source = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "Fixture period is thirty days." });
  const slots = createJobSlots(1), ledger: unknown[] = [];
  const jobs = createSideJobs({ bot: id => store.bot(id), instance: id => id === "fixture" ? current : null,
    isChanging: () => false, refusal: () => undefined, helper: () => null,
    smallModels: { refused: () => new Set(), remember: () => {} }, assertWithinBudget: () => {},
    book: (row, reported) => ledger.push({ row, reported }), slots });
  const auth: RequestAuth = { kind: "loopback", scopes: ["admin", "client"], desktopOwner: true };
  const selection = { instanceId: "fixture", model: "fixture-model" };
  const route = createKnowledgeAnswers({ store, accessible: () => allowed, unavailable: () => null, busy: () => false,
    refusal: () => null, sender: () => undefined, contextChanged: () => {}, providerIdentity: () => current,
    writer: () => ({ via: "engine", selection, generateText: async () => "unused" }),
    verifiedWriter: (_auth, botRecord, thread, chosen) => {
      const writer = jobs.verifiedSourceAnswer(botRecord.id, chosen, thread, { kind: "user" });
      return writer && { ...writer, selection: chosen };
    },
  });
  const app = await listen(createServer(async (req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    await route({ req, res, path: url.pathname, url, method: req.method!, auth,
      readBody: async () => { const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk)); return JSON.parse(Buffer.concat(chunks).toString()); },
      json: (_res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); },
    });
  }));
  try {
    const path = `${app}/api/bots/${bot.id}/knowledge-answers/verified`;
    const draft = { threadId: bot.threadId, question: "What is the period?", provider: selection,
      messages: [{ id: source.id, expectedSha256: createHash("sha256").update(source.text!).digest("hex") }] };
    const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const prepare = async () => {
      const response = await post(path + "/prepare", draft);
      expect(response.status).toBe(200);
      return response.json() as Promise<{ consent: string; destination: string }>;
    };
    const paused = deferred<void>(), release = deferred<void>();
    const busy = slots.run(async () => { paused.resolve(); await release.promise; });
    await paused.promise;
    const first = await prepare();
    expect(first.destination).toBe(provider + "/");
    expect(providerCalls).toBe(0);
    const pending = post(path, { ...draft, allowProvider: true, consent: first.consent });
    await expect.poll(() => slots.waiting).toBe(1);
    allowed = false; release.resolve(); await busy;
    expect((await pending).status).toBe(409);
    expect(providerCalls).toBe(0);
    allowed = true;
    const moved = await prepare();
    current = otherInstance;
    expect((await post(path, { ...draft, allowProvider: true, consent: moved.consent })).status).toBe(409);
    expect(providerCalls).toBe(0);
    expect(otherCalls).toBe(0);
    current = instance;
    const held = deferred<void>(), resume = deferred<void>();
    const blocker = slots.run(async () => { held.resolve(); await resume.promise; });
    await held.promise;
    const queued = await prepare();
    const waiting = post(path, { ...draft, allowProvider: true, consent: queued.consent });
    await expect.poll(() => slots.waiting).toBe(1);
    current = otherInstance; resume.resolve(); await blocker;
    expect((await waiting).status).toBe(409);
    expect(providerCalls).toBe(0);
    expect(otherCalls).toBe(0);
    current = instance;
    const next = await prepare();
    const result = await post(path, { ...draft, allowProvider: true, consent: next.consent });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ paragraphs: [{ text: "Thirty days.", sources: [1] }] });
    expect(providerCalls).toBe(1);
    expect(ledger).toHaveLength(1);
    expect((await post(path, { ...draft, allowProvider: true, consent: next.consent })).status).toBe(409);
    expect(providerCalls).toBe(1);
    const during = await prepare();
    gate = { reached: deferred<void>(), release: deferred<void>() };
    const inFlight = post(path, { ...draft, allowProvider: true, consent: during.consent });
    await gate.reached.promise;
    allowed = false; gate.release.resolve();
    expect((await inFlight).status).toBe(409);
    expect(providerCalls).toBe(2);
    expect(ledger).toHaveLength(2);
  } finally { await instance.dispose(); await otherInstance.dispose(); }
}, 30_000);
