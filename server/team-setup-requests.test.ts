/* Modified for StartupBot. */ import { describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TeamSetupError, TeamSetupRequestService } from "./team-setup-requests.ts";
import { workBotCreationMode, workBotCreationPermissions, workBotGrantsMatch } from "./work-bot-permissions.ts";
import { closedByStop, resumableCards } from "./host/resumable-cards.ts";
import { botFolder } from "./bot-folder.ts";
import { flushProfileHistory, readHistory } from "./profile-versions.ts";
import { hasTeamAuthority } from "./peer-roster.ts";
import type { BotRecord, OptionCardData } from "./store.ts";
import type { TeamSetupRequest, TeamSetupResult } from "../shared/team-setup.ts";
import type { DirectApply } from "./direct-apply.ts";

function harness(caps?: Record<string, { driverKind: string; agentsMcp: boolean }>, newBotApproval?: () => "ask" | "auto" | "full" | undefined) {
  const bots: BotRecord[] = [];
  const messages: Array<{ id: string; role?: string; text?: string; card?: OptionCardData }> = [];
  const teams = ["", "Work", "Engineering", "Private"];
  const bot = (id: string, overrides: Partial<BotRecord> = {}) => {
    const value: BotRecord = { id, threadId: `${id}-thread`, name: id, title: "", description: "", soul: "", section: "Work",
      notifications: true, color: "blue", unread: false, createdAt: 1, resumeCursors: {}, modelSelection: { instanceId: "claude", model: "sonnet" },
      ...overrides };
    bots.push(value); return value;
  };
  const chief = bot("Clive", { chiefOfStaff: true, managedSections: ["Engineering"] });
  const peer = bot("Ada");
  const apply = vi.fn((request: TeamSetupRequest, _avatar?: Pick<BotRecord, "avatarUrl" | "avatarCrop">, _workMode?: string, _approval?: string): TeamSetupResult => {
    const result: TeamSetupResult = { state: "applied", newTeams: request.newTeams, bots: request.operations.map((op) => {
      const target = bots.find((item) => item.id === op.botId) ?? bot(op.botId);
      Object.assign(target, op.fields);
      return { id: target.id, name: target.name, action: op.action === "create" ? "created" : "updated" };
    }) };
    chief.lastTeamSetupReceipt = { requestId: request.requestId, result }; return result;
  });
  const store = { bots, bot: (id: string) => bots.find((item) => item.id === id), messagesFor: () => messages, activePath: () => messages,
    appendMessage: (_thread: string, input: { card: OptionCardData }) => { const message = { id: `message-${messages.length}`, card: input.card }; messages.push(message); return message; },
    patchMessage: (_thread: string, id: string, patch: { card: OptionCardData }) => { const message = messages.find((item) => item.id === id); if (!message) return null; Object.assign(message, patch); return message; },
    applyTeamSetup: apply,
    patchBot: (id: string, patch: Partial<BotRecord>) => Object.assign(bots.find((item) => item.id === id)!, patch),
  };
  let sourceExists = true;
  const deletionRefusal = vi.fn((_id: string): string | null => null);
  const deleteBot = vi.fn(async (id: string, revalidate: () => void, request?: TeamSetupRequest) => {
    revalidate();
    const refusal = deletionRefusal(id);
    if (refusal) throw new TeamSetupError(refusal, 409);
    const target = bots.find((item) => item.id === id)!;
    if (request) chief.lastTeamSetupReceipt = { requestId: request.requestId, result: { state: "applied", bots: [{ id, name: target.name, action: "deleted" }], newTeams: [] } };
    bots.splice(bots.indexOf(target), 1);
  });
  // null: a Cloud turn its owner did not drive, the one place the owner still confirms team setup on a card.
  const autoApply = vi.fn((): DirectApply | null => null);
  const targetBusy = vi.fn((id: string, _sourceThreadId?: string) => Boolean(store.bot(id)?.busy));
  const validateChange = vi.fn();
  const canPersist = vi.fn((): { ok: true } | { ok: false; status: number; error: string } => ({ ok: true }));
  const service = new TeamSetupRequestService({ store, teams: () => teams, hasTeamAuthority,
    chooseModel: (_id, _thread, kind) => ({instanceId: "claude", model: kind === "critical" ? "opus" : "sonnet"}),
    canPersist, ownsThread: () => sourceExists, targetBusy, deleteBot, deletionRefusal, autoApply, validateChange,
    mcpServerProblem: (name, botId) => {
      const servers: Record<string, { bot?: string }> = { hindsight: {}, linear: {}, "clive-notes": { bot: "Clive" },
        ...Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`server${i}`, {}])) };
      if (!servers[name]) return "no such server";
      return !servers[name].bot || servers[name].bot === botId ? null : "that server belongs to another bot";
    },
    validateModel: (selection, current) => {
      if (!({ claude: ["sonnet", "opus"], codex: ["gpt-fixture"] }[selection.instanceId]?.includes(selection.model))) return "Model is not in the current catalog";
      return current?.approvalMode === "full" && selection.instanceId !== current.modelSelection.instanceId ? "Existing permissions are incompatible" : null;
    },
    ...(caps ? { driverCapabilities: (instanceId: string) => caps[instanceId] } : {}), ...(newBotApproval ? { newBotApproval } : {}),
  });
  const propose = (operations: unknown[], newTeams: string[] = []) => service.propose({ botId: chief.id, threadId: chief.threadId, plan: { reason: "Requested specialist setup", operations, newTeams } });
  const submit = (operations: unknown[], newTeams: string[] = []) => service.submit({ botId: chief.id, threadId: chief.threadId, plan: { reason: "Requested specialist setup", operations, newTeams } });
  const resolve = (requestId: string, behavior = "allow") => service.resolve({ botId: chief.id, threadId: chief.threadId, requestId, behavior });
  return { service, store, chief, peer, bot, teams, propose, submit, resolve, apply, deleteBot, deletionRefusal, messages, autoApply, targetBusy, validateChange, canPersist, removeSource: () => { sourceExists = false; } };
}
const specialist = (key: string, section: string, modelSelection = { instanceId: "claude", model: "sonnet" }) => ({ action: "create", key,
  fields: { name: key, title: "Specialist", soul: "Finish the assigned work.", section, modelSelection } });

