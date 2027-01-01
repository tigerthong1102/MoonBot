import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { ledgerCost, measuredSpend } from "../model-prices.ts";
import { turnCharges } from "./openai-chat-usage.ts";
import { UsdTotal } from "../prices.ts";
import { removeTempDir } from "../testing/cleanup.ts";
import { recordEvents } from "../testing/events.ts";
import { startFakeHttpMcp } from "../testing/fake-http-mcp-server.ts";
import { capStates, noteUsage, resetUsageTotalsForTests, usageTotals } from "../usage-caps.ts";
import { appendUsage, ledgerTokens, readUsage } from "../usage-ledger.ts";
import { createTraceRecorder } from "../usage-trace/recorder.ts";
import { flushSpans } from "../usage-trace/spans.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const MODEL = "fixture-cached-model";
const prices = { [MODEL]: { inputPerMillion: 10, cachedInputPerMillion: 1, outputPerMillion: 20 } };

it("keeps an incomplete provider charge separate when an estimate is unavailable", () => {
  for (const usage of [null, { input: 100 }, { input: 100, output: 2 }]) {
    const charges = turnCharges();
    charges.record({ costUsd: 0.15 });
    charges.record(usage);
    const partialCost = charges.receipt().partialCost;
    expect(partialCost?.reported.cost).toBe(0.15);
    const turn = { driverKind: "openai-compat", model: MODEL, input: 100, output: 2, costUsd: null, partialCost };
    expect(ledgerCost(turn, null)).toEqual({ costUsd: null });
    if (usage?.output === undefined) expect(ledgerCost(turn, prices)).toEqual({ costUsd: null });
  }
});

it("can reconcile all charges even if a priced round has no token counts", () => {
  for (const costUsd of [undefined, 0.02]) {
    const charges = turnCharges();
    charges.record({ costUsd: 0.15 });
    charges.record({ input: 1_000, output: 100, costUsd });
    const receipt = charges.receipt();
    expect(receipt.usageIncomplete).toBe(true);
    const turn = { driverKind: "openai-compat", model: MODEL, input: 1_000, output: 100, ...receipt, costUsd: receipt.cost };
    expect(ledgerCost(turn, prices)).toEqual(costUsd === undefined
      ? { costUsd: 0.162, costSource: "estimated" }
      : { costUsd: 0.17, costSource: "reported" });
  }
});

const cases = [
  { name: "missing final usage without any charges", stream: false, cached: [800, undefined], omit: 1, expected: 800, cost: null, tokens: 300 },
  { name: "missing initial usage without any charges", stream: true, cached: [undefined, 800], omit: 0, expected: 800, cost: null, tokens: 300 },
  { name: "a subtotal beyond display precision", stream: false, cached: [800, 400], expected: 1_200, cost: 0.2655, tokens: 1_000, reported: [0.12600000000000003, 0.1395] },
  { name: "three reported charges", stream: true, cached: [800, 400, 0], expected: 1_200, cost: 0.45, tokens: 2_100, reported: [0.15, 0.15, 0.15] },
  { name: "unpriced second round", stream: false, cached: [800, 400], expected: 1_200, cost: 0.1584, tokens: 1_000, reported: [0.15, undefined] },
  { name: "unpriced first round", stream: true, cached: [800, 400], expected: 1_200, cost: 0.1548, tokens: 1_000, reported: [undefined, 0.15] },
  { name: "explicit zero and one unpriced round", stream: true, cached: [800, 400], expected: 1_200, cost: 0.0084, tokens: 1_000, reported: [0, undefined] },
  { name: "JSON cache hits across rounds", stream: false, cached: [800, 400], expected: 1_200, cost: 0.0132, tokens: 1_000 },
  { name: "SSE cache hits across rounds", stream: true, cached: [800, 400], expected: 1_200, cost: 0.0132, tokens: 1_000 },
  { name: "explicit zero first reported later", stream: false, cached: [undefined, 0], expected: 0, cost: 0.024, tokens: 2_200 },
  { name: "unknown cache usage", stream: true, cached: [undefined, undefined], expected: undefined, cost: 0.024, tokens: 2_200 },
  { name: "cache hits first reported later", stream: false, cached: [undefined, 400], expected: 400, cost: 0.0204, tokens: 1_800 },
  { name: "cache usage omitted by a later round", stream: true, cached: [800, undefined], expected: 800, cost: 0.0168, tokens: 1_400 },
  { name: "negative cache usage after valid usage", stream: false, cached: [800, -100], expected: 800, cost: 0.0168, tokens: 1_400 },
  { name: "a nonnumeric cache count", stream: true, cached: ["800", undefined], expected: undefined, cost: 0.024, tokens: 2_200 },
  { name: "cache counts greater than input", stream: false, cached: [1_200, 1_200], expected: 2_000, cost: 0.006, tokens: 200 },
  { name: "excess cache cannot offset fresh input in the next round", stream: true, cached: [1_200, 0], expected: 1_000, cost: 0.015, tokens: 1_200 },
];

