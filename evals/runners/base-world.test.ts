import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BaseWorld } from "./base-world.ts";

class ScriptedLog extends BaseWorld {
  readonly dir = mkdtempSync(join(tmpdir(), "startupbot-eval-"));
  readonly path = join(this.dir, "turns.jsonl");

  override boot() { return this.initBase("http://localhost", this.path, this.dir); }
  override async close() { rmSync(this.dir, { recursive: true, force: true }); }
  protected override async runWorldStep(): Promise<string> { throw new Error("Unexpected step"); }

  waitForTurns(count: number) {
    return this.runStep({ kind: "waitForTurns", bot: "chief", count, timeoutMs: 2_000 }, { sends: [], observations: {} });
  }
}

it("counts only complete turns while polling a growing evidence log", async ({ onTestFinished }) => {
  const world = new ScriptedLog();
  onTestFinished(() => world.close());
  await world.boot();
  writeFileSync(world.path, '{"botId":"chief"}\n{"botId":"chi');
  await expect(world.waitForTurns(1)).resolves.toBe("1 turn(s) recorded");
  await expect(world.snapshot({ sends: [], observations: {} })).rejects.toThrow(SyntaxError);

  const next = world.waitForTurns(2);
  appendFileSync(world.path, 'ef"}\n');
  await expect(next).resolves.toBe("2 turn(s) recorded");
});

it("rejects a malformed completed turn even when enough earlier turns exist", async ({ onTestFinished }) => {
  const world = new ScriptedLog();
  onTestFinished(() => world.close());
  await world.boot();
  writeFileSync(world.path, '{"botId":"chief"}\n{"botId":\n');
  await expect(world.waitForTurns(1)).rejects.toThrow(SyntaxError);
});