describe("reviewed Chief team setup", () => {
  it("classifies each delivered owner message without letting one topic block another", async () => {
    const h = harness();
    h.chief.defaultBot = {};
    const ask = (id: string, topic: string, text: string) => h.service.offerFromChat(h.chief.id, h.chief.threadId, text, "", id,
      () => ({ via: "engine", generateText: async () => JSON.stringify({ name: topic, icon: "tasks" }) }));
    h.messages.push({ id: "vi", role: "user", text: "Cập nhật tin AI mỗi sáng" }, { id: "ja", role: "user", text: "明日の道路状況を毎日確認して" });
    await ask("vi", "Tin tức AI", "Cập nhật tin AI mỗi sáng");
    await ask("vi", "Tin mới", "Cập nhật tin AI mỗi sáng");
    await ask("ja", "道路情報", "明日の道路状況を毎日確認して");
    expect(h.messages.flatMap(row => row.card?.teamSetupRequest?.workBotOffer?.topic ?? [])).toEqual(["Tin tức AI", "道路情報"]);
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("releases the classifier queue after cancellation even when the provider ignores abort", async () => {
    const h = harness();
    h.chief.defaultBot = {};
    h.messages.push({ id: "one", role: "user", text: "First work" }, { id: "two", role: "user", text: "Second work" });
    let finish!: (answer: string) => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const stalled = new Promise<string>(resolve => { finish = resolve; });
    const abort = new AbortController();
    const first = h.service.offerFromChat(h.chief.id, h.chief.threadId, "First work", "", "one", () => ({ via: "engine", generateText: () => { markStarted(); return stalled; } }), abort.signal);
    await started;
    abort.abort();
    await first;
    await h.service.offerFromChat(h.chief.id, h.chief.threadId, "Second work", "", "two", () => ({ via: "engine", generateText: async () => '{"name":"Second work","icon":"tasks"}' }));
    finish('{"name":"First work","icon":"tasks"}');
    await Promise.resolve();
    expect(h.messages.flatMap(row => row.card?.teamSetupRequest?.workBotOffer?.topic ?? [])).toEqual(["Second work"]);
  });

  it("previews a short request without turning it into standing instructions or a bot name", async () => {
    const h = harness();
    h.chief.defaultBot = {};
    const text = "Track inventory weekly";
    h.messages.push({ id: "short", role: "user", text });
    await h.service.offerFromChat(h.chief.id, h.chief.threadId, text, "", "short", () => ({ via: "engine", generateText: async () => JSON.stringify({ name: text, icon: "box" }) }));
    const card = h.messages.find(row => row.card?.teamSetupRequest?.workBotOffer)?.card;
    expect(card?.subtitle).toBe(text);
    const fields = card!.teamSetupRequest!.operations[0]!.fields;
    expect(fields.name).not.toBe(text);
    expect(fields.title).not.toBe(text);
    expect(fields.description).not.toBe(text);
    expect(fields.soul).not.toContain(text);
    expect(fields.soul).toBeTruthy();
    expect(card!.teamSetupRequest!.workBotOffer?.topic).toBe(text);
  });

  it.each([false, true])("keeps distinct short topics and reserves pending names (reverse: %s)", async reverse => {
    const h = harness();
    h.chief.defaultBot = {};
    const first = "Track inventory weekly", second = "Review returns daily";
    h.messages.push({ id: "a", role: "user", text: first }, { id: "b", role: "user", text: second }, { id: "c", role: "user", text: first });
    const prompts: string[] = [];
    const ask = (id: string, text: string) => h.service.offerFromChat(h.chief.id, h.chief.threadId, text, "", id, () => ({ via: "engine", generateText: async prompt => { prompts.push(prompt); return JSON.stringify({ name: text, icon: "tasks" }); } }));
    await ask("a", first);
    await ask("b", second);
    await ask("c", first);
    const offers = h.messages.flatMap(row => row.card?.teamSetupRequest?.workBotOffer ? [row.card.teamSetupRequest.workBotOffer] : []);
    expect(offers).toHaveLength(2);
    expect(offers.map(offer => offer.topic)).toEqual([first, second]);
    const names = h.messages.flatMap(row => row.card?.teamSetupRequest?.workBotOffer ? [row.card.teamSetupRequest.operations[0]!.fields.name] : []);
    expect(new Set(names).size).toBe(2);
    expect(prompts[1]).toContain(first);
    const cards = h.messages.flatMap(row => row.card?.teamSetupRequest?.workBotOffer ? [row.card] : []);
    for (const card of reverse ? cards.reverse() : cards) expect((await h.resolve(card.requestId!))?.result.state).toBe("applied");
  });

  it("does not publish an offer when eligibility changes while the provider is responding", async () => {
    const h = harness();
    h.chief.defaultBot = {};
    h.messages.push({ id: "source", role: "user", text: "Follow the fixture report" });
    let finish!: (answer: string) => void;
    let markStarted!: () => void;
    const started = new Promise<void>(resolve => { markStarted = resolve; });
    const pendingAnswer = new Promise<string>(resolve => { finish = resolve; });
    let allowed = true;
    const pending = h.service.offerFromChat(h.chief.id, h.chief.threadId, "Follow the fixture report", "", "source", () => allowed ? { via: "engine", generateText: () => { markStarted(); return pendingAnswer; } } : null);
    await started;
    allowed = false;
    finish('{"name":"Fixture report","icon":"tasks"}');
    await pending;
    expect(h.messages.some(row => row.card?.teamSetupRequest?.workBotOffer)).toBe(false);
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("redacts input and drops a delayed result after its source is cleared", async () => {
    const h = harness();
    h.chief.defaultBot = {};
    let finish!: (answer: string) => void;
    const answer = new Promise<string>(resolve => { finish = resolve; });
    const secret = "sk-test-" + "a".repeat(32);
    h.messages.push({ id: "source", role: "user", text: "每日审核 " + secret });
    const generateText = vi.fn(async (prompt: string) => {
      expect(prompt).not.toContain(secret);
      return answer;
    });
    const ask = () => h.service.offerFromChat(h.chief.id, h.chief.threadId, "每日审核 " + secret, "", "source",
      () => ({ via: "engine", generateText }));
    const pending = ask();
    await ask();
    expect(generateText).toHaveBeenCalledTimes(1);
    h.messages.length = 0;
    finish('{"name":"每日审核","icon":"tasks"}');
    await pending;
    expect(h.messages).toHaveLength(0);
  });

  it("redacts secrets in a work offer preview", async () => {
    const h = harness();
    h.chief.defaultBot = {};
    const secret = "sk-test-" + "a".repeat(32), text = `Monitor inventory ${secret}`;
    h.messages.push({ id: "source", role: "user", text });
    await h.service.offerFromChat(h.chief.id, h.chief.threadId, text, "", "source", () => ({ via: "engine", generateText: async () => '{"name":"Inventory","icon":"box"}' }));
    const card = h.messages.find(row => row.card?.teamSetupRequest?.workBotOffer)?.card;
    expect(card?.subtitle).toBeTruthy();
    expect(card?.subtitle).not.toContain(secret);
  });

  it.each(["allow", "deny"])("keeps a suggested work bot pending on Full access until %s", async behavior => {
    const h = harness();
    h.autoApply.mockReturnValue("full-access");
    const makeOffer = () => h.service.proposeWorkBot({
      botId: h.chief.id, threadId: h.chief.threadId,
      plan: { reason: "Inventory", operations: [specialist("Inventory", "Work")] },
    }, { icon: "box", topic: "Inventory" });
    const offer = makeOffer();
    expect(offer.state).toBe("pending");
    if (offer.state !== "pending") throw Error("missing consent card");
    const card = h.messages[0]?.card;
    expect(card?.options[1]).toBe("Cancel");
    expect(closedByStop(card)).toBeNull();
    expect(resumableCards({ activePath: () => [{ id: "offer", at: 1, role: "bot", kind: "options", card }] } as Parameters<typeof resumableCards>[0], h.chief.threadId, 0)).toEqual([]);
    expect(makeOffer().state).toBe("skipped");
    expect(h.apply).not.toHaveBeenCalled();
    expect((await h.resolve(offer.requestId, behavior))?.result.state).toBe(behavior === "allow" ? "applied" : "denied");
    expect((await h.resolve(offer.requestId))?.duplicate).toBe(true);
    expect(makeOffer().state).toBe("skipped");
    expect(h.apply).toHaveBeenCalledTimes(behavior === "allow" ? 1 : 0);
  });

  it("applies a reviewed setup with the saved New bot level for the bots it creates", async () => {
    const h = harness(undefined, () => "auto");
    const request = h.propose([specialist("Analyst", "Engineering")]);
    expect((await h.resolve(request.requestId))?.result.state).toBe("applied");
    expect(h.apply).toHaveBeenCalledWith(expect.objectContaining({ requestId: request.requestId }), undefined, undefined, "auto");
  });

  it("reviews promotion in an authorized team without changing anything on denial", async () => {
    const h = harness(); h.peer.section = "Engineering";
    const before = structuredClone(h.store.bots);
    const request = h.propose([{ action: "update", botId: h.peer.id, fields: { chiefOfStaff: true } }]);
    expect(request.detail).toContain("Chief of Staff: No → Yes");
    expect(request.detail).toContain("May coordinate and configure bots in this department");
    expect(h.store.bots).toEqual(before);
    expect((await h.resolve(request.requestId, "deny"))?.result.state).toBe("denied");
    expect(h.store.bots).toEqual(before);
  });
  it("warns what an engine switch gains and loses beyond the label", () => {
    const h = harness({
      claude: { driverKind: "claudeAgent", agentsMcp: true },
      codex: { driverKind: "codex", agentsMcp: false },
    });
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { modelSelection: { instanceId: "codex", model: "gpt-fixture" } } }]);
    expect(card.detail).toContain("Default AI and model");
    expect(card.detail).toContain("Loses peer coordination and every team tool");
    expect(card.detail).toContain("coordinate_bots");
    expect(card.detail).toContain("Loses approval levels: edits.");
    expect(card.detail).toContain("Gains approval levels: custom.");
  });
  it("renders nothing extra for a model-only change on the same engine", () => {
    const h = harness({ claude: { driverKind: "claudeAgent", agentsMcp: true } });
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { modelSelection: { instanceId: "claude", model: "opus" } } }]);
    expect(card.detail).toContain("Default AI and model");
    expect(card.detail).not.toContain("peer coordination");
    expect(card.detail).not.toContain("approval levels");
  });
  it("explains at proposal time that a team listed as new already exists, instead of the stale-card message", async () => {
    const h = harness();
    const before = h.messages.length;
    expect(() => h.propose([specialist("Mira", "Private")], ["Private"]))
      .toThrow(/^Team "Private" already exists, so it can't be a new team\. That is the Private department, which Clive is not in charge of\. .*Nothing was proposed\.$/);
    expect(() => h.propose([specialist("Mira", "Engineering")], ["Engineering"]))
      .toThrow(/^Team "Engineering" already exists, so it can't be a new team\. Leave it out of newTeams and use it as an existing team\. Nothing was proposed\.$/);
    await expect(h.submit([specialist("Mira", "Private")], ["Private"])).rejects.toThrow(/already exists/);
    expect(h.messages.length).toBe(before);
  });
  it("creates a Chief in a new team and permits explicit replacement regardless of operation order", async () => {
    const h = harness();
    const next = specialist("Mira", "Research");
    const card = h.propose([{ ...next, fields: { ...next.fields, chiefOfStaff: true } }], ["Research"]);
    expect((await h.resolve(card.requestId))?.result.state).toBe("applied");
    expect(h.store.bots.find(bot => bot.name === "Mira")).toMatchObject({ chiefOfStaff: true, section: "Research" });
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { chiefOfStaff: true } }])).toThrow(/one Chief/);
    const replace = h.propose([
      { action: "update", botId: h.peer.id, fields: { chiefOfStaff: true } },
      { action: "update", botId: h.chief.id, fields: { chiefOfStaff: false } },
    ]);
    expect(replace.detail).toContain("Access to additional departments is removed");
    expect((await h.resolve(replace.requestId))?.result.state).toBe("applied");
    expect(h.chief.chiefOfStaff).toBe(false);
    expect(h.peer.chiefOfStaff).toBe(true);
    expect((await h.resolve(replace.requestId))?.duplicate).toBe(true);
  });
  it.each(["conflict", "scope", "busy", "revision"])("cancels promotion after a %s change without partial mutation", async change => {
    const h = harness(); h.peer.section = "Engineering";
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { chiefOfStaff: true } }]);
    if (change === "conflict") h.bot("New Chief", { section: "Engineering", chiefOfStaff: true });
    if (change === "scope") h.chief.managedSections = [];
    if (change === "busy") h.peer.busy = true;
    if (change === "revision") h.peer.chiefOfStaff = true;
    const before = structuredClone(h.store.bots);
    expect((await h.resolve(card.requestId))?.result.state).toBe("cancelled");
    expect(h.store.bots).toEqual(before);
    expect(h.apply).not.toHaveBeenCalled();
  });
  it("rejects malformed leadership and promotion outside the team", () => {
    const h = harness();
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { chiefOfStaff: "true" } }])).toThrow();
    h.peer.section = "Private";
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { chiefOfStaff: true } }])).toThrow(/Private department, which Clive is not in charge of/);
    h.peer.section = "Engineering";
    h.chief.chiefOfStaff = false;
    expect(() => h.propose([{ action: "update", botId: h.chief.id, fields: { chiefOfStaff: true } }])).toThrow(/Only an active Chief/);
    expect(h.messages).toHaveLength(0);
  });
  it("does not advertise new team access for a Chief being demoted in the same plan", () => {
    const h = harness();
    const card = h.propose([specialist("Mira", "Research"), { action: "update", botId: h.chief.id, fields: { chiefOfStaff: false } }], ["Research"]);
    expect(card.detail).toContain('Create departments: "Research"');
    expect(card.detail).not.toContain("Authorize @Clive");
  });
  it("shows what stays owner-owned after creation on create cards, and keeps update cards lean", () => {
    const h = harness();
    const create = h.propose([specialist("Mira", "Work")]);
    expect(create.detail).toContain("New bots stay owner-owned after creation: the same connected apps as @Clive, the workspace's default access level, a private workspace by default, a randomly selected mascot.");
    expect(create.detail).toContain("Existing execution permissions are unchanged.");
    const update = h.propose([{ action: "update", botId: h.peer.id, fields: { title: "Research lead" } }]);
    expect(update.detail).not.toContain("owner-owned");
    expect(update.detail).toContain("Existing execution permissions are unchanged.");
  });
  it("accepts a working folder on create only, with the profile path's exact validation copy", () => {
    const h = harness();
    const mira = specialist("Mira", "Work");
    const folder = mkdtempSync(join(tmpdir(), "omb-team-cwd-"));
    const withFolder = h.propose([{ ...mira, fields: { ...mira.fields, cwd: folder } }]);
    expect(withFolder.detail).toContain(`Working folder: "${folder}"`);
    expect(() => h.propose([{ ...mira, fields: { ...mira.fields, cwd: "relative/path" } }]))
      .toThrow("working folder must be an absolute path");
    expect(() => h.propose([{ ...mira, fields: { ...mira.fields, cwd: join(folder, "missing") } }]))
      .toThrow(`that folder doesn't exist: ${join(folder, "missing")}`);
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { cwd: folder } }]))
      .toThrow("A working folder can only be chosen when creating a bot; propose_profile changes it later");
  });
  it("carries a model variant through the plan instead of dropping it", () => {
    const h = harness();
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { modelSelection: { instanceId: "claude", model: "sonnet", variant: "stable" } } }]);
    expect(card.detail).toContain("Default AI and model:");
    expect(card.detail).toContain("claude/sonnet (no variant) → claude/sonnet (variant stable)");
  });
  it("coalesces each bot's fields into one review and applies once with a durable receipt", async () => {
    const h = harness();
    const request = h.propose([
      { action: "update", botId: h.peer.id, fields: { title: "Research lead" } },
      { action: "update", botId: h.peer.id, fields: { soul: "Verify sources.", modelSelection: { instanceId: "codex", model: "gpt-fixture" } } },
    ]);
    expect(h.messages).toHaveLength(1);
    expect(request.title).toBe("Apply setup for 1 bot?");
    expect(h.messages[0].card?.teamSetupRequest?.operations).toHaveLength(1);
    expect(request.detail).toContain("Every existing thread keeps its current model and permissions");
    expect(h.peer.title).toBe("");
    expect((await h.resolve(request.requestId))?.result.state).toBe("applied");
    expect(h.peer).toMatchObject({ title: "Research lead", soul: "Verify sources.", modelSelection: { instanceId: "codex", model: "gpt-fixture" } });
    expect((await h.resolve(request.requestId))?.duplicate).toBe(true);
    expect(h.apply).toHaveBeenCalledTimes(1);
  });
  it("reviews Research, Engineering and Growth with multiple providers and explicit new-team access", async () => {
    const h = harness();
    const request = h.propose([specialist("Mira", "Research"), specialist("Patch", "Engineering", { instanceId: "codex", model: "gpt-fixture" }), specialist("Quill", "Growth")], ["Research", "Growth"]);
    expect(request.detail).toContain('Create departments: "Research", "Growth"');
    expect(request.detail).toContain("Authorize @Clive");
    expect(h.store.bots).toHaveLength(2);
    expect((await h.resolve(request.requestId))?.result.bots).toHaveLength(3);
  });
  it("denial leaves all bots and scopes unchanged and closes the card", async () => {
    const h = harness(); const before = structuredClone(h.store.bots);
    const request = h.propose([specialist("Mira", "Research")], ["Research"]);
    expect((await h.resolve(request.requestId, "deny"))?.result.state).toBe("denied");
    expect(h.store.bots).toEqual(before); expect(h.apply).not.toHaveBeenCalled();
    expect((await h.resolve(request.requestId))?.result.state).toBe("denied");
  });
  it.each(["approvalMode", "autoApprove", "managedSections", "peers", "composio", "cwd"])("rejects injected %s with no card", (field) => {
    const h = harness();
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { [field]: true } }])).toThrow();
    expect(h.messages).toHaveLength(0);
  });
  it("gives a bot more than 20 MCP servers, up to as many as the install holds", () => {
    const h = harness();
    const names = (count: number) => Array.from({ length: count }, (_, i) => `server${i}`);
    expect(h.propose([{ action: "update", botId: h.peer.id, fields: { mcpServers: names(30) } }]).requestId).toBeTruthy();
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { mcpServers: names(101) } }])).toThrow(/Select at most 100 MCP servers\./);
  });
  it("names where an unknown key is and what that level takes", () => {
    const h = harness();
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { model: "gpt" } }]))
      .toThrow(/^operations\.0\.fields: Unrecognized key: "model"\. It takes modelWorkload, chiefOfStaff, mascotBody, name, title, description, soul, soulAppend, cwd, section, modelSelection, mcpServers\.$/);
    expect(() => h.service.propose({ botId: h.chief.id, threadId: h.chief.threadId, plan: { reason: "Requested", operations: [{ action: "update", botId: h.peer.id, fields: { title: "Lead" } }], teams: [] } }))
      .toThrow(/^Unrecognized key: "teams"\. It takes reason, newTeams, operations\.$/);
  });
  it("names where a wrong action or a missing fields object is, for a model shown a shortened schema", () => {
    const h = harness();
    expect(() => h.propose([{ kind: "move", botId: h.peer.id, team: "Engineering" }]))
      .toThrow(/^operations\.0\.action: .+\. It takes action, key and optional count \(create\) or botId \(update\), fields\.$/);
    expect(() => h.propose([{ action: "update", botId: h.peer.id }]))
      .toThrow(/^operations\.0\.fields: .+\. It takes modelWorkload, chiefOfStaff, mascotBody, name, title, description, soul, soulAppend, cwd, section, modelSelection, mcpServers\.$/);
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { modelSelection: { instanceId: "codex" } } }]))
      .toThrow(/^operations\.0\.fields\.modelSelection\.model: .+\. It takes instanceId, model, effort, variant\.$/);
    expect(() => h.service.propose({ botId: h.chief.id, threadId: h.chief.threadId, plan: { operations: [{ action: "update", botId: h.peer.id, fields: { title: "Lead" } }] } }))
      .toThrow(/^reason: .+\. It takes reason, newTeams, operations\.$/);
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { section: "x".repeat(61) } }])).toThrow(/^operations\.0\.fields\.section: [^.]+$/);
  });
  it("rejects unknown models, foreign teams, missing specialists and duplicate names", () => {
    const h = harness();
    expect(() => h.propose([specialist("Mira", "Engineering", { instanceId: "codex", model: "made-up" })])).toThrow(/catalog/);
    expect(() => h.propose([specialist("Mira", "Private")])).toThrow(/Private department, which Clive is not in charge of/);
    expect(() => h.propose([specialist("Mira", "Private")], ["Private"])).toThrow(/exists/);
    expect(() => h.propose([specialist("Mira", "Engineering")], ["Growth"])).toThrow(/needs a specialist/);
    expect(() => h.propose([specialist("Ada", "Work")])).toThrow(/already exists/);
    expect(h.apply).not.toHaveBeenCalled();
  });
  it.each(["target", "chief", "team", "scope", "busy", "source"])("cancels a %s change while the review was open, without any batch mutation", async (change) => {
    const h = harness();
    const request = h.propose([{ action: "update", botId: h.peer.id, fields: { title: "Researcher", section: "Engineering" } }, specialist("Mira", "Research")], ["Research"]);
    if (change === "target") h.peer.title = "newer user edit";
    if (change === "chief") h.chief.chiefOfStaff = false;
    if (change === "team") h.teams.push("Research");
    if (change === "scope") h.chief.managedSections = [];
    if (change === "busy") h.peer.busy = true;
    if (change === "source") h.removeSource();
    const before = structuredClone(h.store.bots);
    expect((await h.resolve(request.requestId))?.result.state).toBe("cancelled");
    expect(h.store.bots).toEqual(before); expect(h.apply).not.toHaveBeenCalled();
    expect(h.messages[0].card?.expired).toBe(true);
    expect(h.messages[0].card?.options).toEqual([]);
    expect(h.messages[0].card?.answered).toBeUndefined();
    expect(h.messages[0].card?.held).toBeTruthy();
  });
  it("applies a one-field plan despite unrelated drift on the target and the Chief", async () => {
    const h = harness();
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { modelSelection: { instanceId: "codex", model: "gpt-fixture" } } }]);
    h.peer.soul = "newer user edit";
    h.peer.description = "also newer";
    h.chief.title = "Renamed meanwhile";
    expect((await h.resolve(card.requestId))?.result.state).toBe("applied");
    expect(h.peer.modelSelection).toEqual({ instanceId: "codex", model: "gpt-fixture" });
    expect(h.peer.soul).toBe("newer user edit");
    expect(h.chief.title).toBe("Renamed meanwhile");
  });
  it("still cancels when a field the plan touches drifts, on the target and on the Chief", async () => {
    const h = harness();
    const target = h.propose([{ action: "update", botId: h.peer.id, fields: { modelSelection: { instanceId: "codex", model: "gpt-fixture" } } }]);
    h.peer.modelSelection = { instanceId: "claude", model: "opus" };
    expect((await h.resolve(target.requestId))?.result).toMatchObject({ state: "cancelled", error: "@Ada changed. This setup was cancelled; review a new proposal." });
    const chief = h.propose([{ action: "update", botId: h.chief.id, fields: { title: "Chief of Staff" } }]);
    h.chief.title = "Owner renamed the Chief";
    expect((await h.resolve(chief.requestId))?.result).toMatchObject({ state: "cancelled", error: "The Chief's settings changed. This setup was cancelled; review a new proposal." });
    expect(h.apply).not.toHaveBeenCalled();
  });
  it("keeps a plan that never touches the Chief valid across the Chief's own drift", async () => {
    const h = harness();
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { title: "Researcher" } }]);
    h.chief.soul = "Chief drifted elsewhere";
    h.chief.modelSelection = { instanceId: "codex", model: "gpt-fixture" };
    expect((await h.resolve(card.requestId))?.result.state).toBe("applied");
    expect(h.peer.title).toBe("Researcher");
  });
  it("cancels when the section a card displayed moves, even though the plan did not change it", async () => {
    const h = harness();
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { title: "Researcher" } }]);
    h.peer.section = "Engineering";
    expect((await h.resolve(card.requestId))?.result).toMatchObject({ state: "cancelled", error: "@Ada changed. This setup was cancelled; review a new proposal." });
    expect(h.apply).not.toHaveBeenCalled();
  });
  it("preserves existing elevated permissions", () => {
    const h = harness(); h.peer.approvalMode = "full";
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { modelSelection: { instanceId: "codex", model: "gpt-fixture" } } }])).toThrow(/incompatible/);
  });
  it("routes separately confirmed deletion through lifecycle guards once and never permits self-deletion", async () => {
    const h = harness();
    expect(() => h.service.proposeDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.chief.id, reason: "remove" })).toThrow(/authorized/);
    const request = h.service.proposeDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.peer.id, reason: "User asked to remove Ada" });
    expect(request.detail).toContain("Permanently removes this bot");
    expect(h.deleteBot).not.toHaveBeenCalled();
    expect((await h.resolve(request.requestId))?.result.bots).toEqual([{ id: h.peer.id, name: "Ada", action: "deleted" }]);
    await h.resolve(request.requestId); expect(h.deleteBot).toHaveBeenCalledTimes(1);
  });
  it("reports storage failure without claiming application", async () => {
    const h = harness(); h.apply.mockImplementation(() => { throw new Error("fixture disk full"); });
    const request = h.propose([specialist("Mira", "Work")]);
    expect((await h.resolve(request.requestId))?.result).toMatchObject({ state: "failed", bots: [], error: "fixture disk full" });
    expect(h.store.bots).toHaveLength(2);
  });
  it("enforces the persisted 60-character team and 100-grant boundaries", async () => {
    const h = harness(); const name = "T".repeat(60);
    expect(() => h.propose([specialist("Mira", name + "x")], [name + "x"])).toThrow();
    h.chief.managedSections = Array.from({ length: 99 }, (_, i) => `Team ${i}`);
    const card = h.propose([specialist("Mira", name)], [name]);
    expect((await h.resolve(card.requestId))?.result.state).toBe("applied");
    h.chief.managedSections.push("Last allowed team");
    expect(() => h.propose([specialist("Patch", "One too many")], ["One too many"])).toThrow(/100 additional/);
  });
  it("does not apply or resurrect a review closed by Stop", async () => {
    const h = harness(); const card = h.propose([specialist("Mira", "Work")]);
    Object.assign(h.messages[0].card!, { answered: "unavailable", dismissed: true });
    expect(await h.resolve(card.requestId)).toMatchObject({ result: { state: "cancelled" }, duplicate: true });
    expect(h.apply).not.toHaveBeenCalled();
  });
  it("puts a setup's change to a bot's instructions in that bot's history, where its Changes list can undo it", async () => {
    const h = harness();
    mkdirSync(botFolder(h.peer.id), { recursive: true });
    const request = h.propose([{ action: "update", botId: h.peer.id, fields: { soul: "Verify sources." } }]);
    expect((await h.resolve(request.requestId))?.result.state).toBe("applied");
    await flushProfileHistory(h.peer.id);
    expect(readHistory(h.peer.id).find((row) => row.field === "soul")).toMatchObject({ actor: "bot", via: "team-setup", before: "", after: "Verify sources.", canRestore: true });
  });

  it("renders a soul-only update as a SOUL.md line diff, not a JSON blob", () => {
    const h = harness(); h.peer.soul = "Verify sources.\nCheck citations.";
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { soul: "Verify sources.\nCheck citations and dates." } }]);
    expect(card.detail).toContain("SOUL.md (");
    expect(card.detail).toContain(" Verify sources.");
    expect(card.detail).toContain("-Check citations.");
    expect(card.detail).toContain("+Check citations and dates.");
    expect(card.detail).not.toContain('"soul":');
  });
  it("labels team-setup field changes with before and after like the profile card", () => {
    const h = harness(); h.peer.title = "Researcher";
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: {
      title: "Research lead", section: "Engineering", modelSelection: { instanceId: "codex", model: "gpt-fixture" },
    } }]);
    expect(card.detail).toContain('Title: "Researcher" → "Research lead"');
    expect(card.detail).toContain('Department: "Work" → "Engineering"');
    expect(card.detail).toContain("Default AI and model: claude/sonnet (no variant) → codex/gpt-fixture (no variant)");
  });
  it("shows the model variant on the current selection and its absence on the proposed one", () => {
    const h = harness();
    h.peer.modelSelection = { instanceId: "claude", model: "sonnet", variant: "high" };
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: {
      modelSelection: { instanceId: "codex", model: "gpt-fixture" },
    } }]);
    expect(card.detail).toContain("Default AI and model: claude/sonnet (variant high) → codex/gpt-fixture (no variant)");
  });

  it("switches the model of 40 existing bots in one setup, while still reviewing at most eight new bots", async () => {
    const h = harness();
    const team = Array.from({ length: 39 }, (_, index) => h.bot(`Worker${index}`));
    const switchModel = (bot: BotRecord) => ({ action: "update", botId: bot.id, fields: { modelSelection: { instanceId: "claude", model: "opus" } } });
    const card = h.propose([h.peer, ...team].map(switchModel));
    expect(card.title).toBe("Apply setup for 40 bots?");
    expect((await h.resolve(card.requestId))?.result.state).toBe("applied");
    expect([h.peer, ...team].every((bot) => bot.modelSelection.model === "opus")).toBe(true);
    expect(() => h.propose([h.peer, ...team, h.bot("Extra")].map(switchModel))).toThrow(/at most 40 bots/);
    expect(() => h.propose(Array.from({ length: 9 }, (_, index) => specialist(`New${index}`, "Work")))).toThrow(/at most 8 new bots/);
  });

  it("adds a rule to the end of each bot's instructions without restating them, with a diff and one Undo", async () => {
    const h = harness(); h.autoApply.mockReturnValue("level");
    h.peer.soul = "Verify sources.\n"; const blank = h.bot("Blank");
    const add = (bot: BotRecord) => ({ action: "update", botId: bot.id, fields: { soulAppend: "Reply in English." } });
    const preview = h.propose([add(h.peer), add(blank)]);
    expect(preview.detail).toContain(" Verify sources.");
    expect(preview.detail).toContain("+Reply in English.");
    const response = await h.submit([add(h.peer), add(blank)]);
    expect(response).toMatchObject({ state: "applied", applied: true });
    expect(h.peer.soul).toBe("Verify sources.\n\nReply in English.");
    expect(blank.soul).toBe("Reply in English.");
    const twice = h.propose([{ action: "update", botId: blank.id, fields: { soulAppend: "Be brief." } }, { action: "update", botId: blank.id, fields: { soulAppend: "Cite sources." } }]);
    expect(twice.detail).toContain("+Be brief.");
    expect(twice.detail).toContain("+Cite sources.");
    expect(await h.service.undo({ botId: h.chief.id, threadId: h.chief.threadId, requestId: response.requestId })).toMatchObject({ state: "undone" });
    expect(h.peer.soul).toBe("Verify sources.\n");
    expect(blank.soul).toBe("");
  });

  it("refuses an added rule on a new bot, beside replacement instructions, or where re-saving would redact existing text", () => {
    const h = harness();
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { soul: "New.", soulAppend: "More." } }])).toThrow(/either soul or soulAppend/);
    expect(() => h.propose([{ ...specialist("Mira", "Work"), fields: { ...specialist("Mira", "Work").fields, soul: undefined, soulAppend: "More." } }])).toThrow(/soulAppend only adds to an existing bot/);
    const outsider = h.bot("Outsider", { section: "Private", soul: `Use key sk-${"b".repeat(24)} for the API.` });
    expect(() => h.propose([{ action: "update", botId: outsider.id, fields: { soulAppend: "More." } }])).toThrow(/Private/);
    h.peer.soul = `Use key sk-${"a".repeat(24)} for the API.`;
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { soulAppend: "More." } }])).toThrow(/credential-like text/);
    // Clean on its own, but the added rule completes a pattern that reaches back into the existing text.
    h.peer.soul = "Paste keys after -----BEGIN RSA PRIVATE KEY----- and keep them out of chat.";
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { soulAppend: "Stop at -----END RSA PRIVATE KEY-----." } }])).toThrow(/credential-like text/);
  });
});