async function runToolTurn(stream: boolean, usageForRound: (round: number) => unknown, measuredUsd?: (live: UsdTotal) => ReturnType<UsdTotal["receipt"]>, roundCount = 2) {
  const dataDir = mkdtempSync(join(tmpdir(), "omb-chat-cached-input-"));
  cleanups.push(async () => { await flushSpans(dataDir); await removeTempDir(dataDir); });
  const remote = await startFakeHttpMcp({ tools: [{ name: "read_notes", inputSchema: { type: "object", properties: {} } }] });
  cleanups.push(() => remote.close());
  let rounds = 0;
  const server = createServer(async (request, response) => {
    if (request.url === "/v1/models") {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ data: [{ id: MODEL }] }));
      return;
    }
    if (request.url !== "/v1/chat/completions" || request.method !== "POST") { response.writeHead(404); response.end(); return; }
    for await (const _part of request) {}
    const round = rounds++, last = round === roundCount - 1;
    const usage = usageForRound(round);
    const message = last ? { role: "assistant", content: "The notes are ready." } : {
      role: "assistant", content: null,
      tool_calls: [{ id: "read-" + round, type: "function", function: { name: "notes_read_notes", arguments: "{}" } }],
    };
    const finish_reason = last ? "stop" : "tool_calls";
    response.setHeader("content-type", stream ? "text/event-stream" : "application/json");
    if (!stream) response.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason }], usage }));
    else {
      const delta = last ? { content: message.content } : { tool_calls: message.tool_calls!.map((call, index) => ({ ...call, index })) };
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture did not bind TCP");
  const instance = await OpenAICompatDriver.create({ instanceId: randomUUID(), displayName: "Cache fixture", enabled: true,
    config: { url: `http://127.0.0.1:${address.port}/v1`, model: MODEL, apiKeyEnv: "FIXTURE_CHAT_KEY" }, environment: { FIXTURE_CHAT_KEY: "fixture-chat-key" } });
  cleanups.push(() => instance.dispose());
  const events = recordEvents(instance.adapter), trace = createTraceRecorder({ dataDir });
  const threadId = randomUUID(), unobserve = instance.adapter.onEvent(trace.observe);
  cleanups.push(() => { events.stop(); unobserve(); trace.settle(threadId); });
  const live = new UsdTotal();
  let liveTokens = 0;
  let missing = 0;
  await instance.adapter.sendTurn({ threadId, model: MODEL, text: "Read my notes.", approvalMode: "full",
    requestBudget: {
      before() {}, finish() {}, measuredUsd: () => measuredUsd?.(live),
      record(model, usage) {
        const spend = measuredSpend(model, "openai-compat", usage, prices);
        if (spend.usd === null || spend.tokens === null) missing++;
        if (spend.usd !== null) live.add(spend.usd);
        if (spend.tokens !== null) liveTokens += spend.tokens;
      },
    },
    integrations: { custom: { notes: { type: "http", url: remote.url, headers: {} } } } });
  const completed = await events.until((event) => event.type === "turn.completed");
  expect(completed).toMatchObject({ ok: true });
  if (completed.type !== "turn.completed") throw new Error("turn did not complete");
  expect(rounds).toBe(roundCount);
  expect(remote.calls).toHaveLength(roundCount - 1);
  return { completed, events, trace, threadId, instance, dataDir, live, liveTokens, missing };
}

const measured = { prompt_tokens: 10, completion_tokens: 2 };
it.each([
  { name: "missing final usage", stream: false, rounds: [measured, undefined], expected: { input: 10, output: 2, partial: true } },
  { name: "missing first usage", stream: true, rounds: [undefined, measured], expected: { input: 10, output: 2, partial: true } },
  { name: "missing output", stream: false, rounds: [measured, { prompt_tokens: 7 }], expected: { input: 10, output: 2, partial: true } },
  { name: "zero before missing input", stream: true, rounds: [{ prompt_tokens: 0, completion_tokens: 0 }, { completion_tokens: 3 }], expected: { input: 0, output: 0, partial: true } },
  { name: "no usage at all", stream: false, rounds: [undefined, undefined], expected: undefined },
])("keeps reported token pairs across tool rounds with $name", async ({ stream, rounds, expected }) => {
  const { completed } = await runToolTurn(stream, round => rounds[round]);
  expect(completed.usage).toEqual(expected);
});

