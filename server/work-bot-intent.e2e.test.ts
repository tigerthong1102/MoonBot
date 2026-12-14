import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import type { BotRecord, Message } from "./store.ts";

function fixtureApi(url: string, owner: string) {
  return async <T = unknown>(path: string, body?: unknown, token?: string): Promise<T> => {
    const r = await fetch(url + path, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : { origin: url, "x-openmausbot-desktop-owner": owner }),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    expect(r.ok, path + " " + r.status).toBe(true);
    return await r.json() as T;
  };
}

it("bypasses even an overeager classifier, asks once for monitoring and remembers a declined offer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "work-intent-"));
  const log = join(dir, "jobs.jsonl"), routes = join(dir, "routes.json");
  const direct = ["Thủ đô Canada là gì?", "What is the capital of Japan?", "Viết một báo cáo kiểm kê cho tôi"];
  const work = "Theo dõi tồn kho mỗi tuần";
  const repeated = "THEO DÕI TỒN KHO MỖI TUẦN!";
  const distinct = "Theo dõi công nợ mỗi tuần";
  writeFileSync(routes, JSON.stringify(Object.fromEntries([...direct, work, repeated, distinct].map(text =>
    [text, JSON.stringify({ name: text === distinct ? "Công nợ" : "Tồn kho", icon: "box" })]))));
  const owner = randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({ OMB_TEST_DESKTOP_OWNER_TOKEN: owner,
    FAKE_CLAUDE_TEXT_ROUTES: routes, FAKE_CLAUDE_TEXT_LOG: log });
  try {
    const api = fixtureApi(fixture.info.url, owner);
    const bots = async (): Promise<BotRecord[]> => (await api<{ bots: BotRecord[] }>("/api/bots?messages=0")).bots;
    const before = await bots(), main = before.find(bot => bot.defaultBot)!;
    const { threadId } = main;
    const rows = async (): Promise<Message[]> => (await api<{ messages: Message[] }>(`/api/threads/${threadId}/messages`)).messages;
    const classifyCalls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean)
      .map(line => JSON.parse(line).prompt).filter(prompt => prompt.startsWith("Decide whether the person's message")) : [];
    const send = async (text: string) => api(`/api/bots/${main.id}/messages`, { threadId, text, sendId: randomUUID() });
    const sent = async (text: string) => {
      await expect.poll(async () => {
        const messages = await rows(), index = messages.findIndex(row => row.text === text);
        return index >= 0 && messages.slice(index + 1).some(row => row.role === "bot" && row.kind === "text") &&
          !(await bots()).find(bot => bot.id === main.id)?.busy;
      }, { timeout: 15000 }).toBe(true);
    };
    const offers = async () => (await rows()).filter(row => row.card?.teamSetupRequest?.workBotOffer);
    for (const text of direct) { await send(text); await sent(text); }
    expect(classifyCalls()).toHaveLength(0);
    expect(await offers()).toHaveLength(0);
    await send(work);
    await expect.poll(offers, { timeout: 12000 }).toHaveLength(1);
    expect(classifyCalls()).toHaveLength(1);
    const requestId = (await offers())[0]!.card!.requestId;
    await api(`/api/threads/${threadId}/respond`, { requestId, behavior: "deny" });
    await sent(work);
    await send(repeated);
    await sent(repeated);
    expect(classifyCalls()).toHaveLength(1);
    await send(distinct);
    await expect.poll(offers, { timeout: 12000 }).toHaveLength(2);
    expect(classifyCalls()).toHaveLength(2);
    expect((await bots()).map(b => b.id)).toEqual(before.map(b => b.id));
  } finally {
    await fixture.close();
    await removeTempDir(dir);
  }
}, 100_000);

it.each([
  { behavior: "allow", department: true },
  { behavior: "deny", department: true },
  { behavior: "deny", department: false },
])("reviews creation by the built-in CEO before changes ($behavior, department: $department)", async ({ behavior, department }) => {
  const dir = mkdtempSync(join(tmpdir(), "department-review-"));
  const gate = join(dir, "finish"), log = join(dir, "jobs.jsonl");
  const owner = randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({ OMB_TEST_DESKTOP_OWNER_TOKEN: owner, FAKE_CLAUDE_MODE: "slow",
    FAKE_CLAUDE_SLOW_FINISH_GATE: gate, FAKE_CLAUDE_TEXT_LOG: log });
  try {
    const api = fixtureApi(fixture.info.url, owner);
    const bots = async (): Promise<BotRecord[]> => (await api<{ bots: BotRecord[] }>("/api/bots?messages=0")).bots;
    const before = await bots(), main = before.find(b => b.defaultBot)!;
    const { threadId, modelSelection } = main;
    const text = department ? "Tạo phòng Marketing, gồm hai người phụ trách theo dõi quảng cáo và nội dung hằng ngày" : "Tạo bot phụ trách quảng cáo";
    await api(`/api/bots/${main.id}/messages`, { threadId, text, sendId: randomUUID() });
    await expect.poll(() => existsSync(fixture.fixtureDumpPath) && readFileSync(fixture.fixtureDumpPath, "utf8").includes(text),
      { timeout: 15_000 }).toBe(true);
    const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
    expect(dump.systemPrompt).toContain("Creating bots or departments requires review");
    const token = dump.mcpConfig.mcpServers.agents.env.OMB_COMMS_TOKEN;
    const operations = ["Campaigns", "Content"].map(name => ({ action: "create", key: name, fields: {
      name, title: name, section: "Marketing", soul: "Own " + name, modelSelection,
    } }));
    const plan = { reason: "Requested Marketing department", newTeams: ["Marketing"], operations };
    const proposed = department
      ? await api<{ requestId: string }>("/api/internal/team-setup-requests", { plan }, token)
      : await api<{ requestId: string }>("/api/internal/create-bot", {
        fromBotId: main.id, fromThreadId: threadId, name: "Campaigns", role: "Ads", instructions: "Review ad performance.",
      }, token);
    expect(proposed).toMatchObject({ applied: false, state: "pending" });
    expect(await bots()).toHaveLength(before.length);
    const messages: Message[] = (await api<{ messages: Message[] }>(`/api/threads/${threadId}/messages`)).messages;
    const cards = messages.flatMap(m => m.card?.teamSetupRequest ?? []);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.workBotOffer).toBeUndefined();
    expect(cards[0]?.newTeams).toEqual(department ? ["Marketing"] : []);
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").not.toContain("Decide whether the person's message");
    writeFileSync(gate, "finish");
    await expect.poll(async () => (await bots()).find(b => b.id === main.id)?.busy, { timeout: 15_000 }).toBe(false);
    const decision = await api<{ result: { state: string } }>(`/api/threads/${threadId}/respond`, { requestId: proposed.requestId, behavior });
    expect(decision.result.state).toBe(behavior === "allow" ? "applied" : "denied");
    const after = await bots();
    expect(after.filter(b => b.section === "Marketing")).toHaveLength(behavior === "allow" ? 2 : 0);
    expect(after).toHaveLength(before.length + (behavior === "allow" ? 2 : 0));
  } finally {
    await fixture.close();
    await removeTempDir(dir);
  }
}, 60_000);