describe("team setup that applies on its own", () => {
  it("applies authorized leadership under Full Access with an explicit receipt", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access"); h.peer.section = "Engineering";
    const response = await h.submit([{ action: "update", botId: h.peer.id, fields: { chiefOfStaff: true } }]);
    expect(response).toMatchObject({ applied: true, state: "applied" });
    expect(response.detail).toContain("Chief of Staff: No → Yes");
    expect(h.peer.chiefOfStaff).toBe(true);
    expect(h.peer.managedSections).toBeUndefined();
  });
  it("creates and updates immediately with one settled receipt and an explicit result", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    const append = vi.spyOn(h.store, "appendMessage");
    const response = await h.submit([specialist("Mira", "Research"), { action: "update", botId: h.peer.id, fields: { title: "Research lead" } }], ["Research"]);
    expect(response).toMatchObject({ applied: true, state: "applied", result: { state: "applied", newTeams: ["Research"], bots: [
      { name: "Mira", action: "created" }, { name: "Ada", action: "updated" },
    ] } });
    expect(h.autoApply).toHaveBeenCalledWith(h.chief.id, h.chief.threadId);
    expect(h.peer.title).toBe("Research lead");
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(h.messages).toHaveLength(1);
    // Applied on its own: nobody's answer, so the Chief's conversation stays the owner's alone.
    expect(append.mock.calls[0][1].card).toMatchObject({ answered: "allow", autoApplied: true, options: [], teamSetupRequest: { resumed: true, result: { state: "applied" } } });
    expect(h.messages.some(({ card }) => card && !card.answered && !card.dismissed)).toBe(false);
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: true, result: { state: "applied" } });
    expect(h.apply).toHaveBeenCalledTimes(1);
  });

  it("waits on the owner's card when the turn is not the owner's, and applies only after their answer", async () => {
    const h = harness(); h.chief.approvalMode = "full";
    const response = await h.submit([specialist("Mira", "Work")]);
    expect(response).toMatchObject({ applied: false, state: "pending" });
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.messages[0].card?.answered).toBeUndefined();
    expect(h.messages[0].card?.options).toEqual(["Apply setup", "Cancel"]);
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: false, result: { state: "applied" } });
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: true, result: { state: "applied" } });
    expect(h.apply).toHaveBeenCalledTimes(1);
  });

  it("waits on the card at Full access when it changes or deletes a bot seen by fewer people than the Chief", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access"); h.peer.visibility = { people: ["ada@example.test"] };
    const response = await h.submit([{ action: "update", botId: h.peer.id, fields: { title: "Research lead" } }]);
    expect(response).toMatchObject({ applied: false, state: "pending" });
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.messages[0].card?.options).toEqual(["Apply setup", "Cancel"]);
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: false, result: { state: "applied" } });
    expect(h.peer.title).toBe("Research lead");
    const deletion = await h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.peer.id, reason: "User requested deletion" });
    expect(deletion).toMatchObject({ applied: false, state: "pending" });
    expect(h.deleteBot).not.toHaveBeenCalled();
  });

  it("applies at Full access a change to a bot everyone who sees the Chief also sees, and new bots", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    h.chief.visibility = { people: ["ada@example.test"] }; h.peer.visibility = { people: ["ada@example.test", "bo@example.test"] };
    const response = await h.submit([specialist("Mira", "Work"), { action: "update", botId: h.peer.id, fields: { title: "Research lead" } }]);
    expect(response).toMatchObject({ applied: true, state: "applied" });
  });

  it("deletes through the same guarded lifecycle without publishing a pending confirmation", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    const response = await h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.peer.id, reason: "User requested deletion" });
    expect(response).toMatchObject({ state: "applied", applied: true, result: { bots: [{ id: h.peer.id, name: "Ada", action: "deleted" }] } });
    expect(h.store.bot(h.peer.id)).toBeUndefined();
    expect(h.messages[0].card).toMatchObject({ answered: "allow", options: [], teamSetupRequest: { resumed: true } });
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: true, result: { state: "applied" } });
    expect(h.deleteBot).toHaveBeenCalledTimes(1);
  });

  it("does not apply setup or start deletion with an expired invocation", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    const canCommit = vi.fn(() => false);
    const source = { botId: h.chief.id, threadId: h.chief.threadId, canCommit };
    expect(await h.service.submit({ ...source, plan: { reason: "Requested setup", operations: [specialist("Mira", "Work")] } }))
      .toMatchObject({ state: "cancelled", applied: false, result: { error: expect.stringContaining("turn has expired") } });
    expect(await h.service.submitDeletion({ ...source, targetBotId: h.peer.id, reason: "remove" }))
      .toMatchObject({ state: "cancelled", applied: false, result: { error: expect.stringContaining("turn has expired") } });
    expect(h.apply).not.toHaveBeenCalled(); expect(h.deleteBot).not.toHaveBeenCalled();
    expect(h.store.bots).toHaveLength(2);
    expect(h.messages.every(({ card }) => card?.expired === true && card.options.length === 0)).toBe(true);
    expect(h.messages.every(({ card }) => !("canCommit" in card!.teamSetupRequest!))).toBe(true);
  });

  it.each(["stopped", "replaced"])("cancels deletion when its invocation is %s during lifecycle checks", async (change) => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    let generation: string | undefined = "original";
    let resume!: () => void;
    const inventory = new Promise<void>((resolve) => { resume = resolve; });
    const remove = h.deleteBot.getMockImplementation()!;
    h.deleteBot.mockImplementation(async (...parameters) => {
      parameters[1]();
      await inventory;
      await remove(...parameters);
    });
    const pending = h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId,
      targetBotId: h.peer.id, reason: "remove", canCommit: () => generation === "original" });
    expect(h.deleteBot).toHaveBeenCalledTimes(1);
    expect(h.store.bot(h.peer.id)).toBe(h.peer);
    generation = change === "stopped" ? undefined : "replacement";
    resume();
    const response = await pending;
    expect(response).toMatchObject({ state: "cancelled", applied: false, result: { error: expect.stringContaining("turn has expired") } });
    expect(h.store.bot(h.peer.id)).toBe(h.peer);
    expect(h.chief.lastTeamSetupReceipt).toBeUndefined();
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: true, result: { state: "cancelled" } });
    expect(h.deleteBot).toHaveBeenCalledTimes(1);
  });

  it("preserves saved deletion when its invocation expires during post-commit cleanup", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    let active = true;
    let resume!: () => void;
    const cleanup = new Promise<void>((resolve) => { resume = resolve; });
    const remove = h.deleteBot.getMockImplementation()!;
    h.deleteBot.mockImplementation(async (...parameters) => {
      await remove(...parameters);
      await cleanup;
      parameters[1]();
    });
    const pending = h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId,
      targetBotId: h.peer.id, reason: "remove", canCommit: () => active });
    expect(h.store.bot(h.peer.id)).toBeUndefined();
    active = false;
    resume();
    const response = await pending;
    expect(response).toMatchObject({ state: "applied", applied: true, result: {
      bots: [{ id: h.peer.id, action: "deleted" }], error: expect.stringContaining("changes were saved"),
    } });
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: true, result: { state: "applied" } });
    expect(h.deleteBot).toHaveBeenCalledTimes(1);
  });

  it("does not retain the invocation lease on the owner's card", async () => {
    const h = harness(); let active = true;
    const response = await h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId,
      targetBotId: h.peer.id, reason: "remove", canCommit: () => active });
    expect(response.state).toBe("pending");
    expect(h.messages[0].card?.teamSetupRequest).not.toHaveProperty("canCommit");
    active = false;
    expect(await h.resolve(response.requestId)).toMatchObject({ result: { state: "applied" } });
    expect(h.deleteBot).toHaveBeenCalledTimes(1);
  });

  it("exempts only the requesting self-update turn, not siblings or other bots", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access"); h.chief.busy = true;
    h.targetBusy.mockImplementation((id, sourceThreadId) => Boolean(h.store.bot(id)?.busy) && sourceThreadId !== h.chief.threadId);
    expect(await h.submit([{ action: "update", botId: h.chief.id, fields: { title: "Updated Chief" } }])).toMatchObject({ state: "applied" });
    expect(h.targetBusy).toHaveBeenCalledWith(h.chief.id, h.chief.threadId);
    h.targetBusy.mockReturnValue(true);
    expect(await h.submit([{ action: "update", botId: h.chief.id, fields: { title: "Must not apply" } }])).toMatchObject({ state: "cancelled", applied: false });
    expect(h.chief.title).toBe("Updated Chief");
    h.peer.busy = true;
    await expect(h.submit([{ action: "update", botId: h.peer.id, fields: { title: "Must not apply" } }])).rejects.toThrow(/Stop @Ada/);
    expect(h.targetBusy).toHaveBeenCalledWith(h.peer.id, undefined);
    expect(h.apply).toHaveBeenCalledTimes(1);
  });

  it("names the department and the setting that unlocks it when a bot is outside the Chief's departments", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    const outsider = h.bot("Rex", { section: "Private" });
    const unlock = 'which Clive is not in charge of. Only the person can add a department, in Clive\'s bot settings, Permissions, "Also in charge of".';
    await expect(h.submit([{ action: "update", botId: outsider.id, fields: { title: "Must not apply" } }])).rejects.toThrow(`@Rex is in the Private department, ${unlock}`);
    await expect(h.submit([{ action: "update", botId: h.peer.id, fields: { section: "Private" } }])).rejects.toThrow(`That is the Private department, ${unlock}`);
    await expect(h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: outsider.id, reason: "remove" })).rejects.toThrow(`@Rex is in the Private department, ${unlock}`);
    expect(outsider.title).toBe(""); expect(h.peer.section).toBe("Work");
    expect(h.messages).toHaveLength(0); expect(h.apply).not.toHaveBeenCalled(); expect(h.deleteBot).not.toHaveBeenCalled();
  });

  it("retains model, scope, source, permission-field and deletion safety checks", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    await expect(h.submit([specialist("Mira", "Private")])).rejects.toThrow(/Private department, which Clive is not in charge of/);
    await expect(h.submit([specialist("Mira", "Work", { instanceId: "claude", model: "unknown" })])).rejects.toThrow(/catalog/);
    await expect(h.submit([{ action: "update", botId: h.peer.id, fields: { approvalMode: "full" } }])).rejects.toThrow();
    await expect(h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.chief.id, reason: "remove" })).rejects.toThrow(/authorized/);
    h.peer.busy = true;
    await expect(h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.peer.id, reason: "remove" })).rejects.toThrow(/working/);
    h.removeSource();
    await expect(h.submit([specialist("Mira", "Work")])).rejects.toThrow(/conversation/);
    expect(h.messages).toHaveLength(0); expect(h.apply).not.toHaveBeenCalled(); expect(h.deleteBot).not.toHaveBeenCalled();
  });

  it("keeps shared-computer change guards and rechecks the grant before mutation", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    h.validateChange.mockImplementation(() => { throw new TeamSetupError("Team computer is in use", 409); });
    expect(await h.submit([{ action: "update", botId: h.peer.id, fields: { section: "Engineering" } }])).toMatchObject({ state: "cancelled", applied: false, result: { error: "Team computer is in use" } });
    expect(h.validateChange).toHaveBeenCalledWith(h.peer, expect.objectContaining({ section: "Engineering" }));
    h.autoApply.mockReset().mockReturnValueOnce("level").mockReturnValue(null);
    expect(await h.submit([specialist("Mira", "Work")])).toMatchObject({ state: "cancelled", applied: false, result: { error: expect.stringContaining("on its own") } });
    expect(h.apply).not.toHaveBeenCalled();
  });

  it("returns failure without an approval card or success claim when storage fails", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    h.apply.mockImplementation(() => { throw new Error("fixture disk full"); });
    const response = await h.submit([specialist("Mira", "Work")]);
    expect(response).toMatchObject({ state: "failed", applied: false, result: { state: "failed", bots: [], error: "fixture disk full" } });
    expect(h.store.bots).toHaveLength(2);
    expect(h.messages[0].card).toMatchObject({ expired: true, options: [], teamSetupRequest: { resumed: true } });
    expect(await h.resolve(response.requestId)).toMatchObject({ duplicate: true, result: { state: "failed" } });
    expect(h.apply).toHaveBeenCalledTimes(1);
  });

  it("distinguishes an unapplied deletion failure from saved deletion with cleanup failure", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    const args = { botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.peer.id, reason: "remove" };
    const remove = h.deleteBot.getMockImplementation()!;
    h.deleteBot.mockImplementation(async () => { throw new Error("fixture write failed"); });
    expect(await h.service.submitDeletion(args)).toMatchObject({ state: "failed", applied: false });
    expect(h.store.bot(h.peer.id)).toBe(h.peer);
    h.deleteBot.mockImplementation(async (...parameters) => { await remove(...parameters); throw new Error("fixture cleanup failed"); });
    expect(await h.service.submitDeletion(args)).toMatchObject({ state: "applied", applied: true, result: { error: expect.stringContaining("cleanup needs attention") } });
    expect(h.store.bot(h.peer.id)).toBeUndefined();
  });

  it("preserves an applied result when only writing its settled chat receipt fails", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    vi.spyOn(h.store, "appendMessage").mockImplementation(() => { throw new Error("fixture transcript write failed"); });
    expect(await h.submit([specialist("Mira", "Work")])).toMatchObject({ state: "applied", applied: true, result: { error: expect.stringContaining("could not be added") } });
    expect(h.chief.lastTeamSetupReceipt?.result.state).toBe("applied");
    expect(h.apply).toHaveBeenCalledTimes(1);
    expect(h.messages).toHaveLength(0);
  });
});

