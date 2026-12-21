// Modified for StartupBot.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { request } from "../scripts/mcp-server.ts";
import { openRuntimeStore } from "./runtime/store.ts";
import { waitForExit } from "./testing/cleanup.ts";

type Line = { kind?: string; tool?: { name?: string } };

async function withFixture(test: (f: { url: string; dataDir: string; botId: string; threadId: string; boot(): Promise<(signal?: "SIGKILL") => Promise<void>> }) => Promise<void>, scripted = false) {
  const fixture = await launchVerificationServer(process.env, undefined, undefined, undefined, undefined, { scripted });
  const { url, dataDir, logPath } = fixture.info;
  const running: ChildProcess[] = [];
  try {
    const { bot } = await runControlOmb(["new-bot", "--name", "Nib", "--url", url]) as { bot: { id: string; activeTaskId: string } };
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const boot = async () => {
      const log = openSync(logPath, "a", 0o600);
      const child = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./index.ts", import.meta.url))], {
        cwd: fileURLToPath(new URL("..", import.meta.url)), env: verificationServerEnvironment({ ...process.env, ...(scripted ? { FAKE_CLAUDE_PROMPTS: join(dataDir, "provider-prompts.jsonl") } : {}) }, dataDir, Number(new URL(url).port)), stdio: ["ignore", log, log],
      });
      closeSync(log);
      running.push(child);
      await expect.poll(async () => {
        if (child.exitCode !== null) throw new Error(`the server exited:\n${readFileSync(logPath, "utf8").slice(-4_000)}`);
        return fetch(`${url}/api/health`).then((response) => response.ok).catch(() => false);
      }, { timeout: 20_000, interval: 150 }).toBe(true);
      return (signal?: "SIGKILL") => waitForExit(child, { signal: signal ?? "SIGTERM" });
    };
    await test({ url, dataDir, botId: bot.id, threadId: bot.activeTaskId, boot });
    expect(readFileSync(logPath, "utf8")).not.toMatch(/ReferenceError|TypeError|store: change listener threw/);
  } finally {
    for (const child of running) await waitForExit(child, { signal: "SIGTERM" });
    await fixture.close();
  }
}

const notChecked = async (url: string, threadId: string) => ((await request(`/api/threads/${threadId}/messages`, {}, url) as { messages: Line[] }).messages)
  .filter((message) => message.kind === "activity" && /Not checked/.test(message.tool?.name ?? ""));
const doneNotices = async (url: string, threadId: string) => ((await request("/api/notifications", {}, url) as { notifications: Array<Record<string, unknown>> }).notifications)
  .filter((entry) => entry.kind === "done" && (entry.threadId ?? entry.thread_id) === threadId);

it("starts with an unfinished check left over, ends it with one line and the held notice, clears the file, and posts nothing more on the next start", () => withFixture(async (f) => {
  const file = join(f.dataDir, "check-work.json");
  const receipt = { botId: f.botId, threadId: f.threadId, answer: "The draft that was being checked.", recoveryId: randomUUID() };
  writeFileSync(file, JSON.stringify([receipt]));
  let stop = await f.boot();
  await expect.poll(async () => (await notChecked(f.url, f.threadId)).length, { timeout: 15_000 }).toBe(1);
  expect((await notChecked(f.url, f.threadId))[0]!.tool!.name).toBe("notice: Not checked: the app restarted");
  await expect.poll(async () => (await doneNotices(f.url, f.threadId)).length, { timeout: 10_000 }).toBe(1);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  await stop();
  writeFileSync(file, JSON.stringify([receipt]));
  stop = await f.boot();
  expect(await notChecked(f.url, f.threadId)).toHaveLength(1);
  expect(await doneNotices(f.url, f.threadId)).toHaveLength(1);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  await stop();
}), 120_000);

it("starts, and posts nothing, when check-work.json is half-written, the wrong shape, or names a bot or conversation that is gone", () => withFixture(async (f) => {
  const file = join(f.dataDir, "check-work.json");
  for (const contents of [
    `[{"botId":"${f.botId}","threadId":"${f.threadId}","ans`,
    JSON.stringify({ botId: f.botId, threadId: f.threadId, answer: "x" }),
    JSON.stringify([{ botId: 5, threadId: f.threadId, answer: "x" }, null, "text"]),
    JSON.stringify([{ botId: "no-such-bot", threadId: f.threadId, answer: "x" }, { botId: f.botId, threadId: "no-such-thread", answer: "x" }]),
  ]) {
    writeFileSync(file, contents);
    const stop = await f.boot();
    expect(await notChecked(f.url, f.threadId), contents).toEqual([]);
    expect(await doneNotices(f.url, f.threadId), contents).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8")), contents).toEqual([]);
    await stop();
  }
}), 180_000);


