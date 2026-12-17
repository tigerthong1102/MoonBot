import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { ownTurnText } from "./testing/room-handoff-agent.ts";
import { waitForExit } from "./testing/cleanup.ts";

it("keeps reviewed company procedures out of the default CEO's other tasks, rooms, recall and skills", async ({ onTestFinished }) => {
  const scratch = mkdtempSync(join(tmpdir(), "ken-room-"));
  onTestFinished(() => rmSync(scratch, { recursive: true, force: true }));
  const replyFile = join(scratch, "reply.txt");
  const fixture = await launchVerificationServer({
    FAKE_CLAUDE_VERSION: "2.1.284", FAKE_CLAUDE_TOOL_CALLS: "[]", FAKE_CLAUDE_REPLY_FILE: replyFile,
  });
  try {
    const { url } = fixture.info;
    const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
    const api = async (path: string, body?: unknown, method = body ? "POST" : "GET") => {
      const response = await fetch(url + "/api/" + path, { method, headers: { origin: url, "content-type": "application/json" }, ...(body ? {body: JSON.stringify(body)} : {}) });
      expect(response.ok).toBe(true);
      return response.json() as Promise<any>;
    };
    await api("config", { features: { skillAuthoring: true, skillsLibrary: true, shareLearnedSkills: "auto", autoRecall: true } }, "PATCH");
    const bot = (await api("bots?messages=0")).bots.find((b: any) => b.defaultBot && b.chiefOfStaff);
    const base = "bots/" + bot.id;
    await api(base, { approvalMode: "full", applyToAllThreads: true }, "PATCH");
    const task = async () => (await api(base + "/tasks", { title: "Packing" })).task.threadId;
    const skills = async () => (await api(base + "/skills")).skills.map((s: any) => s.name).sort();
    const before = await skills();
    const send = async (thread: string, text: string, lesson = true, reply?: string) => {
      const args = ["--bot", bot.id, "--task", thread];
      rmSync(fixture.fixtureDumpPath, { force: true });
      writeFileSync(replyFile, reply ?? (lesson ? "Private packing rule acknowledged." : "Public shipping backlog reviewed."));
      await cli("send", ...args, "--text", text);
      expect((await cli("wait", ...args, "--timeout", "25")).status).toBe("settled");
      const { prompt, mcpConfig, argv } = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
      const servers = Object.keys(mcpConfig?.mcpServers ?? {});
      if (lesson) {
        expect(servers).toEqual([]);
        expect(argv).not.toContain("bypassPermissions");
        expect(argv).toContain("--strict-mcp-config");
        expect(argv).not.toContain("--resume");
        expect(argv[argv.indexOf("--tools") + 1]).toBe("");
      } else {
        expect(servers).toContain("agents");
      }
      return prompt;
    };
    async function teach(id: string, name: string, step: string) {
      expect(ownTurnText(await send(id, "/learn --teach " + name))).toContain("Confirm the company");
      await send(id, "/learn --step " + step, true, "Are any parcels exempt?");
      const clarification = ownTurnText(await send(id, "Only sealed cartons."));
      expect(clarification).toContain(name);
      expect(clarification).toContain(step);
      expect(clarification).toContain("Are any parcels exempt?");
      expect(ownTurnText(await send(id, "/learn --review"))).toContain(step);
      expect(ownTurnText(await send(id, "/learn --save"))).toContain("app saved");
    }
    await send(bot.threadId, "How should I weigh a carton?", false);
    await teach(bot.threadId, "North | Packing", "Hold cartons below 73 kg.");
    const south = await task();
    await teach(south, "South | Packing", "Hold cartons above 36 kg.");
    const title = await fetch(url + "/api/" + base + "/tasks/" + south + "/title", {
      method: "POST", headers: { origin: url },
    });
    expect(title.status).toBe(409);
    expect(await title.json()).toMatchObject({ error: expect.stringContaining("background models") });
    await send(south, "Parcel S204 weighs 18 kg.");
    expect(ownTurnText(await send(south, "/learn --show"))).toContain("36 kg");
    await send(south, "Correction for S204, it weighs 27 kg.");
    const followup = JSON.stringify(await send(south, "Check packing and hold cartons."));
    expect(followup).toContain("Parcel S204 weighs 18 kg.");
    expect(followup.match(/Correction for S204, it weighs 27 kg\./g)).toHaveLength(1);
    expect(followup).not.toMatch(/73 kg|--step Hold cartons|--show/);
    const next = await task();
    expect(JSON.stringify(await send(next, "Check packing and hold cartons.", false))).not.toMatch(/73 kg|36 kg|S204/);
    const { bot: helper } = await cli("new-bot", "--name", "Dispatch");
    const { group } = await api("groups", {
      name: "Daily standup", memberIds: [bot.id, helper.id],
      setup: { bulletin: "", defaultResponder: { kind: "member", botId: bot.id } },
    });
    rmSync(fixture.fixtureDumpPath, { force: true });
    await api("groups/" + group.id + "/messages", { text: "What did we review today?" });
    const roomInput = () => {
      try {
        const { prompt, systemPrompt } = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
        return JSON.stringify({ prompt, systemPrompt });
      } catch { return ""; }
    };
    await expect.poll(roomInput, { timeout: 30_000 }).toContain("Reply to the conversation above as");
    await cli("wait", "--bot", bot.id, "--timeout", "30");
    expect(roomInput()).toContain("Public shipping backlog reviewed.");
    expect(roomInput()).not.toMatch(/Private packing rule|73 kg|36 kg/);
    expect(ownTurnText(await send(next, "/learn --use North | Billing"))).not.toContain("73 kg");
    expect(ownTurnText(await send(next, "/learn --use North | Packing"))).toContain("73 kg");
    expect(ownTurnText(await send(next, "Check shipment N705."))).toContain("73 kg");
    expect(JSON.stringify(await send(next, "Which shipment?"))).toContain("N705");
    expect(ownTurnText(await send(next, "/learn --use South | Packing"))).not.toContain("36 kg");
    expect(JSON.stringify(await send(next, "Check again."))).not.toMatch(/73 kg|36 kg|S204|N705/);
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
    await send(next, "Check shipment N706.");
    await send(bot.threadId, "/learn --forget North | Packing");
    const forgotten = await send(next, "Check again.");
    expect(ownTurnText(forgotten)).toContain("No verified procedure");
    expect(JSON.stringify(forgotten)).not.toMatch(/N706|73 kg/);
    expect(ownTurnText(await send(south, "Check again."))).toContain("36 kg");
  } finally {
    await waitForExit(fixture.child, { signal: "SIGTERM" });
  }
}, 150000);