describe("a bot's MCP servers in team setup", () => {
  it("applies under Full Access like the plan's other changes, and Undo gives back every enabled server", async () => {
    const h = harness(); h.autoApply.mockReturnValue("full-access");
    const response = await h.submit([{ action: "update", botId: h.peer.id, fields: { mcpServers: ["linear", "hindsight", "linear"] } }]);
    expect(response).toMatchObject({ applied: true, state: "applied" });
    expect(response.detail).toContain("MCP servers it can use: every enabled server → linear, hindsight");
    expect(response.detail).toContain("Other execution permissions are unchanged.");
    expect(h.peer.mcpServers).toEqual(["linear", "hindsight"]);
    expect(await h.service.undo({ botId: h.chief.id, threadId: h.chief.threadId, requestId: response.requestId })).toMatchObject({ state: "undone" });
    expect(Array.isArray(h.apply.mock.calls.at(-1)![0].operations[0].fields.mcpServers)).toBe(false);
  });
  it("waits on the person's card below Full Access, like the plan's other changes, then applies the list they confirmed", async () => {
    const h = harness();
    const response = await h.submit([{ action: "update", botId: h.peer.id, fields: { mcpServers: ["hindsight"] } }]);
    expect(response).toMatchObject({ applied: false, state: "pending" });
    expect(h.apply).not.toHaveBeenCalled();
    expect(h.messages[0].card?.options).toEqual(["Apply setup", "Cancel"]);
    expect(await h.resolve(response.requestId)).toMatchObject({ result: { state: "applied" } });
    expect(h.peer.mcpServers).toEqual(["hindsight"]);
  });
  it("cancels when the bot's list changed after the card was shown", async () => {
    const h = harness();
    const card = h.propose([{ action: "update", botId: h.peer.id, fields: { mcpServers: ["hindsight"] } }]);
    h.peer.mcpServers = ["linear"];
    expect((await h.resolve(card.requestId))?.result.state).toBe("cancelled");
    expect(h.peer.mcpServers).toEqual(["linear"]);
  });
  it("refuses a new bot, an unknown server, another bot's own server, and a busy bot", () => {
    const h = harness();
    expect(() => h.propose([{ ...specialist("Mira", "Work"), fields: { ...specialist("Mira", "Work").fields, mcpServers: ["hindsight"] } }])).toThrow(/existing bot/);
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { mcpServers: ["nope"] } }])).toThrow(/no such server/);
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { mcpServers: ["clive-notes"] } }])).toThrow(/another bot/);
    h.peer.busy = true;
    expect(() => h.propose([{ action: "update", botId: h.peer.id, fields: { mcpServers: ["hindsight"] } }])).toThrow(/Stop @Ada/);
    expect(h.messages).toHaveLength(0);
  });
});