it("carries only the measured request cost into the partial-turn cap subtotal", async () => {
  const { completed } = await runToolTurn(false, round => round === 0 ? measured : undefined, () => ({ cost: 0.6 }));
  const tokens = ledgerTokens(completed.usage, completed);
  expect(tokens).toMatchObject({ input: 10, output: 2, tokensPartial: true, capCostUsd: 0.6 });
  const row = { ...tokens, driverKind: "openai-compat", model: MODEL, costUsd: null };
  expect(ledgerCost(row, null)).toEqual({ costUsd: null, capCostUsd: 0.6 });
  expect(ledgerCost({ ...row, usageIncomplete: completed.usageIncomplete }, prices)).toEqual({ costUsd: null, capCostUsd: 0.6 });
});

it.each([false, true])("retains a reported subtotal even when token coverage is independent (pairs %s)", async pairs => {
  const { completed, dataDir, threadId, instance } = await runToolTurn(false, round =>
    ({ ...(pairs ? measured : {}), ...(round === 0 ? { cost: 0.6 } : {}) }), () => ({ cost: 0.6 }));
  expect(completed.cost).toBeNull();
  expect(completed.usage).toEqual(pairs ? { input: 20, output: 4 } : undefined);
  const now = new Date();
  const row = { at: now.toISOString(), botId: "bot", botName: "Bot", threadId, instanceId: instance.instanceId,
    driverKind: "openai-compat", model: MODEL, ...ledgerTokens(completed.usage, completed),
    tokensReported: !!completed.usage, costUsd: null, trigger: { kind: "owner" as const } };
  const priced = ledgerCost({ ...row, partialCost: completed.partialCost, usageIncomplete: completed.usageIncomplete }, null);
  expect(await appendUsage(dataDir, { ...row, ...priced })).toBe(true);
  resetUsageTotalsForTests();
  expect(usageTotals(dataDir, now).server.day).toEqual({ usd: 0.6, tokens: pairs ? 24 : 0 });
  expect(usageTotals(dataDir, now).bots.get("bot")?.month.usd).toBe(0.6);
  expect(readUsage(dataDir, { from: new Date(+now - 1), to: new Date(+now + 1) })[0])
    .toMatchObject({ tokensReported: pairs, costUsd: null, capCostUsd: 0.6 });
});

it("keeps a partial receipt below the cap until the final decimal is paid, including after reload", async () => {
  const rounds = [{ cost: 0.44999999999999996 }, { cost: 3e-17 }, undefined];
  const { completed, dataDir, threadId, instance, live } = await runToolTurn(false, round => rounds[round], total => total.receipt(), rounds.length);
  expect(live.reaches(0.45)).toBe(false);
  expect(completed).toMatchObject({ cost: null, capCostUsd: 0.45, capCostUsdExact: "44999999999999999e-17" });
  expect(completed.costUsdExact).toBeUndefined();
  const now = new Date();
  const row = { at: now.toISOString(), botId: "bot", botName: "Bot", threadId, instanceId: instance.instanceId,
    driverKind: "openai-compat", model: MODEL, ...ledgerTokens(completed.usage, completed),
    tokensReported: false, costUsd: null, trigger: { kind: "owner" as const } };
  const reached = (usd = 0) => capStates({ server: { dailyUsd: 0.45 }, bots: { bot: { monthlyUsd: 0.45 } } },
    dataDir, now, {}, "bot", [{ bot: "bot", usd: new UsdTotal().add(usd), tokens: 0 }]).map(state => state.reached);
  const writing = appendUsage(dataDir, row);
  noteUsage(dataDir, row, writing);
  expect(reached()).toEqual([false, false]);
  expect(reached(1e-17)).toEqual([true, true]);
  expect(await writing).toBe(true);
  resetUsageTotalsForTests();
  expect(reached()).toEqual([false, false]);
  expect(reached(1e-17)).toEqual([true, true]);
});

it("keeps a complete mixed receipt when a paid round omits tokens", async () => {
  const { completed } = await runToolTurn(false, round => round === 0 ? { cost: 0.15 } : measured, total => total.receipt());
  expect(completed.usage).toEqual({ input: 10, output: 2, partial: true });
  expect(completed.capCostUsd).toBe(0.15014);
  const row = { driverKind: "openai-compat", model: MODEL, ...ledgerTokens(completed.usage, completed),
    costUsd: completed.cost, partialCost: completed.partialCost, usageIncomplete: completed.usageIncomplete };
  expect(ledgerCost(row, prices)).toEqual({ costUsd: 0.15014, costSource: "estimated" });
});

