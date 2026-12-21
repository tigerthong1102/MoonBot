// Modified for StartupBot.
import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { waitForExit } from "./testing/cleanup.ts";

type Selection = { instanceId: string; model: string; variant?: string };
type Receipt = { method: string; sessionId?: string; marker?: string; model?: string; variant?: string; configId?: string; value?: string };
const engineId = "custom-model-fixture";
const selection = (model: string, variant?: string): Selection => ({ instanceId: engineId, model, ...(variant ? { variant } : {}) });

it("discovers custom ACP models and preserves independent bot and thread choices through native RPC and restart", async () => {
  const fixture = await launchVerificationServer();
  const { dataDir, url, logPath } = fixture.info;
  const nativeDir = join(dataDir, "custom-acp-models");
  mkdirSync(nativeDir);
  const receipts = (directory = nativeDir): Receipt[] => {
    const path = join(directory, "receipts.jsonl");
    return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
  };
  const evidence: unknown[] = [{ fixture: fixture.info, provider: "synthetic custom ACP, no network" }];
  let restarted: ChildProcess | undefined;
  const api = async (method: string, path: string, body?: unknown, status = 200) => {
    const response = await fetch(`${url}${path}`, {
      method, headers: { "content-type": "application/json", origin: url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000),
    });
    const result = await response.json() as any;
    expect(response.status, `${method} ${path}: ${JSON.stringify(result)}`).toBe(status);
    return result;
  };
  const control = async (...args: string[]) => {
    const result = await runControlOmb([...args, "--url", url]) as any;
    evidence.push({ command: args, result });
    return result;
  };
  const restart = async () => {
    await waitForExit(restarted ?? fixture.child, { signal: "SIGTERM" });
    const log = openSync(logPath, "a", 0o600);
    restarted = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("./index.ts", import.meta.url))], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: verificationServerEnvironment({}, dataDir, Number(new URL(url).port)), stdio: ["ignore", log, log],
    });
    closeSync(log);
    await expect.poll(async () => {
      try { return (await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1_000) })).ok; } catch { return false; }
    }, { timeout: 25_000 }).toBe(true);
  };
  try {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
    const configPath = join(dataDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    const fakeCli = join(nativeDir, "fake-custom-acp-models.mts");
    writeFileSync(fakeCli, readFileSync(new URL("./testing/fake-custom-acp-models.ts", import.meta.url)));
    config.instances[engineId] = { driver: "customAcp", displayName: "Custom model fixture",
      config: { cli: `${JSON.stringify(process.execPath)} --experimental-strip-types ${JSON.stringify(fakeCli)}` },
      environment: { FAKE_CUSTOM_ACP_DIRECTORY: nativeDir } };
    const secondDir = join(nativeDir, "second");
    mkdirSync(secondDir);
    const secondCli = join(secondDir, "cli.mts");
    writeFileSync(secondCli, readFileSync(fakeCli));
    config.instances["other-engine"] = { driver: "customAcp", displayName: "Other fixture",
      config: { cli: `${JSON.stringify(process.execPath)} --experimental-strip-types ${JSON.stringify(secondCli)}` },
      environment: { FAKE_CUSTOM_ACP_DIRECTORY: secondDir } };
    writeFileSync(configPath, JSON.stringify(config));
    await restart();
    const refreshed = await api("POST", `/api/instances/${engineId}/refresh-models`, {});
    const engine = refreshed.instances.find((entry: any) => entry.instanceId === engineId);
    expect(engine.snapshot.state).toBe("available");
    expect(engine.capabilities.modelVariants).toBe(true);
    expect(engine.capabilities.strictModelVariants).toBe(true);
    expect(engine.models.options).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "agent-default" }),
      expect.objectContaining({ id: "glm-5.3", label: "GLM-5.3", variants: expect.arrayContaining([{ id: "max", label: "Max" }]) }),
      expect.objectContaining({ id: "glm-5.3-flash", label: "GLM-5.3-Flash", variants: expect.arrayContaining([{ id: "high", label: "high" }]) }),
    ]));
    expect(receipts().filter((entry) => entry.method === "session/prompt")).toHaveLength(0);
    evidence.push({ discoveredModels: engine.models, capabilities: engine.capabilities });
    const starters = (await api("GET", "/api/bots")).bots;
    for (const starter of starters.filter((bot: any) => bot.chiefOfStaff)) {
      await api("PATCH", `/api/bots/${starter.id}`, { chiefOfStaff: false });
    }
    const a = (await control("new-bot", "--name", "Custom model A")).bot;
    const b = (await control("new-bot", "--name", "Custom model B")).bot;
    const threadA: string = a.activeTaskId ?? a.threadId;
    const threadB: string = b.activeTaskId ?? b.threadId;
    const sibling: string = (await api("POST", `/api/bots/${a.id}/tasks`, { title: "Explicit sibling" }, 201)).task.threadId;
    const chosen = { a: selection("glm-5.3", "max"), b: selection("glm-5.3-flash", "high"), sibling: selection("glm-5.3", "low") };
    const save = (botId: string, threadId: string, value: Selection, updateBotDefault = true) => api("PATCH", `/api/bots/${botId}/tasks/${threadId}`, {
      modelSelection: value, updateBotDefault, requireAvailableModel: true,
    });
    const taskPath = `/api/bots/${a.id}/tasks/${threadA}`;
    const modelPath = `/api/bots/${b.id}/model`;
    await api("PATCH", taskPath, { modelSelection: chosen.a, requireAvailableModel: "variant", updateBotDefault: true });
    await api("PATCH", modelPath, { ...chosen.b, requireAvailableModel: "variant" });
    await save(a.id, sibling, selection("glm-5.3", "session-only"), false);
    await save(a.id, sibling, chosen.sibling, false);
    const assertSelections = async () => {
      const bots = (await api("GET", "/api/bots")).bots;
      const currentA = bots.find((bot: any) => bot.id === a.id);
      const currentB = bots.find((bot: any) => bot.id === b.id);
      expect(currentA.modelSelection).toEqual(chosen.a);
      expect(currentB.modelSelection).toEqual(chosen.b);
      expect(currentA.tasks.find((task: any) => task.threadId === threadA)).toMatchObject({ modelSelection: chosen.a, followsBotModel: true });
      expect(currentA.tasks.find((task: any) => task.threadId === sibling)).toMatchObject({ modelSelection: chosen.sibling, followsBotModel: false });
      expect(currentB.tasks.find((task: any) => task.threadId === threadB)).toMatchObject({ modelSelection: chosen.b, followsBotModel: true });
      evidence.push({ persisted: structuredClone(chosen) });
    };
    const turn = async (botId: string, threadId: string, marker: string, value: Selection, directory = nativeDir) => {
      const before = receipts(directory).length;
      expect((await control("send", "--bot", botId, "--task", threadId, "--text", `${marker} Reply with the fixture selection without tools.`)).success).toBe(true);
      expect((await control("wait", "--bot", botId, "--task", threadId, "--timeout", "30")).status).toBe("settled");
      const captured = receipts(directory).slice(before).filter((entry) => entry.method === "session/prompt" && entry.marker === marker);
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({ model: value.model, variant: value.variant });
      const transcript = await control("messages", "--bot", botId, "--task", threadId, "--limit", "20");
      const reply = transcript.messages.filter((message: any) => message.role === "bot" && message.kind === "text").at(-1);
      expect(reply?.text).toBe(`fixture:${marker}:${value.model}:${value.variant}`);
      const sessionCalls = receipts(directory).filter((entry) => entry.sessionId === captured[0].sessionId);
      if (value.variant) expect(sessionCalls).toEqual(expect.arrayContaining([
        expect.objectContaining({ method: "session/set_config_option", configId: "thinking", value: value.variant }),
      ]));
      return captured[0];
    };
    await assertSelections();
    for (const invalid of [selection("glm-5.3", "high"), selection("glm-5.3", "Max"), selection("glm-5.3"),
      { ...chosen.a, effort: "high" }, selection("missing", "max")]) {
      await api("PATCH", taskPath, { modelSelection: invalid, requireAvailableModel: "variant", updateBotDefault: true }, 400);
      await api("PATCH", modelPath, { ...invalid, requireAvailableModel: "variant" }, 400);
    }
    await api("PATCH", taskPath, { requireAvailableModel: "variant", title: "not applied" }, 400);
    await assertSelections();
    const firstA = await turn(a.id, threadA, "ACP_PICKER_A_1", chosen.a);
    const firstB = await turn(b.id, threadB, "ACP_PICKER_B_1", chosen.b);
    expect(firstA.sessionId).not.toBe(firstB.sessionId);
    await turn(a.id, sibling, "ACP_PICKER_SIBLING_1", chosen.sibling);
    await turn(a.id, threadA, "ACP_PICKER_A_2", chosen.a);
    await assertSelections();
    chosen.a = selection("glm-5.3-flash", "medium");
    await save(a.id, threadA, chosen.a);
    await turn(a.id, threadA, "ACP_PICKER_A_SWITCH", chosen.a);
    await turn(b.id, threadB, "ACP_PICKER_B_UNCHANGED", chosen.b);
    await turn(a.id, sibling, "ACP_PICKER_SIBLING_UNCHANGED", chosen.sibling);
    await assertSelections();
    await restart();
    const cached = (await api("GET", "/api/instances")).instances.find((entry: any) => entry.instanceId === engineId);
    expect(cached.models).toEqual(engine.models);
    expect(cached.capabilities.modelVariants).toBe(true);
    expect(cached.capabilities.strictModelVariants).toBe(true);
    evidence.push({ cachedAfterRestart: cached.models });
    await assertSelections();
    await turn(a.id, threadA, "ACP_PICKER_A_RESTART", chosen.a);
    await turn(b.id, threadB, "ACP_PICKER_B_RESTART", chosen.b);
    await turn(a.id, sibling, "ACP_PICKER_SIBLING_RESTART", chosen.sibling);
    await assertSelections();
    await api("POST", `/api/instances/${engineId}/refresh-models`, {});
    await api("PATCH", taskPath, { modelSelection: chosen.a, requireAvailableModel: "variant", updateBotDefault: true });
    await api("PATCH", modelPath, { ...chosen.b, requireAvailableModel: "variant" });
    const ready = join(nativeDir, "probe-ready");
    const release = join(nativeDir, "probe-release");
    writeFileSync(fakeCli, `
      import { existsSync, writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(ready)}, "ready");
      const deadline = Date.now() + 10000;
      while (!existsSync(${JSON.stringify(release)}) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      if (!existsSync(${JSON.stringify(release)})) process.exit(1);
      console.log("custom-acp-models-fixture 1.0.0");
    `);
    const duringProbe = async (change: () => Promise<void>) => {
      if (existsSync(ready)) unlinkSync(ready);
      if (existsSync(release)) unlinkSync(release);
      const pending = Promise.allSettled([api("PATCH", taskPath, { modelSelection: chosen.sibling, requireAvailableModel: "variant", updateBotDefault: true }, 409)]);
      try {
        await expect.poll(() => existsSync(ready), { timeout: 5000 }).toBe(true);
        await change();
      } finally {
        writeFileSync(release, "release");
        await pending;
      }
      const [result] = await pending;
      if (result.status === "rejected") throw result.reason;
    };
    const currentA = async () => (await api("GET", "/api/bots")).bots.find((bot: any) => bot.id === a.id);
    expect((await currentA()).strictModelVariant).toBe(true);
    await duringProbe(async () => { await save(a.id, threadA, chosen.a); });
    expect((await currentA()).strictModelVariant).not.toBe(true);
    await duringProbe(async () => {
      await save(a.id, threadA, chosen.b, false);
      await save(a.id, threadA, chosen.a, false);
    });
    await assertSelections();
    await duringProbe(async () => { await save(a.id, threadA, chosen.b); });
    expect((await currentA()).modelSelection).toEqual(chosen.b);
    await save(a.id, threadA, chosen.a);
    writeFileSync(fakeCli, "process.exit(1);");
    await api("PATCH", taskPath, { modelSelection: chosen.sibling, requireAvailableModel: "variant", updateBotDefault: true }, 409);
    await api("PATCH", modelPath, { ...chosen.sibling, requireAvailableModel: "variant" }, 409);
    await assertSelections();
    const working = readFileSync(new URL("./testing/fake-custom-acp-models.ts", import.meta.url));
    await api("POST", "/api/instances/other-engine/refresh-models", {});
    writeFileSync(secondCli, "process.exit(1);");
    const offline = (await api("GET", "/api/instances?fresh=1")).instances;
    for (const id of [engineId, "other-engine"]) {
      expect(offline.find((entry: any) => entry.instanceId === id).snapshot.state).toBe("unavailable");
    }
    writeFileSync(fakeCli, working);
    writeFileSync(secondCli, working);
    const other = { ...chosen.b, instanceId: "other-engine" };
    for (const [requested, directory, marker] of [[chosen.b, nativeDir, "ACP_PICKER_RECOVER"], [other, secondDir, "ACP_PICKER_CROSS"]] as const) {
      const ack = await api("PATCH", taskPath, { modelSelection: requested, requireAvailableModel: "variant" });
      expect(ack.task.modelSelection).toEqual(requested);
      await turn(a.id, threadA, marker, requested, directory);
      expect(receipts(directory === nativeDir ? secondDir : nativeDir).some(entry => entry.marker === marker)).toBe(false);
    }
    for (const marker of ["ACP_PICKER_OFFLINE", "ACP_PICKER_OFFLINE_RESTART"]) {
      if (marker.endsWith("_RESTART")) await restart();
      writeFileSync(secondCli, "process.exit(1);");
      await control("send", "--bot", a.id, "--task", threadA, "--text", marker);
      expect((await control("wait", "--bot", a.id, "--task", threadA, "--timeout", "30")).status).toBe("failed");
      expect([...receipts(), ...receipts(secondDir)].some(entry => entry.marker === marker)).toBe(false);
      const after = (await api("GET", "/api/bots")).bots.find((bot: any) => bot.id === a.id);
      expect(after.tasks.find((task: any) => task.threadId === threadA).modelSelection).toEqual(other);
      writeFileSync(secondCli, working);
    }
    await turn(a.id, threadA, "ACP_PICKER_RETRY", other, secondDir);
    await save(a.id, threadA, chosen.a);
    expect((await api("POST", taskPath + "/title", {}, 409)).error).toContain("Rename this conversation manually");
    const legacy = await api("POST", `/api/bots/${a.id}/tasks/${sibling}/title`, {}, 409);
    expect(legacy.error).toBe("No available model can generate a title for this thread.");
    await api("POST", `/api/instances/${engineId}/refresh-models`, {});
    const pinned = await api("PATCH", taskPath, { modelSelection: chosen.a, requireAvailableModel: "variant" });
    expect(pinned.bot.modelSelection).toEqual(chosen.a);
    expect(pinned.bot.strictModelVariant).not.toBe(true);
    expect(pinned.task.strictModelVariant).toBe(true);
    expect(pinned.task).toMatchObject({ modelSelection: chosen.a, followsBotModel: false });
    unlinkSync(join(dataDir, "thread-model-copies-cleared"));
    await restart();
    await api("POST", "/api/instances/other-engine/refresh-models", {});
    const changed = await api("PATCH", `/api/bots/${a.id}/tasks/${sibling}`, {
      modelSelection: other, updateBotDefault: true, requireAvailableModel: "variant",
    });
    expect(changed.bot.modelSelection).toEqual(other);
    expect(changed.task.followsBotModel).toBe(true);
    expect(changed.bot.strictModelVariant).toBe(true);
    expect(changed.task.strictModelVariant).toBe(true);
    await restart();
    const restored = (await api("GET", "/api/bots")).bots.find((bot: any) => bot.id === a.id);
    expect(restored.modelSelection).toEqual(other);
    expect(restored.tasks.find((task: any) => task.threadId === threadA)).toMatchObject({
      modelSelection: chosen.a, followsBotModel: false, strictModelVariant: true,
    });
    await turn(a.id, threadA, "ACP_PICKER_PINNED", chosen.a);
    expect(receipts(secondDir).some(entry => entry.marker === "ACP_PICKER_PINNED")).toBe(false);
    const ordinary = await save(a.id, threadA, chosen.a, false);
    expect(ordinary.task.modelSelection).toEqual(chosen.a);
    expect(ordinary.task.strictModelVariant).not.toBe(true);
  } finally {
    const evidencePath = `${logPath}.custom-acp-models.json`;
    writeFileSync(evidencePath, JSON.stringify({ evidence, receipts: receipts() }, null, 2));
    await waitForExit(restarted, { signal: "SIGTERM" });
    await fixture.close();
    console.info(JSON.stringify({ logPath, evidencePath, fixtureRemoved: !existsSync(dataDir) }));
  }
}, 180_000);
