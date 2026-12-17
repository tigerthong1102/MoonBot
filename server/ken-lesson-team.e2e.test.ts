import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchCloudSendFixture } from "../scripts/testing/cloud-send-fixture.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("keeps two teachers' procedures separate on the same Team Cloud specialist", async () => {
  const fixture = await launchCloudSendFixture({
    onePasswordToken: "ops_fake-procedures",
    team: {
      id: "team-lessons", name: "Acme", env: { OMB_BOT_BOX: "0" },
      engine: `process.env.FAKE_CLAUDE_TOOL_CALLS = "[]";
        process.env.FAKE_CLAUDE_DUMP = process.env.FAKE_CLAUDE_FIXTURE_DIR + "/dump.json";
        process.env.FAKE_CLAUDE_REPLY_FILE = process.env.FAKE_CLAUDE_FIXTURE_DIR + "/reply.txt";`,
    },
  });
  try {
    const team = fixture.team!;
    const owner = (await team.pair({ email: "alice@acme.test", role: "owner" })).token!;
    const member = (await team.pair({ email: "ben@acme.test", role: "member" })).token!;
    await team.as(member, "GET", "/api/bots");
    const features = { skillAuthoring: true, skillsLibrary: true, shareLearnedSkills: "auto", autoRecall: true };
    expect((await team.as(owner, "PATCH", "/api/config", { features })).status).toBe(200);
    const created = await team.as(owner, "POST", "/api/bots", { name: "Shipping", visibility: "everyone", approvalMode: "full" });
    expect(created.status).toBe(201);
    const base = "/api/bots/" + created.body.bot.id;
    const access = async (everyone: string) => {
      expect((await team.as(owner, "PUT", base + "/access", { everyone, people: {} })).status).toBe(200);
    };
    const skills = async () => {
      const result = await team.as(owner, "GET", base + "/skills");
      expect(result.status).toBe(200);
      return result.body.skills.map((skill: { name: string }) => skill.name).sort();
    };
    await access("view");
    const viewSkills = async () => (await team.as(member, "GET", base + "/skills")).status;
    expect(await viewSkills()).toBe(403);
    const before = await skills();
    const dump = join(team.home, "dump.json");
    let turn = 0;
    async function privateChat(person: string) {
      const started = await team.as(person, "POST", base + "/tasks", { title: "Shipping" });
      expect(started.status).toBe(201);
      const threadId = started.body.task.threadId;
      return async (text: string, privateLesson = true) => {
        const reply = "Confirmed " + (++turn);
        writeFileSync(join(team.home, "reply.txt"), reply);
        rmSync(dump, { force: true });
        expect((await team.as(person, "POST", base + "/messages", { threadId, text })).status).toBe(202);
        await expect.poll(async () => {
          if (!existsSync(dump)) return false;
          const result = await team.as(person, "GET", "/api/threads/" + threadId + "/messages?limit=100");
          return result.body.messages.some((row: { role: string; text?: string }) => row.role === "bot" && row.text === reply);
        }, { timeout: 30000, interval: 150 }).toBe(true);
        const { prompt, systemPrompt, mcpConfig, argv } = JSON.parse(readFileSync(dump, "utf8"));
        const servers = Object.keys(mcpConfig?.mcpServers ?? {});
        if (privateLesson) {
          expect(servers).toEqual([]);
          expect(argv).not.toContain("bypassPermissions");
          expect(argv[argv.indexOf("--tools") + 1]).toBe("");
        } else {
          expect(servers).toContain("agents");
        }
        return JSON.stringify({ prompt, systemPrompt });
      };
    }
    const label = "Acme | Shipping";
    const teach = async (send: (text: string) => Promise<string>, step: string) => {
      expect(await send("/learn --teach " + label)).toContain("Confirm the company");
      await send("/learn --step " + step);
      expect(await send("/learn --review")).toContain(step);
      expect(await send("/learn --save")).toContain("app saved");
    };
    const ordinary = await privateChat(owner);
    await ordinary("Which orders are due?", false);
    const first = await privateChat(owner);
    await teach(first, "Hold above 78 kg.");
    expect(await skills()).toEqual(before);
    expect(await viewSkills()).toBe(403);
    await access("chat");
    const second = await privateChat(member);
    const missing = await second("/learn --use " + label);
    expect(missing.includes("78 kg")).toBe(false);
    expect(missing.includes("No verified procedure")).toBe(true);
    await teach(second, "Hold below 24 kg.");
    const check = "Which shipments must I hold?";
    const alice = await first(check);
    expect(alice).toContain("78 kg");
    expect(alice).not.toContain("24 kg");
    await ordinary("Which parcels arrived?", false);
    const ben = await second(check);
    expect(ben).toContain("24 kg");
    expect(ben).not.toContain("78 kg");
    expect(await skills()).toEqual(before);
    await access("edit");
    expect(await viewSkills()).toBe(403);
    const updated = await second(check);
    expect(updated).toContain("24 kg");
    expect(updated).not.toContain("78 kg");
    await ordinary("Check the schedule.", false);
  } finally {
    await fixture.close();
  }
}, hostTimeout(180_000));
