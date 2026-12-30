// Modified for StartupBot.
// MausBot on a real server in an isolated fixture: a new install's first bot, never deleted or archived, taken off the
// sidebar by its switch, and still holding a Chief's tools once another bot is the Chief. The fake engine holds its turn
// open so this test can start the agents server that turn was handed and call create_bot the way the engine would.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { waitForExit } from "./testing/cleanup.ts";
import { childEnv } from "./testing/omb-env.ts";

type McpServer = { command: string; args: string[]; env: Record<string, string> };
type Answer = { id: number; result?: { content?: Array<{ text: string }>; isError?: boolean }; error?: { code: number; message: string } };

async function callTool(server: McpServer, name: string, args: unknown): Promise<Answer> {
  const child = spawn(server.command, server.args, { env: childEnv(server.env), stdio: ["pipe", "pipe", "inherit"] });
  try {
    return await new Promise<Answer>((resolve, reject) => {
      let buffer = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        const newline = buffer.indexOf("\n");
        if (newline !== -1) resolve(JSON.parse(buffer.slice(0, newline)) as Answer);
      });
      child.on("exit", (code) => reject(new Error(`the agents server exited (${code}) before answering`)));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })}\n`);
    });
  } finally {
    await waitForExit(child, { signal: "SIGTERM" });
  }
}

it("makes StartupBot a new install's first bot, never deleted, hidden by its switch, with a Chief's tools after the Chief moves on", async () => {
  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_MODE: "hang" });
  const api = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${fixture.info.url}${path}`, { method, headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10_000) });
    return { status: response.status, body: await response.json() as any };
  };
  const control = (args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
  const bots = async () => (await api("GET", "/api/bots")).body.bots as any[];
  try {
    const [maus] = await bots();
    // The fixture renames its starter; it is still the new install's MausBot.
    expect(maus).toMatchObject({ name: "Fixture Starter", title: "CEO", color: "chrome", chiefOfStaff: true, defaultBot: {} });
    expect(maus.messages[0].text).toContain("Hi, I’m Ken, your AI CEO at StartupBot. What’s your top priority today?");
    expect(maus.messages.map((message: any) => [message.kind, message.helperIntro])).toEqual([["options", true]]);

    const refused = await api("DELETE", `/api/bots/${maus.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe(`${maus.name} can't be deleted or archived. To take it off the sidebar, choose Hide in its menu, or turn off "Show ${maus.name} in the sidebar" in Settings → General.`);
    expect((await api("PATCH", `/api/bots/${maus.id}`, { hidden: true })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${maus.id}`, { sidebarHidden: true })).status).toBe(200);
    expect((await bots()).find((bot) => bot.id === maus.id)?.sidebarHidden).toBe(true);
    expect((await api("PATCH", `/api/bots/${maus.id}`, { sidebarHidden: false })).status).toBe(200);
    expect((await bots()).find((bot) => bot.id === maus.id)?.sidebarHidden).toBe(false);
    // A hidden MausBot comes back when it is renamed or moved to a department, unless the change itself says hidden.
    const hiddenAfter = async (patch: Record<string, unknown>) => {
      expect((await api("PATCH", `/api/bots/${maus.id}`, { sidebarHidden: true })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${maus.id}`, patch)).status).toBe(200);
      return (await bots()).find((bot) => bot.id === maus.id)?.sidebarHidden;
    };
    expect(await hiddenAfter({ color: "blue" })).toBe(true);
    expect(await hiddenAfter({ name: "Nova" })).toBe(false);
    expect(await hiddenAfter({ section: "C Suite" })).toBe(false);
    expect(await hiddenAfter({ section: "C Suite" })).toBe(true);
    expect(await hiddenAfter({ name: "Nova Two", sidebarHidden: true })).toBe(true);
    expect((await api("PATCH", `/api/bots/${maus.id}`, { name: maus.name, section: null, sidebarHidden: false })).status).toBe(200);

    const { bot: clive } = await control(["new-bot", "--name", "Clive"]);
    expect((await api("PATCH", `/api/bots/${clive.id}`, { sidebarHidden: true })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${clive.id}`, { chiefOfStaff: true })).status).toBe(200);
    expect((await bots()).find((bot) => bot.id === maus.id)).toMatchObject({ title: "", chiefOfStaff: false });

    await control(["send", "--bot", maus.id, "--text", "Stay active."]);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 30_000 }).toBe(true);
    const launched = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { systemPrompt: string; mcpConfig: { mcpServers: Record<string, McpServer> } };
    rmSync(fixture.fixtureDumpPath, { force: true });
    const agents = launched.mcpConfig.mcpServers.agents!;
    expect(agents.env.OMB_CHIEF_OF_STAFF).toBe("1");
    expect(launched.systemPrompt).toContain("You are also this person's built-in helper in StartupBot");
    expect(launched.systemPrompt).toContain("but you are not the Chief");
    const created = await callTool(agents, "create_bot", { name: "Scout", role: "Researcher", instructions: "Find what the person asks for.", mascotBody: "animal-dog-2" });
    expect(created.error).toBeUndefined();
    expect(created.result?.isError, created.result?.content?.[0]?.text).toBeFalsy();
    const after = await bots();
    expect(after.find((bot) => bot.name === "Scout")?.chiefOfStaff).toBeFalsy();
    expect(after.find((bot) => bot.name === "Scout")?.mascotBody).toBe("animal-dog-2");
    expect(after.filter((bot) => bot.chiefOfStaff).map((bot) => bot.id)).toEqual([clive.id]);
    expect(after.filter((bot) => bot.defaultBot).map((bot) => bot.id)).toEqual([maus.id]);
    await control(["interrupt", "--bot", maus.id]);
  } finally {
    await fixture.close();
  }
}, 120_000);

it("lets StartupBot read the unread notifications and mark finished work read, not once sign-in members share the workspace, and gives no other bot the tools", async () => {
  const fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_MODE: "hang" });
  const api = async (path: string) => (await (await fetch(`${fixture.info.url}${path}`, { signal: AbortSignal.timeout(10_000) })).json()) as any;
  const control = (args: string[]) => runControlOmb([...args, "--url", fixture.info.url]) as Promise<any>;
  const launch = async (botId: string) => {
    await control(["send", "--bot", botId, "--text", "Stay active."]);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 30_000 }).toBe(true);
    const dump = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")) as { mcpConfig: { mcpServers: Record<string, McpServer> } };
    rmSync(fixture.fixtureDumpPath, { force: true });
    return dump.mcpConfig.mcpServers.agents!;
  };
  const text = (answer: Answer) => answer.result?.content?.[0]?.text ?? "";
  try {
    const [maus] = (await api("/api/bots")).bots as any[];
    const agents = await launch(maus.id);
    expect(agents.env.OMB_MAUSBOT).toBe("1");

    const unread = await callTool(agents, "list_unread_notifications", {});
    expect(unread.result?.isError, text(unread)).toBeFalsy();
    expect(text(unread)).toContain('"notifications":[');
    const marked = await callTool(agents, "mark_notifications_read", { ids: ["no-such-notification"] });
    expect(marked.result?.isError, text(marked)).toBeFalsy();
    expect(text(marked)).toContain("Marked none read.");
    expect(text(marked)).toContain("no-such-notification: not an unread notification");
    expect((await callTool(agents, "mark_notifications_read", { ids: "all" })).result?.isError).toBe(true);

    // Sign-in members make the workspace shared: the app filters the feed per viewer, which the bot cannot be.
    const shared = await fetch(`${fixture.info.url}/api/config`, { method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ signIn: { admins: ["boss@example.test"], members: ["ada@example.test"] } }), signal: AbortSignal.timeout(10_000) });
    expect(shared.status, await shared.text()).toBe(200);
    const refused = await callTool(agents, "list_unread_notifications", {});
    expect(refused.result?.isError, text(refused)).toBe(true);
    expect(text(refused)).toContain("read in the app");
    expect((await callTool(agents, "mark_notifications_read", { ids: ["no-such-notification"] })).result?.isError).toBe(true);

    const { bot: clive } = await control(["new-bot", "--name", "Clive"]);
    const other = await launch(clive.id);
    expect(other.env.OMB_MAUSBOT).toBe("0");
    expect((await callTool(other, "list_unread_notifications", {})).result?.isError ?? true).toBe(true);
    expect((await callTool(other, "mark_notifications_read", { ids: ["no-such-notification"] })).result?.isError ?? true).toBe(true);
    await control(["interrupt", "--bot", maus.id]);
    await control(["interrupt", "--bot", clive.id]);
  } finally {
    await fixture.close();
  }
}, 180_000);

it("Ken creates 100 dog agents with distinct IDs only after the owner approves the reviewed batch", async () => {
  const home = mkdtempSync(join(tmpdir(), "ken-numbered-"));
  const gate = join(home, "finish");
  const owner = randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({ OMB_TEST_DESKTOP_OWNER_TOKEN: owner, FAKE_CLAUDE_MODE: "slow", FAKE_CLAUDE_SLOW_FINISH_GATE: gate });
  const api = async (path: string, body?: unknown) => {
    const response = await fetch(fixture.info.url + path, { method: body ? "POST" : "GET",
      headers: { origin: fixture.info.url, "content-type": "application/json", "x-openmausbot-desktop-owner": owner },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    expect(response.ok, `${path} ${response.status}`).toBe(true);
    return await response.json() as any;
  };
  try {
    const bots = async () => (await api("/api/bots?messages=0")).bots as Array<{ id: string; threadId: string; name: string; mascotBody?: string; busy?: boolean }>;
    const [ken] = await bots();
    const text = "Tạo 100 AI Agent có hình chó";
    await api(`/api/bots/${ken!.id}/messages`, { threadId: ken!.threadId, text });
    await expect.poll(() => existsSync(fixture.fixtureDumpPath) && readFileSync(fixture.fixtureDumpPath, "utf8").includes(text), { timeout: 30_000 }).toBe(true);
    const { systemPrompt, mcpConfig } = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
    expect(systemPrompt).toContain("animal-dog");
    const plan = await callTool(mcpConfig.mcpServers.agents, "propose_team_setup", {
      reason: text, operations: [{ action: "create", key: "dogs", count: 100,
        fields: { name: "Pup", title: "Reviewer", soul: "Review assigned reports.", mascotBody: "animal-dog", modelWorkload: "routine" } }],
    });
    expect(plan.error).toBeUndefined();
    expect(plan.result?.isError, plan.result?.content?.[0]?.text).toBeFalsy();
    expect(await bots()).toHaveLength(1);
    const thread = `/api/threads/${ken!.threadId}`;
    const card = (await api(thread + "/messages")).messages.find((row: any) => row.card?.teamSetupRequest)?.card;
    expect(card.title).toBe("Apply setup for 100 bots?");
    expect(card.subtitle).toContain("animal-dog");
    const proposed = card.teamSetupRequest.operations as Array<{ botId: string; threadId: string; fields: { name: string; mascotBody: string } }>;
    expect(proposed).toHaveLength(100);
    expect(new Set(proposed.map(op => op.botId)).size).toBe(100);
    expect(new Set(proposed.map(op => op.threadId)).size).toBe(100);
    writeFileSync(gate, "finish");
    await expect.poll(async () => (await bots()).find(bot => bot.id === ken!.id)?.busy, { timeout: 30_000 }).toBe(false);
    const decision = await api(thread + "/respond", { requestId: card.requestId, behavior: "allow" });
    expect(decision.result.state).toBe("applied");
    const after = await bots();
    expect(after).toHaveLength(101);
    for (const [i, op] of proposed.entries()) {
      expect(op.fields).toMatchObject({ name: `Pup ${i + 1}`, mascotBody: "animal-dog" });
      expect(after.find(bot => bot.id === op.botId)).toMatchObject({ threadId: op.threadId, name: op.fields.name, mascotBody: "animal-dog" });
    }
  } finally {
    await fixture.close();
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);

it("Ken proposes individual models from the connected account before creating specialists", async () => {
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE: "hang" });
  const get = async (path: string) => (await fetch(fixture.info.url + path)).json() as Promise<any>;
  try {
    const [ken] = (await get("/api/bots")).bots;
    await runControlOmb(["send", "--bot", ken.id, "--text", "Build a team to review assumptions and format reports.", "--url", fixture.info.url]);
    await expect.poll(() => existsSync(fixture.fixtureDumpPath), { timeout: 30_000 }).toBe(true);
    const { systemPrompt, mcpConfig } = JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8"));
    expect(systemPrompt).toContain("modelWorkload");
    const agents = mcpConfig.mcpServers.agents;
    const plan = await callTool(agents, "propose_team_setup", {
      reason: "Review the assumptions independently, then format the checked report.",
      operations: ["critical", "routine"].map((modelWorkload, index) => ({
        action: "create", key: "role" + index,
        fields: { name: index ? "Formatter" : "Reviewer", title: "Specialist",
          soul: index ? "Format verified reports." : "Check assumptions and evidence.", modelWorkload },
      })),
    });
    expect(plan.error).toBeUndefined();
    expect(plan.result?.isError, plan.result?.content?.[0]?.text).toBeFalsy();
    const { bots } = await get("/api/bots");
    expect(bots).toHaveLength(1);
    const card = bots[0].messages.find((m: any) => m.card?.teamSetupRequest)?.card;
    expect(card?.teamSetupRequest.operations).toHaveLength(2);
    const { instances } = await get("/api/instances");
    const active = instances.find((i: any) => i.instanceId === ken.modelSelection.instanceId);
    const supported = active.models.options.filter((o: any) => !o.needsCliUpdate && !o.orgBlocked);
    for (const {fields} of card.teamSetupRequest.operations) {
      expect(fields.modelSelection.instanceId).toBe(active.instanceId);
      expect(supported.map((o: any) => o.id)).toContain(fields.modelSelection.model);
      expect(fields).not.toHaveProperty("modelWorkload");
    }
    expect(card.teamSetupRequest.operations[1].fields.modelSelection.model).toBe(active.models.default);
  } finally {
    await fixture.close();
  }
}, 90_000);