it.each(cases)("books $name through runtime events into the ledger and caps", async ({ stream, cached, expected, cost, tokens, reported, omit }) => {
  const { completed, events, trace, threadId, instance, dataDir, live, liveTokens, missing } =
    await runToolTurn(stream, round => round === omit ? undefined : ({
      cost: reported?.[round], prompt_tokens: 1_000, completion_tokens: 100,
      ...(cached[round] === undefined ? {} : { prompt_tokens_details: { cached_tokens: cached[round] } }),
    }), undefined, cached.length);
  if (!completed.usage) throw new Error("turn did not report usage");
  if (omit === undefined) expect(completed.usage).not.toHaveProperty("partial");
  else expect(completed.usage.partial).toBe(true);
  const fullyReported = reported?.every(value => value !== undefined);
  expect(completed.cost).toBe(fullyReported ? cost : null);

  const now = new Date();
  const row = { at: now.toISOString(), botId: "bot", botName: "Bot", threadId, instanceId: instance.instanceId,
    driverKind: "openai-compat", model: MODEL, ...ledgerTokens(completed.usage, completed), costUsd: completed.cost,
    costUsdExact: completed.costUsdExact, trigger: { kind: "owner" as const } };
  const priced = { ...row, ...ledgerCost({ ...row, partialCost: completed.partialCost, usageIncomplete: completed.usageIncomplete }, prices), ...trace.settle(threadId) };
  if (cost === null) {
    expect(missing).toBe(1);
    expect(completed.usageIncomplete).toBe(true);
    expect(await appendUsage(dataDir, priced)).toBe(true);
    const rows = readUsage(dataDir, { from: new Date(now.getTime() - 1), to: new Date(now.getTime() + 1) });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ input: 1_000, output: 100, cachedInput: expected, tokensPartial: true, usageStatus: "partial", costUsd: null });
    expect(rows[0]).not.toHaveProperty("costSource");
    expect(usageTotals(dataDir, now).server.day).toEqual({ usd: 0, tokens });
    return;
  }
  expect(missing).toBe(0);
  expect(priced.costSource).toBe(fullyReported ? "reported" : "estimated");
  if (reported && !fullyReported) expect(completed.partialCost).toBeDefined();
  expect(priced.costUsd).toBe(live.value);
  expect(liveTokens).toBe(tokens);
  expect(await appendUsage(dataDir, priced)).toBe(true);
  const booked = readUsage(dataDir, { from: new Date(now.getTime() - 1), to: new Date(now.getTime() + 1) });
  expect(booked).toHaveLength(1);
  expect(booked[0]!.costUsd).toBeCloseTo(cost, 10);
  expect(booked[0]).toMatchObject({ input: 1_000 * cached.length, output: 100 * cached.length, usageStatus: expected === undefined ? "partial" : "complete" });
  if (expected === undefined) expect(booked[0]).not.toHaveProperty("cachedInput");
  else expect(booked[0]!.cachedInput).toBe(expected);
  expect(usageTotals(dataDir, now).server.day).toEqual({ usd: cost, tokens });
  if (fullyReported && cost === 0.2655) {
    expect(completed.costUsdExact).toBeDefined();
    const check = () => {
      const caps = capStates({ server: { dailyUsd: 0.45 }, bots: { bot: { monthlyUsd: 0.45000000000000007 } } }, dataDir, now, {});
      expect(caps.map(c => [c.used, c.reached])).toEqual([[0.45, true], [0.45, false]]);
    };
    const other = { ...row, threadId: randomUUID(), costUsd: 0.18449999999999997, costUsdExact: undefined };
    const writing = appendUsage(dataDir, other);
    noteUsage(dataDir, other, writing);
    check();
    expect(await writing).toBe(true);
    resetUsageTotalsForTests();
    check();
  } else if (fullyReported) {
    const pending = [{ bot: "bot", usd: new UsdTotal().add(0.15), tokens: 0 }];
    expect(capStates({ server: { dailyUsd: 0.60 } }, dataDir, now, {}, "bot", pending))
      .toContainEqual(expect.objectContaining({ used: 0.60, reached: true }));
  }
  const updates = events.events.filter((event) => event.type === "thread.token-usage.updated");
  expect(updates).toHaveLength(cached.length);
  expect(updates.at(-1)).toMatchObject({ input: 1_000 * cached.length, output: 100 * cached.length, contextTokens: 1_100 });
  if (expected === undefined) expect(updates.at(-1)).not.toHaveProperty("cachedInput");
  else expect(updates.at(-1)).toHaveProperty("cachedInput", expected);
});