describe("team setup below Full access", () => {
  const undo = (h: ReturnType<typeof harness>, requestId: string) => h.service.undo({ botId: h.chief.id, threadId: h.chief.threadId, requestId });

  it("applies at Ask with no card, and Undo deletes the unused bot it created, once", async () => {
    const h = harness(); h.autoApply.mockReturnValue("level");
    const response = await h.submit([specialist("Mira", "Work")]);
    expect(response).toMatchObject({ state: "applied", applied: true, appliedBy: "level" });
    const created = h.store.bots.find((bot) => bot.name === "Mira")!;
    expect(h.messages[0].card).toMatchObject({ answered: "allow", autoApplied: true, options: [], teamSetupRequest: { undo: { created: [created.id] } } });
    expect(await undo(h, response.requestId)).toEqual({ claimed: true, state: "undone" });
    expect(h.deleteBot).toHaveBeenCalledWith(created.id, expect.any(Function));
    expect(h.store.bot(created.id)).toBeUndefined();
    expect(h.messages[0].card?.undone).toBe(true);
    expect(await undo(h, response.requestId)).toEqual({ claimed: true, state: "already_undone" });
  });

  it("gives updated bots back what the card showed and the Chief its earlier teams", async () => {
    const h = harness(); h.autoApply.mockReturnValue("level"); h.peer.title = "Analyst";
    const apply = h.apply.getMockImplementation()!;
    h.apply.mockImplementationOnce((request) => { h.chief.managedSections = ["Engineering", ...request.newTeams]; return apply(request); });
    const response = await h.submit([specialist("Mira", "Research"), { action: "update", botId: h.peer.id, fields: { title: "Research lead" } }], ["Research"]);
    expect(h.chief.managedSections).toEqual(["Engineering", "Research"]);
    expect(h.peer.title).toBe("Research lead");
    expect(await undo(h, response.requestId)).toMatchObject({ state: "undone" });
    expect(h.peer.title).toBe("Analyst");
    expect(h.chief.managedSections).toEqual(["Engineering"]);
    expect(h.store.bots.some((bot) => bot.name === "Mira")).toBe(false);
  });

  it("refuses Undo, changing nothing, once a bot it touched changed or the new bot was used", async () => {
    const h = harness(); h.autoApply.mockReturnValue("level");
    const updated = await h.submit([{ action: "update", botId: h.peer.id, fields: { title: "Research lead" } }]);
    h.peer.title = "Person's title";
    expect(await undo(h, updated.requestId)).toMatchObject({ state: "invalid", stale: true, error: "Changed since, so it can't be undone here." });
    expect(h.peer.title).toBe("Person's title");
    const created = await h.submit([specialist("Mira", "Work")]);
    h.messages.push({ id: "person-line", role: "user" });
    expect(await undo(h, created.requestId)).toMatchObject({ state: "invalid", stale: true });
    expect(h.deleteBot).not.toHaveBeenCalled();
  });

  it("refuses Undo up front, deleting none of the bots it created, while one of them may not be deleted, and undoes it all once it may", async () => {
    const h = harness(); h.autoApply.mockReturnValue("level");
    const response = await h.submit([specialist("Mira", "Work"), specialist("Noor", "Work")]);
    const noor = h.store.bots.find((bot) => bot.name === "Noor")!;
    h.deletionRefusal.mockImplementation((id) => id === noor.id ? "Hand back control of this bot's computer before deleting it" : null);
    expect(await undo(h, response.requestId)).toMatchObject({ state: "invalid", error: "Hand back control of this bot's computer before deleting it" });
    expect(h.deleteBot).not.toHaveBeenCalled();
    expect(h.store.bots.filter((bot) => ["Mira", "Noor"].includes(bot.name))).toHaveLength(2);
    h.deletionRefusal.mockImplementation(() => null);
    expect(await undo(h, response.requestId)).toEqual({ claimed: true, state: "undone" });
    expect(h.store.bots.some((bot) => ["Mira", "Noor"].includes(bot.name))).toBe(false);
  });

  it("deletes a teammate at Ask with no card and no Undo", async () => {
    const h = harness(); h.autoApply.mockReturnValue("level");
    const response = await h.service.submitDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: h.peer.id, reason: "User requested deletion" });
    expect(response).toMatchObject({ state: "applied", applied: true });
    expect(h.store.bot(h.peer.id)).toBeUndefined();
    expect(h.messages[0].card?.teamSetupRequest?.undo).toBeUndefined();
    expect(await undo(h, response.requestId)).toMatchObject({ state: "invalid", status: 409 });
  });
});

