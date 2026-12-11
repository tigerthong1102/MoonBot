import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AI_TWIN_PRIVATE_DIR } from "../ai-twin.ts";
import { RoutineManager, type RoutineInput, type RoutineManagerOptions } from "../routines.ts";
import { createTwinRoutines } from "./twin-routines.ts";

it("binds a Twin grant to one bot and refuses scripts, event turns and newly selected computers", () => {
  const dir = mkdtempSync(join(tmpdir(), "startupbot-twin-authority-"));
  try {
    mkdirSync(join(dir, AI_TWIN_PRIVATE_DIR), { mode: 0o700 });
    const now = Date.now();
    const options: RoutineManagerOptions = {
      file: join(dir, "routines.json"), now: () => now, botState: () => "ready",
      createTask: () => null, startTurn: async () => {},
    };
    const manager = new RoutineManager(options);
    const twinId = randomUUID();
    const twin = createTwinRoutines(() => manager, () => ({ id: twinId, revision: 1, paused: false }),
      () => ({ name: "Fixture bot", full: true, model: "fixture" }), dir);
    options.twinDefinitionChanged = twin.definitionChanged;
    const input: RoutineInput = {
      botId: "bot", name: "Fixture", prompt: "Read the fixture.", schedule: { type: "interval", everyMinutes: 30, anchorAt: now },
    };
    const assignment = { job: "Read one fixture.", mode: "each-step" as const };
    for (const patch of [{ script: { code: "return 1;" } }, { botIds: ["second"] }, { computer: "vm" as const }, { useLentComputer: true }]) {
      const row = manager.create({ ...input, ...patch });
      expect(() => twin.inspect({ id: twinId, revision: 1, routine: row.id, updatedAt: row.updatedAt, assignment })).toThrow();
    }

    const routine = manager.create(input);
    const grant = { id: twinId, revision: 1, routine: routine.id, updatedAt: routine.updatedAt, assignment };
    twin.set(grant, twin.inspect(grant).definition);
    expect(() => manager.update(routine.id, { script: { code: "return { state: 1 };" } })).toThrow("AI Twin assignment");
    const run = manager.runNow(routine.id)!;
    expect(twin.refusal(run)).toBeUndefined();
    expect(twin.refusal({ ...run, triggerSource: "webhook" })).toContain("assignment");
    expect(twin.refusal({ ...run, computer: "vm" })).toContain("assignment");
    expect(twin.refusal({ ...run, useLentComputer: true })).toContain("assignment");
    manager.update(routine.id, { computer: "vm" });
    expect(manager.runById(run.id)?.status).toBe("cancelled");
    manager.update(routine.id, { computer: null });
    expect(twin.refusal(run)).toContain("assignment");
    manager.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
