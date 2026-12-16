import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { ownTurnText, recordedRoomTurns } from "./testing/room-handoff-agent.ts";
import { waitForExit } from "./testing/cleanup.ts";

it("keeps reviewed company procedures out of the default CEO's other tasks, recall and skills", async () => {
  const fixture = await launchVerificationServer({}, undefined, undefined, undefined, undefined, { scripted: true });
  try {
    const { url, dataDir } = fixture.info;
    const script = join(dataDir, "room-plan.json");
    const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
    const api = async (path: string, body?: unknown, method = body ? "POST" : "GET") => {
      const response = await fetch(url + "/api/" + path, { method, headers: { origin: url, "content-type": "application/json" }, ...(body ? {body: JSON.stringify(body)} : {}) });
      expect(response.ok).toBe(true);
      return response.json() as Promise<any>;
    };
    await api("config", { features: { skillAuthoring: true, skillsLibrary: true, shareLearnedSkills: "auto", autoRecall: true } }, "PATCH");
    const bot = (await api("bots?messages=0")).bots.find((b: any) => b.defaultBot && b.chiefOfStaff);
    const base = "bots/" + bot.id;
    const task = async () => (await api(base + "/tasks", { title: "Packing" })).task.threadId;
    const skills = async () => (await api(base + "/skills")).skills.map((s: any) => s.name).sort();
    const before = await skills();
    writeFileSync(script, JSON.stringify({ [bot.id]: { turns: Array.from({ length: 40 }, () => ({ reply: "Acknowledged" })) } }));
    const send = async (thread: string, text: string) => {
      const args = ["--bot", bot.id, "--task", thread];
      await cli("send", ...args, "--text", text);
      expect((await cli("wait", ...args, "--timeout", "25")).status).toBe("settled");
      return recordedRoomTurns(script).filter(r => r.botId === bot.id).at(-1)?.prompt;
    };
    async function teach(id: string, name: string, step: string) {
      expect(ownTurnText(await send(id, "/learn --teach " + name))).toContain("Confirm the company");
      await send(id, "/learn --step " + step);
      expect(ownTurnText(await send(id, "/learn --review"))).toContain(step);
      expect(ownTurnText(await send(id, "/learn --save"))).toContain("app saved");
    }
    await teach(bot.threadId, "North | Packing", "Hold cartons below 73 kg.");
    const south = await task();
    await teach(south, "South | Packing", "Hold cartons above 36 kg.");
    expect(JSON.stringify(await send(south, "Check packing and hold cartons."))).not.toContain("73 kg");
    const next = await task();
    expect(JSON.stringify(await send(next, "Check packing and hold cartons."))).not.toMatch(/73 kg|36 kg/);
    expect(ownTurnText(await send(next, "/learn --use North | Billing"))).not.toContain("73 kg");
    expect(ownTurnText(await send(next, "/learn --use North | Packing"))).toContain("73 kg");
    expect(ownTurnText(await send(next, "Check this shipment."))).toContain("73 kg");
    expect(ownTurnText(await send(next, "/learn --use South | Packing"))).not.toContain("36 kg");
    expect(ownTurnText(await send(next, "Check again."))).not.toMatch(/73 kg|36 kg/);
    expect(ownTurnText(await send(next, "/learn --use North | Packing"))).toContain("73 kg");
    const folder = (await api(base + "/projects", { name: "Dispatch" })).project.id;
    expect(folder).toBeTruthy();
    const move = (id: string, projectId: string | null) => api(base + "/tasks/" + id, { projectId }, "PATCH");
    const moved = await task();
    await move(moved, folder);
    await teach(moved, "Warehouse | Weighing", "Inspect above 62 kg.");
    await move(moved, null);
    expect(ownTurnText(await send(moved, "/learn --show"))).toContain("62 kg");
    const other = await task();
    expect(ownTurnText(await send(other, "/learn --use Warehouse | Weighing"))).not.toContain("62 kg");
    await move(moved, folder);
    await api(base + "/projects/" + folder, undefined, "DELETE");
    expect(ownTurnText(await send(moved, "Check again."))).toContain("62 kg");
    expect(ownTurnText(await send(moved, "/learn --cancel"))).toContain("Draft closed");
    expect(ownTurnText(await send(moved, "/learn --forget Warehouse | Weighing"))).toContain("removed");
    expect(ownTurnText(await send(moved, "Check again."))).not.toContain("62 kg");
    expect(JSON.stringify(await api("bots?messages=0"))).not.toContain("kenLesson");
    expect(await skills()).toEqual(before);
    await send(bot.threadId, "/learn --forget North | Packing");
    expect(ownTurnText(await send(next, "Check again."))).toContain("No verified procedure");
    expect(ownTurnText(await send(south, "Check again."))).toContain("36 kg");
  } finally {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
  }
}, 150000);
