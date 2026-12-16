import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { ownTurnText, recordedRoomTurns } from "./testing/room-handoff-agent.ts";
import { waitForExit } from "./testing/cleanup.ts";

it("keeps reviewed lessons out of a specialist bot's skills even with automatic sharing", async () => {
  const fixture = await launchVerificationServer({}, undefined, undefined, undefined, undefined, { scripted: true });
  try {
    const { url, dataDir } = fixture.info;
    const script = join(dataDir, "room-plan.json");
    const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
    const bot = (await cli("new-bot", "--name", "Ken", "--section", "Operations")).bot;
    const other = (await cli("new-bot", "--name", "Lee", "--section", "Operations")).bot;
    const patch = await fetch(url + "/api/config", {
      method: "PATCH", headers: { origin: url, "content-type": "application/json" },
      body: JSON.stringify({ features: { skillAuthoring: true, skillsLibrary: true, shareLearnedSkills: "auto" } }),
    });
    expect(patch.ok).toBe(true);
    const skills = async (id: string) => {
      const result = await fetch(url + "/api/bots/" + id + "/skills", { headers: { origin: url } });
      expect(result.ok).toBe(true);
      const response = await result.json() as { skills: { name: string }[] };
      return response.skills.map(skill => skill.name).sort();
    };
    const before = await skills(bot.id);
    const otherBefore = await skills(other.id);
    const turns: unknown[] = [];
    const send = async (text: string, thread = bot.activeTaskId) => {
      turns.push({ reply: "Recorded", steps: [] });
      writeFileSync(script, JSON.stringify({ [bot.id]: { turns } }));
      const args = ["--bot", bot.id, "--task", thread];
      await cli("send", ...args, "--text", text);
      expect((await cli("wait", ...args, "--timeout", "25")).status).toBe("settled");
      return ownTurnText(recordedRoomTurns(script).filter(r => r.botId === bot.id).at(-1)?.prompt);
    };
    expect(await send("/learn --teach North studio | packing")).toContain("Confirm the company");
    await send("/learn --step Count boxes.");
    await send("/learn --fix 1 Count sealed cartons.");
    await send("/learn --step Stop on any discrepancy.");
    const preview = await send("/learn --review");
    expect(preview).toContain("dry-run");
    expect(preview).toContain("Count sealed cartons.");
    expect(await skills(bot.id)).toEqual(before);
    expect(await send("/learn --save")).toContain("app saved");
    expect(await send("Check my shipment.")).toContain("Count sealed cartons.");
    expect(await skills(bot.id)).toEqual(before);
    expect(await skills(other.id)).toEqual(otherBefore);
    const response = await fetch(url + "/api/bots/" + bot.id + "/tasks", {
      method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify({ title: "Packing" }),
    });
    expect(response.ok).toBe(true);
    const next = (await response.json() as { task: { threadId: string } }).task.threadId;
    expect(next).not.toBe(bot.activeTaskId);
    expect(await send("Check my shipment.", next)).not.toContain("Count sealed cartons.");
    expect(await send("/learn --use North studio | packing", next)).toContain("Count sealed cartons.");
    await send("/learn --forget North studio | packing");
    expect(await send("Check again.", next)).toContain("No verified procedure");
  } finally {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
  }
}, 120000);