describe("StartupBot's Chief-level team setup", () => {
  const plan = (operations: unknown[]) => ({ reason: "Requested specialist setup", operations, newTeams: [] });

  it("lets the person's StartupBot add a specialist like a Chief, without making it the Chief", () => {
    const h = harness();
    const maus = h.bot("Maus", { defaultBot: {} });
    const request = h.service.propose({ botId: maus.id, threadId: maus.threadId, plan: plan([specialist("Scout", "Work")]) });
    expect(request.detail).toContain("Scout");
    expect(maus.chiefOfStaff).toBeUndefined();
    expect(h.chief.chiefOfStaff).toBe(true);
  });

  it("never lets StartupBot change who the Chief is", () => {
    const h = harness();
    const maus = h.bot("Maus", { defaultBot: {} });
    for (const target of [maus.id, h.peer.id, h.chief.id]) {
      expect(() => h.service.propose({ botId: maus.id, threadId: maus.threadId,
        plan: plan([{ action: "update", botId: target, fields: { chiefOfStaff: target !== h.chief.id } }]) })).toThrow(/Only the Chief of Staff changes who the Chief is/);
    }
  });

  it("refuses a Team Cloud User's StartupBot, which holds no more than its member", () => {
    const h = harness();
    const maus = h.bot("Maus", { defaultBot: { person: "user@example.com" } });
    expect(() => h.service.propose({ botId: maus.id, threadId: maus.threadId, plan: plan([specialist("Scout", "Work")]) }))
      .toThrow(/Only an active Chief of Staff can propose team setup/);
  });

  it("never lets a Chief delete StartupBot", () => {
    const h = harness();
    const maus = h.bot("Maus", { defaultBot: {} });
    expect(() => h.service.proposeDeletion({ botId: h.chief.id, threadId: h.chief.threadId, targetBotId: maus.id, reason: "remove" }))
      .toThrow(/Maus can't be deleted or archived/);
  });
});

describe("a Chief making bots, whatever the plan", () => {
  const SELECTION = { instanceId: "claude", model: "sonnet" };
  const specialist = (key: string) => ({ action: "create", key, fields: { name: key, title: "Specialist", soul: "Work.", modelSelection: SELECTION, section: "Work" } });
  /** Clive and Ada are two; `others` more makes the count. */
  const full = (others: number) => {
    const app = harness();
    for (let i = 0; i < others; i++) app.bot(`Other${i}`);
    return app;
  };

  it("proposes a sixth bot and more: making them is never refused for the plan", () => {
    const app = full(10);
    expect(app.propose([specialist("Scout"), specialist("Writer")]).requestId).toBeTruthy();
  });

  it("applies a whole setup past five bots", async () => {
    const app = full(4);
    app.autoApply.mockReturnValue({ source: "profile" } as never);
    await app.submit([specialist("Scout"), specialist("Writer")]);
    expect(app.apply).toHaveBeenCalledTimes(1);
  });

  it("applies a confirmed setup that crosses 100 bots without skipping approval", async () => {
    const app = full(97);
    const request = app.propose([specialist("Scout"), specialist("Writer")]);
    expect(app.apply).not.toHaveBeenCalled();
    expect((await app.resolve(request.requestId))?.result.state).toBe("applied");
    expect(app.apply).toHaveBeenCalledOnce();
    expect(app.store.bots).toHaveLength(101);
  });

  const dogs = (count: number, fields = {}) => ({ ...specialist("Pup"), count,
    fields: { ...specialist("Pup").fields, mascotBody: "dog", ...fields } });

  it("requires a decision even with direct apply, and denial leaves all 100 uncreated", async () => {
    const app = full(0);
    app.autoApply.mockReturnValue({ source: "profile" } as never);
    const plan = await app.submit([dogs(100)]);
    expect(plan.state).toBe("pending");
    expect(plan.detail).toContain("@Pup 1 through @Pup 100");
    expect(plan.detail).toContain('Mascot: "animal-dog"');
    expect((await app.resolve(plan.requestId, "deny"))?.result.state).toBe("denied");
    expect((await app.resolve(plan.requestId, "allow"))?.result.state).toBe("denied");
    expect(app.store.bots).toHaveLength(2);
    expect(app.apply).not.toHaveBeenCalled();
  });

  it("rejects an invalid batch before making a card or changing any bots", () => {
    const app = full(0);
    for (const count of [0, 1, 2.5, 101]) expect(() => app.propose([dogs(count)])).toThrow();
    expect(() => app.propose([dogs(2), specialist("Other")])).toThrow(/one create/);
    expect(() => app.propose([dogs(2, { chiefOfStaff: true })])).toThrow(/ordinary specialists/);
    expect(() => app.propose([dogs(100, { soul: "a".repeat(3000) })])).toThrow(/Shorten/);
    expect(() => app.propose([dogs(2, { mascotBody: "animal-fictional" })])).toThrow(/mascotBody/);
    expect(() => app.propose([dogs(2, { section: "Private" })])).toThrow(TeamSetupError);
    expect(() => app.propose([dogs(2, { mcpServers: ["linear"] })])).toThrow(/existing bot/);
    expect(() => app.propose([{ action: "update", botId: app.peer.id, fields: { mascotBody: "animal-dog" } }])).toThrow(/new bots only/);
    expect(app.messages).toHaveLength(0);
    expect(app.apply).not.toHaveBeenCalled();
  });

  it("cancels the entire batch when a numbered name is claimed while pending", async () => {
    const app = full(0);
    const plan = app.propose([dogs(100)]);
    app.bot("Pup 100");
    expect((await app.resolve(plan.requestId))?.result.state).toBe("cancelled");
    expect(app.store.bots).toHaveLength(3);
    expect(app.apply).not.toHaveBeenCalled();
  });

  it("still offers the owner a work bot past 100 without creating it automatically", async () => {
    const app = full(99);
    app.chief.defaultBot = {};
    const text = "Check the weather every morning";
    app.messages.push({ id: "weather", role: "user", text });
    await app.service.offerFromChat(app.chief.id, app.chief.threadId, text, "", "weather",
      () => ({ via: "engine", generateText: async () => JSON.stringify({ name: "Weather", icon: "tasks" }) }));
    expect(app.messages.at(-1)?.card?.teamSetupRequest?.workBotOffer?.topic).toBe("Weather");
    expect(app.apply).not.toHaveBeenCalled();
  });
});

it("caps new hosted work bots at Ask without changing desktop selections or custom refusal", () => {
  for (const mode of ["ask", "edits", "auto", "full"] as const) {
    expect(workBotCreationMode(mode, true)).toBe("ask");
    const request = { workBotOffer: {} } as TeamSetupRequest;
    expect(workBotCreationPermissions(request, true, workBotCreationMode(mode, true))).toEqual({ bot: { approvalMode: "ask", autoApprove: false }, task: { approvalMode: "ask", autoApprove: false } });
    expect(workBotCreationMode(mode, false)).toBe(mode);
  }
  expect(workBotCreationMode("custom", true)).toBe("custom");
  expect(workBotCreationMode("custom", false)).toBe("custom");
});

it("retains the source tool scope and refuses changed connector grants at handoff", () => {
  const request = { workBotOffer: {} } as TeamSetupRequest;
  const scope = { allow: ["native:read"], deny: ["mcp:notes:write"] };
  const permission = workBotCreationPermissions(request, true, "full", scope);
  expect(permission.bot.toolScope).toEqual(scope);
  expect(permission.bot.toolScope).not.toBe(scope);
  const source = { id: "source", threadId: "source", name: "source" } as BotRecord;
  const target = { id: "target", threadId: "target", name: "target" } as BotRecord;
  expect(workBotGrantsMatch(source, target)).toBe(true);
  for (const patch of [
    { composio: false }, { connectorTools: {} }, { connectorScopes: { apps: {} } }, { mcpServers: [] },
    { connectorTools: { gmail: { tools: ["GMAIL_FETCH_EMAILS"] } } },
    { connectorScopes: { apps: { gmail: "read" } } }, { mcpServers: ["notes"] },
  ]) expect(workBotGrantsMatch({ ...source, ...patch } as BotRecord, target)).toBe(false);
});

it("resolves each CEO workload on creation, shows the exact models for review and preserves manual selections", async () => {
  const h = harness();
  h.chief.defaultBot = {};
  h.chief.section = "";
  h.chief.title = "CEO";
  const make = (key: string, modelWorkload: string) => ({action:"create", key,
    fields:{name:key,title:"Specialist",soul:"Produce a verified answer.",modelWorkload}});
  const before = h.store.bots.length;
  const pinned = make("Pinned","critical");
  const proposal = h.propose([make("Reviewer","critical"), make("Formatter","routine"),
    {...pinned, fields:{...pinned.fields,modelSelection:{instanceId:"claude",model:"sonnet"}}}]);
  expect(h.store.bots).toHaveLength(before);
  const items = h.messages.at(-1)?.card?.teamSetupRequest?.operations;
  expect(items?.map(op => op.fields.modelSelection?.model)).toEqual(["opus","sonnet","sonnet"]);
  expect(items?.every(op => !("modelWorkload" in op.fields))).toBe(true);
  await h.resolve(proposal.requestId);
  expect(h.store.bots.slice(before).map(bot => bot.modelSelection.model)).toEqual(["opus","sonnet","sonnet"]);
  expect(h.chief.modelSelection.model).toBe("sonnet");
  expect(() => h.propose([{action:"update",botId:h.peer.id,fields:{modelWorkload:"critical"}}])).toThrow(/new specialists/);
});

it("requires the owner's card for a CEO changing only a specialist's MCP selection even with Full Access", async () => {
  const h = harness();
  Object.assign(h.chief, { defaultBot: {}, section: "", title: "CEO" });
  h.peer.section = "";
  h.peer.mcpServers = ["linear"];
  h.autoApply.mockReturnValue("full-access");
  const response = await h.submit([{ action: "update", botId: h.peer.id, fields: { mcpServers: ["linear", "hindsight"] } }]);
  expect(response).toMatchObject({ applied: false, state: "pending" });
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.peer.mcpServers).toEqual(["linear"]);
  expect(await h.resolve(response.requestId)).toMatchObject({ result: { state: "applied" } });
  expect(h.peer.mcpServers).toEqual(["linear", "hindsight"]);
});