it.each([false, true])("retires the abandoned checker before dispatch and leaves independent work available (legacy: %s)", (legacy) => withFixture(async (f) => {
  const stop = await f.boot();
  const file = join(f.dataDir, "check-work.json"), plan = join(f.dataDir, "room-plan.json"), gate = join(f.dataDir, "checker-gate");
  const answer = "The synthetic order ledger has balanced totals. ".repeat(12).trim();
  const checker = (await runControlOmb(["new-bot", "--name", "Vera", "--url", f.url]) as { bot: { id: string } }).bot;
  writeFileSync(plan, JSON.stringify({ [f.botId]: { reply: answer }, [checker.id]: { reply: "pass", gateFile: gate, timeoutMs: 90_000 } }));
  await request(`/api/bots/${f.botId}`, { method: "PATCH", body: JSON.stringify({ checkWork: { checker: checker.id } }) }, f.url);
  await runControlOmb(["send", "--bot", f.botId, "--task", f.threadId, "--text", "Read the synthetic order ledger", "--url", f.url]);
  const ledgerFile = join(f.dataDir, "runtime.db");
  const checkerEntry = () => {
    const db = new DatabaseSync(ledgerFile, { readOnly: true });
    try { return db.prepare("SELECT id FROM assignments WHERE assignee_bot_id=? AND parent_id IS NULL AND status='running'").get(checker.id)?.id; }
    finally { db.close(); }
  };
  const prompts = join(f.dataDir, "provider-prompts.jsonl");
  const checkPrompts = () => existsSync(prompts) ? readFileSync(prompts, "utf8").split("\n").filter(line => line.includes("Check it before it reaches them.")) : [];
  await expect.poll(checkPrompts, { timeout: 30_000 }).toHaveLength(1);
  await expect.poll(checkerEntry, { timeout: 30_000 }).toEqual(expect.any(String));
  const rootId = String(checkerEntry());
  await stop("SIGKILL");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const ledger = openRuntimeStore(ledgerFile);
  const root = ledger.get(rootId)!;
  const childId = randomUUID(), ordinaryId = randomUUID(), checkerThread = root.assignee.destination.threadId;
  try {
    if (legacy) {
      const raw = new DatabaseSync(ledgerFile);
      try { raw.prepare("UPDATE assignments SET json=json_remove(json, '$.checkWorkRunId') WHERE id=?").run(rootId); }
      finally { raw.close(); }
      const messages = new DatabaseSync(join(f.dataDir, "messages.db"));
      try {
        const row = messages.prepare("SELECT json FROM messages WHERE thread_id=? AND role='user' AND json_extract(json, '$.automated')=1").get(checkerThread);
        const checkMessage = JSON.parse(String(row!.json));
        const append = messages.prepare("INSERT INTO messages(thread_id,id,at,role,kind,text,json) VALUES(?,?,?,'user','text',?,?)");
        for (const queued of [false, true]) {
          const id = randomUUID(), at = queued ? root.createdAt : checkMessage.at;
          const sibling = { ...checkMessage, id, at, automated: undefined, ...(queued ? { queueId: id } : {}) };
          append.run(checkerThread, id, at, sibling.text, JSON.stringify(sibling));
        }
      } finally { messages.close(); }
      writeFileSync(file, JSON.stringify([{ botId: f.botId, threadId: f.threadId, answer }]));
      ledger.insert({ ...root, id: childId, parentId: rootId, depth: 1, status: "queued", executions: 0, brief: "Synthetic checker child" }, { kind: "enqueued" });
      ledger.insert({ ...root, id: ordinaryId, rootId: ordinaryId, checkWorkRunId: undefined, brief: "Independent synthetic request" }, { kind: "started" });
    }
  } finally { ledger.close(); }
  writeFileSync(gate, "release");
  const finish = await f.boot();
  await expect.poll(async () => (await notChecked(f.url, f.threadId)).length, { timeout: 20_000 }).toBe(1);
  const restored = openRuntimeStore(ledgerFile);
  try {
    expect(restored.get(rootId)).toMatchObject({ status: "failed", outcome: "interrupted", executions: 1, restarts: 0 });
    if (legacy) {
      expect(restored.get(childId)).toMatchObject({ status: "failed", outcome: "interrupted", executions: 0 });
      await expect.poll(() => restored.get(ordinaryId)?.status, { timeout: 20_000 }).toBe("completed");
    } else {
      expect(saved[0]).toMatchObject({ check: { threadId: checkerThread, botId: checker.id }, runId: expect.any(String), ran: true });
      expect(root.checkWorkRunId).toBe(saved[0].runId);
      expect(checkPrompts()).toHaveLength(1);
    }
    const { bots } = await request("/api/bots?messages=0", {}, f.url) as { bots: Array<{ id: string; tasks: Array<{ threadId: string; closedBy?: { botId: string } }> }> };
    const task = bots.find(bot => bot.id === checker.id)?.tasks.find(task => task.threadId === checkerThread);
    expect(task).toBeDefined();
    expect(task?.closedBy?.botId).toBe(legacy ? undefined : checker.id);
  } finally { restored.close(); }
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  expect(await doneNotices(f.url, f.threadId)).toHaveLength(1);
  await finish();
}, true), 120_000);
