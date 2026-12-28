import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { AI_TWIN_PATH, type AiTwinLesson, type AiTwinLearningExample, type AiTwinLearningView, type AiTwinView, type TwinLookupVerification } from "../../shared/ai-twin.ts";
import { addHeldSecretScrubber } from "../../shared/redact.ts";
import { startFresh } from "../fresh-start.ts";
import { createAiTwinStore } from "../ai-twin.ts";
import { twinSourceIndex } from "../ai-twin-lesson-sources.ts";
import { json, readBody } from "../harness/http.ts";
import { desktopTwinProvenance, prepared } from "../message-db.ts";
import { Store } from "../store.ts";
import { hostTimeout } from "../testing/host-timeout.ts";
import * as evidenceBatches from "./ai-twin-evidence-checkpoints.ts";
import * as savedConflicts from "./ai-twin-saved-conflicts.ts";
import { createAiTwinHost } from "./ai-twin.ts";
import { desktopInboxAuthority } from "../ai-twin-inbox-authority.ts";
import { canExpandTwinLookup } from "../routes/ai-twin.ts";

it("skips translation when an additional provider match cannot fit or is not permitted", () => {
  const ids = Array.from({length:8}, (_,i)=>String(i));
  const unseen = {id:"other",allowProvider:true};
  expect(canExpandTwinLookup(ids,[unseen])).toBe(false);
  expect(canExpandTwinLookup(ids.slice(1),[unseen])).toBe(true);
  expect(canExpandTwinLookup(["other"],[unseen,{id:"private",allowProvider:false}])).toBe(false);
});

function appendBotHistory(store: Store, thread: string, count: number) {
  const at = Date.now();
  store.appendLinkedMessages(thread, Array.from({ length: count }, (_, i) => ({
    sourceId: String(i), message: { at: at + i, role: "bot", kind: "text", text: "Acknowledged." },
  })));
}

async function fixture(verified = false, visibleBots?: Set<string>, desktopProof = false, { hosted = false, closeConnections = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "twin-sources-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  const store = new Store(() => ({ instanceId: "fixture", model: "fixture" }));
  store.bots = [];
  const bot = store.createBot({ name: "Fixture" }), thread = bot.threadId;
  visibleBots?.add(bot.id);
  const q = store.appendMessage(thread, { role: "user", kind: "text", text: "When are units inspected?", ...(verified ? { sender: { id: "fixture-owner", name: "Owner" } } : {}) });
  const a = store.appendMessage(thread, { role: "user", kind: "text", text: "Every third Tuesday afternoon.", replyToId: q.id, ...(verified ? { sender: { id: "fixture-owner", name: "Owner" } } : {}) });
  const disk = createAiTwinStore(dir, "fixture");
  const twin = disk.create({ name: "Fixture", creationEpoch: "initial", creationId: randomUUID(), createConsent: true }).view.twin!;
  disk.setLearning({ id: twin.id, revision: twin.revision, thread, enabled: true });
  const policy = { sessionLive: hosted, source: true, visible: true, mayLearn: true, phone: false, verified, completeHistory: false, databaseCurrent: true, deviceGrant: "initial", deviceAllowed: true };
  const ownerThread = vi.fn(() => policy.source);
  const writer = vi.fn(async (_prompt: string) => "Synthetic preview.");
  const instance = { isolatedTextOrigin: undefined as string | undefined, driverKind: "claudeAgent", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  const review = vi.fn(async (_payload: string) => true);
  const host = createAiTwinHost({
    review,
    enabled: true, desktop: !hosted, dataDir: dir, workspace: "fixture", store,
    preview: { selection: () => ({ instanceId: "fixture", model: "fixture" }), jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: writer }) } },
    blocked: () => false, liveSession: () => policy.sessionLive, sessionRecord: () => null,
    visible: () => ({ bot: id => policy.visible && (!visibleBots || visibleBots.has(id)), thread: () => policy.visible, group: () => true }),
    ownerThread, ownerLine: (person) => !verified || person === "fixture-owner", mayLearn: () => policy.mayLearn,
    ...(verified && { verifiedAutomaticLearning: () => policy.verified }),
    ...(desktopProof && { desktopProof: { ...desktopTwinProvenance, personal: () => true, grantFingerprint: () => policy.deviceGrant,
      proves: (...args) => policy.deviceAllowed && desktopTwinProvenance.proves(...args),
      provesFingerprints: (...args) => policy.deviceAllowed && desktopTwinProvenance.provesFingerprints(...args),
      fileCurrent: () => policy.databaseCurrent && desktopTwinProvenance.fileCurrent() } }),
    requiresCompleteOwnerHistory: () => policy.completeHistory,
    verifiedHistoryOwners: (_thread, actors) => policy.source && [...actors].every(actor => actor === "fixture-owner"),
    roomReady: () => true, roomSendRefused: () => null, sender: () => undefined,
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://localhost");
    void host.routes({ req, res, url, path: url.pathname, method: req.method!, json, readBody,
      auth: hosted ? { kind: "session", via: "bearer", scopes: ["admin"], session: { id: "fixture", tokenHash: "0".repeat(64), label: "fixture", scopes: ["admin"], createdAt: 0, lastSeenAt: 0, expiresAt: Date.now() + 60_000 } }
        : policy.phone ? { kind: "loopback", scopes: ["admin"], companionDevice: "fixture" } : { kind: "loopback", desktopOwner: true, scopes: ["admin"] },
    }).catch(() => res.destroy());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture port");
  const origin = `http://127.0.0.1:${address.port}`;
  async function call(path = "", body?: object, method = body ? "POST" : "GET", headers: Record<string, string> = {}) {
    const response = await fetch(origin + AI_TWIN_PATH + path, {
      method, headers: { "content-type": "application/json", ...headers, ...(closeConnections ? { connection: "close" } : {}) }, ...(body && { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() as AiTwinView & { lessons: AiTwinLesson[]; examples: AiTwinLearningExample[]; lesson: AiTwinLesson | null; verification?: TwinLookupVerification } };
  }
  const version = () => ({ id: twin.id, revision: disk.get().twin!.revision });
  const candidate = hosted ? undefined : (await call("/learning")).data.examples[0]!;
  review.mockClear();
  const approved = { ...version(), saveAsLesson: true, allowProvider: true, question: "When do we inspect units?", answer: "On the third Tuesday.", example: { thread, message: a.id, digest: candidate?.digest ?? "" } };
  return { instance, review, store, disk, dir, writer, policy, call, version, approved, thread, q, a, bot, host, ownerThread };
}

it("charges the full scanned path even when none of the requested lessons exist", async () => {
  const f = await fixture();
  const budget = { rows: 1, bytes: 16_384 };
  expect(f.store.savedSourcePath(f.thread, ["missing"], undefined, budget)).toBeNull();
  expect(budget.rows).toBe(0);
  expect(budget.bytes).toBeLessThan(16_384);
  expect(f.store.savedSourcePath(f.thread, [f.a.id], undefined, budget)).toBeNull();
});

it("checks source ownership once before reading a broad learning source", async () => {
  const f = await fixture(true);
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  f.ownerThread.mockClear();
  expect((await f.call("/learning")).data.examples.some(entry => entry.message === f.a.id)).toBe(true);
  expect(f.ownerThread).toHaveBeenCalledTimes(1);
  f.policy.source = false;
  expect((await f.call("/learning")).data.examples).toEqual([]);
});

it("expands broad learning only to verified owner lines and withdraws it when proof is lost", async () => {
  const f = await fixture(true);
  expect((await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH")).status).toBe(200);
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
  const future = f.store.createBot({ name: "Future fixture" });
  f.store.appendMessage(future.threadId, { role: "user", kind: "text", text: "Future owner message is eligible.", sender: { id: "fixture-owner", name: "Owner" } });
  f.store.appendMessage(future.threadId, { role: "user", kind: "text", text: "Imported message has unknown author." });
  f.store.appendMessage(future.threadId, { role: "user", kind: "text", text: "Another person has a private message.", sender: { id: "fixture-other", name: "Other" } });
  const outside = f.store.createBot({ name: "Outside fixture" });
  f.store.patchTask(outside.id, outside.threadId, { outside: true });
  f.store.appendMessage(outside.threadId, { role: "user", kind: "text", text: "Outside task must remain excluded.", sender: { id: "fixture-owner", name: "Owner" } });
  const learned = JSON.stringify((await f.call("/learning")).data.examples);
  expect(learned).toContain("Future owner message is eligible.");
  expect(learned).not.toContain("Imported message has unknown author.");
  expect(learned).not.toContain("Another person has a private message.");
  expect(learned).not.toContain("Outside task must remain excluded.");
  f.policy.verified = false;
  expect((await f.call("/learning")).data.examples).toEqual([]);
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: false }, "PATCH")).status).toBe(200);
});

it("refuses a broad-scope suggestion if its conversation becomes external before approval", async () => {
  const f = await fixture(true);
  expect((await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH")).status).toBe(200);
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
  const example = (await f.call("/learning")).data.examples.find(entry => entry.message === f.a.id)!;
  expect(example).toBeDefined();
  f.store.patchTask(f.bot.id, f.thread, { outside: true });
  const result = await f.call("/lessons", { ...f.approved, ...f.version(), example: { thread: f.thread, message: f.a.id, digest: example.digest } });
  expect(result.status).toBe(409);
  expect(f.disk.get().lessons).toEqual([]);
});

it("returns an explicit migration error without changing a sidecar from another Twin", async () => {
  const f = await fixture();
  const version = f.version();
  const sidecar = join(f.dir, "ai-twin", "aliases.json");
  const legacy = JSON.stringify({ schemaVersion: 1, workspace: "fixture", twinId: randomUUID(), revision: version.revision, entries: [] });
  writeFileSync(sidecar, legacy, { mode: 0o600 });
  const response = await f.call("", { ...version, name: "New name", style: "", paused: false }, "PATCH");
  expect(response.status).toBe(409);
  expect(response.data).toMatchObject({ error: "twin_alias_migration_required" });
  expect(readFileSync(sidecar, "utf8")).toBe(legacy);
});

it("pauses inline FAQ bundles even when an answer is withheld from the learning view", async () => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Q: Who approves? A: See https://example.test. Q: When are units inspected? A: Monday." });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect(view.examples).toEqual([]);
});

it("does not skip a long bot reply containing an inline FAQ", async () => {
  const f = await fixture();
  const bot = f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "Please clarify." });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `${"x".repeat(2001)} Q: When are units inspected? A: Monday.`, replyToId: bot.id });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect(view.examples).toEqual([]);
});

it("pauses suggestions and identifies a conversation that exceeds the evidence budget", async () => {
  const f = await fixture();
  const spy = vi.spyOn(f.store, "boundedActivePath").mockReturnValue(null);
  const path = vi.spyOn(f.store, "activePath");
  try {
    const response = await f.call("/learning");
    const learning = response.data as unknown as AiTwinLearningView;
    expect(response.status).toBe(200);
    expect(learning.examples).toEqual([]);
    expect(learning.incompleteSources).toEqual([f.thread]);
    expect(path).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); path.mockRestore(); }
});

it.each(["Q: When do we pay fixture@example.test?", "Payment details for fixture@example.test", "x".repeat(2_001)])("withholds replies when their parent cannot be used as conflict evidence", async text => {
  const f = await fixture();
  const question = f.store.appendMessage(f.thread, { role: "user", kind: "text", text });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "On Friday morning.", replyToId: question.id });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "On Monday afternoon.", replyToId: question.id });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect(view.examples).toEqual([]);
  expect(JSON.stringify(view)).not.toContain("fixture@example.test");
  const result = await f.call("/lessons", f.approved);
  expect(result.status).toBe(409);
  expect(result.data).toMatchObject({ error: "twin_source_incomplete" });
});

it("withholds reply chains through a masked parent", async () => {
  const f = await fixture();
  const statement = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Payment context for this invoice." });
  const masked = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Payment details for fixture@example.test", replyToId: statement.id });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "On Friday morning.", replyToId: masked.id });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "On Monday afternoon.", replyToId: masked.id });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect(view.examples).toEqual([]);
});

it.each(["See https://example.test\nCorrection: Monday afternoon.", "See https://example.test\nCorrection: Monday instead. Can you confirm?"])("withholds a masked multiline correction to an existing answer", async text => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text, replyToId: f.a.id });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect(JSON.stringify(view)).not.toContain("example.test");
  expect((await f.call("/lessons", f.approved)).data).toMatchObject({ error: "twin_source_incomplete" });
});

it("does not lose a normalized held credential when checking conflicts", async () => {
  const f = await fixture();
  const secret = "mật-khẩu-fixture";
  const remove = addHeldSecretScrubber(text => text.replaceAll(secret, "[held]"));
  try {
    f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `Q: When are units inspected?\nA: Monday ${secret.normalize("NFD")}` });
    const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    expect(view.incompleteSources).toContain(f.thread);
    expect(JSON.stringify(view)).not.toContain(secret);
    expect((await f.call("/lessons", f.approved)).data).toMatchObject({ error: "twin_source_incomplete" });
  } finally { remove(); }
});

it("withholds masked FAQ evidence when a later question wraps", async () => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Q: Who approves?\nA: Email fixture@example.test.\nQ: When are units\ninspected?\nA: Monday." });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect(JSON.stringify(view)).not.toContain("fixture@example.test");
  expect((await f.call("/lessons", f.approved)).data).toMatchObject({ error: "twin_source_incomplete" });
});

it("withholds a masked inline FAQ with a second correction", async () => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Q: When are units inspected?\nA: Friday; email fixture@example.test\nCorrection: Monday" });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect(JSON.stringify(view)).not.toContain("fixture@example.test");
  expect((await f.call("/lessons", f.approved)).data).toMatchObject({ error: "twin_source_incomplete" });
});

it("does not let an ineligible automated reply pause unrelated lessons", async () => {
  const f = await fixture();
  const bot = f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "A bot message." });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "An automated reply.", automated: true, replyToId: bot.id });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(entry => entry.message === f.a.id)).toBe(true);
});

it("does not pause unrelated suggestions for an unanswered filtered URL question", async () => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Can you check https://example.com?" });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(entry => entry.message === f.a.id)).toBe(true);
});

it("withholds a long bot reply containing unlabeled conflicting evidence", async () => {
  const f = await fixture();
  const bot = f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "A bot message." });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `When are units inspected?\nA: Monday.\n${"x".repeat(2_001)}`, replyToId: bot.id });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toContain(f.thread);
  expect((await f.call("/lessons", f.approved)).status).toBe(409);
});

it("rechecks a large unchanged conversation alongside a second selected source", async () => {
  const f = await fixture();
  const other = f.store.createBot({ name: "Background history" }).threadId;
  f.disk.setLearning({ ...f.version(), thread: other, enabled: true });
  const at = Date.now();
  f.store.appendLinkedMessages(other, Array.from({ length: 1500 }, (_, i) => ({
    sourceId: String(i), message: { at: at + i, role: "bot", kind: "text", text: "x".repeat(9000) },
  })));
  const learning = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(learning.incompleteSources).toBeUndefined();
  expect(learning.examples.some(entry => entry.message === f.a.id)).toBe(true);
  const saved = await f.call("/lessons", { ...f.approved, ...f.version() });
  expect(saved.status).toBe(200);
}, 60_000);

it("bounds total retained history across selected sources", async () => {
  const f = await fixture();
  const other = f.store.createBot({ name: "Other" }).threadId;
  f.disk.setLearning({ ...f.version(), thread: other, enabled: true });
  const later = f.store.createBot({ name: "Later" }).threadId;
  f.disk.setLearning({ ...f.version(), thread: later, enabled: true });
  const large = Array.from({ length: 1_000 }, (_, index) => ({ id: `m-${index}`, at: index, role: "user", kind: "text", text: "x".repeat(9_000), parentId: null } as const));
  const scan = vi.spyOn(f.store, "boundedActivePath").mockReturnValue(large);
  try {
    const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    expect(view.incompleteSources).toContain(other);
    expect(view.incompleteSources).toContain(later);
    expect(view.examples).toEqual([]);
    expect(scan.mock.calls.some(([thread]) => thread === later)).toBe(false);
  } finally { scan.mockRestore(); }
});

it("does not charge pre-reset history against the learning snapshot", async () => {
  const f = await fixture();
  f.policy.completeHistory = true;
  const prior = Array.from({ length: 1_900 }, (_, index) => ({ id: `old-${index}`, at: index, role: "user", kind: "text", text: "x".repeat(9_000), parentId: null } as const));
  const fresh = { id: "fresh", at: 2_000, role: "bot", kind: "compaction", text: "", compaction: { fresh: true, summary: "", firstKeptId: "fresh", foldedThroughId: "old-1899", tokensBefore: 0, by: "person" }, parentId: null } as const;
  const history = [...prior, fresh, f.q, f.a];
  const evidence = vi.spyOn(f.store, "boundedActivePath").mockImplementation((_thread, _limit, _bytes, _complete, onHistory) => { onHistory?.(history); return history; });
  try {
    const result = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    expect(result.incompleteSources).toBeUndefined();
    expect(result.examples.some(example => example.message === f.a.id)).toBe(true);
  } finally { evidence.mockRestore(); }
});

it("keeps cached style evidence after another source exceeds the snapshot budget", async () => {
  const f = await fixture();
  const extra = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Please use a concise and helpful explanation." });
  const other = f.store.createBot({ name: "Other" }).threadId;
  f.disk.setLearning({ ...f.version(), thread: other, enabled: true });
  const padding = Array.from({ length: 1_000 }, (_, index) => ({ id: `padding-${index}`, at: index, role: "bot", kind: "text", text: "x".repeat(9_000), parentId: null } as const));
  const scan = vi.spyOn(f.store, "boundedActivePath").mockImplementation(thread => thread === f.thread ? [...padding, f.q, f.a, extra] : padding);
  try {
    const result = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    expect(result.incompleteSources).toContain(other);
    expect(result.style?.samples).toBeGreaterThanOrEqual(3);
  } finally { scan.mockRestore(); }
});

it("withholds saved lessons when their combined evidence exceeds the review snapshot budget", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  const other = f.store.createBot({ name: "Other" }).threadId;
  const question = f.store.appendMessage(other, { role: "user", kind: "text", text: "When is delivery expected?" });
  const answer = f.store.appendMessage(other, { role: "user", kind: "text", text: "Every Wednesday afternoon.", replyToId: question.id });
  f.disk.setLearning({ ...f.version(), thread: other, enabled: true });
  const candidate = (await f.call("/learning")).data.examples.find(entry => entry.message === answer.id)!;
  expect((await f.call("/lessons", { ...f.version(), saveAsLesson: true, question: "When is delivery expected?", answer: "Every Wednesday afternoon.", example: { thread: other, message: answer.id, digest: candidate.digest } })).status).toBe(200);
  const filler = Array.from({ length: 1_000 }, (_, index) => ({ id: `padding-${index}`, at: index, role: "bot", kind: "text", text: "x".repeat(9_000), parentId: null } as const));
  const scan = vi.spyOn(f.store, "boundedActivePath").mockImplementation(thread => [...filler, ...(thread === other ? [question, answer] : [f.q, f.a])]);
  try { expect((await f.call()).data.lessons).toEqual([]); }
  finally { scan.mockRestore(); }
  expect((await f.call()).data.lessons).toHaveLength(2);
});

it("does not let an acknowledgment to a bot pause unrelated lessons", async () => {
  const f = await fixture();
  const bot = f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "A bot message." });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Thanks!", replyToId: bot.id });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Could you send the invoice?", replyToId: bot.id });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Please send the revised document.", replyToId: bot.id });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Please check this.\nhttps://example.test", replyToId: bot.id });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "x".repeat(2_001), replyToId: bot.id });
  const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(view.incompleteSources).toBeUndefined();
  expect(view.examples.some(entry => entry.message === f.a.id)).toBe(true);
  expect(view.examples.some(entry => entry.text === "Please send the revised document.")).toBe(true);
});

it("uses the same parent proof for review suggestions and saves", async () => {
  const f = await fixture();
  const bot = f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "A bot message." });
  const parent = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Please review the schedule.", replyToId: bot.id });
  const answer = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Q: Which day?\nA: Wednesday afternoon.", replyToId: parent.id });
  const candidate = (await f.call("/learning")).data.examples.find(entry => entry.message === answer.id)!;
  expect(candidate?.digest).toBeDefined();
  const result = await f.call("/lessons", { ...f.version(), saveAsLesson: true, question: "Which day?", answer: "Wednesday afternoon.", example: { thread: f.thread, message: answer.id, digest: candidate.digest } });
  expect(result.status).toBe(200);
});

it("preserves an approved bot-reply lesson when its source is patched unchanged", async () => {
  const f = await fixture();
  const bot = f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "A bot message." });
  const line = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Please review the schedule.", replyToId: bot.id });
  const source = twinSourceIndex([{ thread: f.thread, message: line.id, text: line.text!, ts: line.at, replyToId: bot.id }])(f.thread, line.id)!;
  const trusted = createAiTwinStore(f.dir, "fixture", sources => new Set(sources.map(item => item.digest)));
  trusted.saveLesson({ ...f.version(), saveAsLesson: true, question: "What should I review?", answer: "The schedule.", example: { thread: f.thread, message: line.id, digest: source.digest } }, source);
  f.store.patchMessage(f.thread, line.id, { text: line.text });
  expect((await f.call()).data.lessons.some(lesson => lesson.question === "What should I review?")).toBe(true);
});

it("does not run a full ownership scan when complete history exceeds the budget", async () => {
  const f = await fixture();
  f.policy.completeHistory = true;
  f.ownerThread.mockClear();
  const spy = vi.spyOn(f.store, "boundedActivePath").mockReturnValue(null);
  try {
    const result = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    expect(result.incompleteSources).toEqual([f.thread]);
    expect(f.ownerThread).not.toHaveBeenCalled();
    expect(spy).toHaveBeenCalledWith(f.thread, 2_000, 16_384, true, expect.any(Function), false, undefined);
  } finally { spy.mockRestore(); }
});

it("fails closed when bounded ownership evidence is absent", async () => {
  const f = await fixture();
  f.policy.completeHistory = true;
  f.ownerThread.mockClear();
  const spy = vi.spyOn(f.store, "boundedActivePath").mockReturnValue([f.q, f.a]);
  try {
    const result = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    expect(result.examples).toEqual([]);
    expect(result.incompleteSources).toContain(f.thread);
    expect(f.ownerThread).not.toHaveBeenCalled();
  } finally { spy.mockRestore(); }
});

it("rejects a stale review before reading its source history", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  const path = vi.spyOn(f.store, "activePath");
  try {
    const result = await f.call("/lessons", { ...f.approved, revision: f.version().revision + 1 });
    expect(result.status).toBe(409);
    expect(path).not.toHaveBeenCalled();
  } finally { path.mockRestore(); }
});

it("lists learning with saved lessons without loading unbounded history", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  const path = vi.spyOn(f.store, "activePath");
  try {
    expect((await f.call("/learning")).status).toBe(200);
    expect(path).not.toHaveBeenCalled();
  } finally { path.mockRestore(); }
});

it("releases an explicitly selected history that fits each fresh preview snapshot", async () => {
  const f = await fixture(false, undefined, false, { closeConnections: true });
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  const at = Date.now(), text = "x".repeat(9_000);
  f.store.appendLinkedMessages(f.thread, Array.from({ length: 450 }, (_, i) => ({
    sourceId: String(i), message: { at: at + i, role: "bot", kind: "text", text },
  })));
  const request = { ...f.version(), question: f.approved.question };
  expect((await f.call("/lookup", request)).data.lesson?.answer).toBe(f.approved.answer);
  const key = (await f.call()).data.preview!.key;
  expect((await f.call("/preview", { ...request, key, useProvider: true, useMemory: true })).status).toBe(200);
  expect(f.writer).toHaveBeenCalledOnce();
});

it("hides saved lessons when source ownership cannot be checked within the budget", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  f.policy.completeHistory = true;
  const bounded = vi.spyOn(f.store, "boundedActivePath").mockReturnValue(null);
  const path = vi.spyOn(f.store, "activePath");
  try {
    const response = await f.call();
    expect(response.data.lessons).toEqual([]);
    expect(response.data.unavailableLessonIds).toHaveLength(1);
    expect(path).not.toHaveBeenCalled();
  } finally { bounded.mockRestore(); path.mockRestore(); }
});

it("checks saved lessons on long active paths without offering new suggestions", async () => {
  const f = await fixture(false, undefined, false, { closeConnections: true });
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  appendBotHistory(f.store, f.thread, 2_000);
  expect((await f.call()).data.lessons).toHaveLength(1);
  expect(((await f.call("/learning")).data as unknown as AiTwinLearningView).incompleteSources).toContain(f.thread);
  f.policy.visible = false;
  expect((await f.call()).data.lessons).toEqual([]);
  f.policy.visible = true;
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Follow the other branch.", parentId: f.q.id });
  expect((await f.call()).data.lessons).toEqual([]);
});

it("retains a valid saved lesson after an unrelated oversized bot reply", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "x".repeat(20_000) });
  expect((await f.call()).data.lessons).toHaveLength(1);
  f.policy.completeHistory = true;
  expect((await f.call()).data.lessons).toEqual([]);
  f.policy.completeHistory = false;
  f.store.patchMessage(f.thread, f.a.id, { text: "The schedule has changed." });
  expect((await f.call()).data.lessons).toEqual([]);
});

it("does not apply style evidence hidden by the bounded learning view", async () => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Please explain this using simple and concise language." });
  f.store.appendMessage(f.thread, { role: "bot", kind: "text", text: "x".repeat(20_000) });
  const learning = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(learning.style).toBeUndefined();
  const view = (await f.call()).data;
  const response = await f.call("/preview", { ...f.version(), useProvider: true, key: view.preview!.key, question: "How should we reply?", useMemory: true });
  expect(response.status).toBe(200);
  expect(f.writer).toHaveBeenCalledOnce();
  expect(f.writer.mock.calls[0]![0]).not.toContain("observedWritingHabits");
});

it("verifies ownership from bounded complete history without loading the transcript", async () => {
  const f = await fixture();
  f.policy.completeHistory = true;
  f.ownerThread.mockClear();
  const fullRead = vi.spyOn(f.store, "messagesFor");
  try {
    const response = await f.call("/learning");
    expect(response.status).toBe(200);
    expect(f.ownerThread).toHaveBeenCalledWith(f.thread, expect.arrayContaining([expect.objectContaining({ id: f.q.id }), expect.objectContaining({ id: f.a.id })]));
    expect(fullRead).not.toHaveBeenCalled();
  } finally { fullRead.mockRestore(); }
});

it("requests a profile refresh if any selected source is incomplete", async () => {
  const f = await fixture();
  const other = f.store.createBot({ name: "Other" }).threadId;
  f.store.appendMessage(other, { role: "user", kind: "text", text: "Another private statement." });
  f.disk.setLearning({ ...f.version(), thread: other, enabled: true });
  const original = f.store.boundedActivePath.bind(f.store);
  const bounded = vi.spyOn(f.store, "boundedActivePath").mockImplementation((thread, ...args) => thread === other ? null : original(thread, ...args));
  try {
    const result = await f.call("/lessons", { ...f.approved, ...f.version() });
    expect(result.status).toBe(409);
    expect(result.data).toMatchObject({ error: "twin_source_incomplete" });
  } finally { bounded.mockRestore(); }
});

it("keeps a saved lesson private when FAQ expansion exceeds the evidence budget", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  const faq = Array.from({ length: 120 }, (_, i) => `Q: ${i}?\nA: Yes.`).join("\n");
  for (let i = 0; i < 35; i++) f.store.appendMessage(f.thread, { role: "user", kind: "text", text: faq });
  expect((await f.call()).data.lessons).toEqual([]);
  expect(f.disk.conversationSources()).toHaveLength(1);
  expect(((await f.call("/learning")).data as unknown as AiTwinLearningView).incompleteSources).toContain(f.thread);
});

it("rejects conflicting reviews without loading the unbounded transcript", async () => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Every Monday morning.", replyToId: f.q.id });
  const path = vi.spyOn(f.store, "activePath");
  try {
    const result = await f.call("/lessons", f.approved);
    expect(result.status).toBe(409);
    expect(result.data).toMatchObject({ error: "twin_source_review_needed" });
    expect(path).not.toHaveBeenCalled();
  } finally { path.mockRestore(); }
});

it.each(["The date is Monday. Can you confirm?", "The date is Monday: can you confirm?", "If paying by card the deadline is Monday, can you confirm?", "When paying by card the deadline is Monday, OK? Can you confirm?"])("rejects a reviewed lesson when a reply includes a conflicting statement and a question: %s", async text => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text, replyToId: f.q.id });
  const learning = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(learning.incompleteSources).toContain(f.thread);
  expect(learning.examples).toEqual([]);
  const result = await f.call("/lessons", f.approved);
  expect(result.status).toBe(409);
  expect(result.data).toMatchObject({ error: "twin_source_incomplete" });
});

it("rejects an edited review question even beyond the displayed conflict limit", async () => {
  const f = await fixture();
  for (let i = 0; i < 13; i++) {
    f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `Q: Topic ${i}?\nA: First answer.` });
    f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `Q: Topic ${i}?\nA: Other answer.` });
  }
  const result = await f.call("/lessons", { ...f.approved, question: "Topic 0?" });
  expect(result.status).toBe(409);
  expect(result.data).toMatchObject({ error: "twin_source_review_needed" });
});

it("reuses a bounded source snapshot when no suggestion can be offered", async () => {
  const f = await fixture();
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Every Monday morning.", replyToId: f.q.id });
  const scan = vi.spyOn(f.store, "boundedActivePath");
  try {
    const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    expect(view.examples).toEqual([]);
    expect(scan).toHaveBeenCalledTimes(1);
  } finally { scan.mockRestore(); }
});

it("requires a profile refresh when source authority disappears during review", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  f.policy.source = false;
  const result = await f.call("/lessons", { ...f.approved, ...f.version() });
  expect(result.status).toBe(409);
  expect(result.data).toMatchObject({ error: "twin_source_unavailable" });
  expect((await f.call()).data.lessons).toEqual([]);
});

it("keeps an approved source containing package-version syntax available", async () => {
  const f = await fixture();
  const answer = "Install widget@latest before opening it.";
  f.store.patchMessage(f.thread, f.a.id, { text: answer });
  const example = (await f.call("/learning")).data.examples.find(item => item.message === f.a.id)!;
  expect(example).toBeDefined();
  const saved = await f.call("/lessons", { ...f.approved, ...f.version(), answer, example: { ...f.approved.example, digest: example.digest } });
  expect(saved.status).toBe(200);
  expect((await f.call()).data.lessons[0]?.answer).toBe(answer);
});

it("withholds credential fragments and identifies their source until learning is revoked", async () => {
  const f = await fixture();
  const fixtureSecret = "-----BEGIN PRIVATE KEY-----\nsynthetic-private-fragment\n-----END PRIVATE KEY-----";
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `Q: ${fixtureSecret}\nA: Not for sharing.` });
  const response = await f.call("/learning");
  const learning = response.data as unknown as AiTwinLearningView;
  expect(learning.examples).toEqual([]);
  expect(learning.incompleteSources).toEqual([f.thread]);
  expect(JSON.stringify(learning)).not.toContain("synthetic-private-fragment");
  expect((await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH")).status).toBe(200);
  expect((await f.call("/learning")).data.examples).toEqual([]);
});

it("withholds recognizable PINs from conversation learning examples", async () => {
  const f = await fixture();
  const question = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "What is the code for the fixture?" });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "My PIN is 1234", replyToId: question.id });
  const result = await f.call("/learning");
  expect(result.status).toBe(200);
  // A random conversation UUID may contain the four fixture digits.
  const visible = JSON.stringify(result.data, (_key, value) => value === f.thread ? "<conversation>" : value);
  expect(visible).not.toContain("1234");
  expect((result.data as unknown as AiTwinLearningView).incompleteSources).toContain(f.thread);
});

it("does not expose a legacy credential through inbox, room or paired-phone recall", async () => {
  const f = await fixture(), file = join(f.dir, "ai-twin", "profile.json"), raw = JSON.parse(readFileSync(file, "utf8"));
  const id = randomUUID(), question = "When does it open?";
  raw.twin.lessons = [{ id, question, answer: "My PIN is 1234", source: "owner", origin: "manual", updatedAt: 1 }];
  raw.twin.controls.delegations = [{ room: "shared", lesson: id }];
  raw.twin.controls.phone = true;
  writeFileSync(file, JSON.stringify(raw), { mode: 0o600 });
  expect((await f.call("/inbox-exact-lessons")).data.lessons).toEqual([]);
  expect(f.disk.roomReply("shared", question)).toBeUndefined();
  expect((await f.call()).data.unavailableLessonIds).toContain(id);
  f.policy.phone = true;
  expect((await f.call("/lookup", { ...f.version(), question })).data.lesson).toBeNull();
});

it("binds both reviewed messages independently of edited lesson text and later acquisition choices", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", { ...f.approved, example: { thread: f.thread, message: f.a.id } })).status).toBe(409);
  const saved = await f.call("/lessons", f.approved);
  expect(saved.data.lessons[0]).toMatchObject({ origin: "conversation", answer: f.approved.answer });
  expect(JSON.stringify(saved.data.lessons)).not.toContain(f.q.id);
  const lesson = saved.data.lessons[0]!.id;
  expect((await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH")).status).toBe(200);
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson?.id).toBe(lesson);
  expect((await f.call("/inbox-exact-lessons")).data.lessons).toEqual([]);
  expect(() => f.disk.setDelegation({ ...f.version(), room: "private-room", lesson, enabled: true })).toThrow();
  await f.call("/phone", { ...f.version(), enabled: true }, "PATCH");
  f.policy.phone = true;
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson?.id).toBe(lesson);
  f.policy.source = false;
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson).toBeNull();
  f.policy.phone = false;
  expect((await f.call()).data.unavailableLessonIds).toEqual([lesson]);
  expect(JSON.stringify((await f.call()).data)).not.toContain(f.approved.answer);
  const manual = await f.call("/lessons", { ...f.version(), saveAsLesson: true, question: f.approved.question, answer: "Manual replacement." });
  expect(manual.status).toBe(200);
  expect((await f.call("/inbox-exact-lessons")).data.lessons.map((entry: { answer: string }) => entry.answer)).toEqual(["Manual replacement."]);
  f.policy.source = true;
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson).toBeNull();
});

it("rejects a proposal if its parent changed before approval, even when the edited Q&A still fits", async () => {
  const f = await fixture();
  f.store.patchMessage(f.thread, f.q.id, { text: "When are shipments inspected?" });
  const current = (await f.call("/learning")).data.examples[0]!;
  expect(current.message).toBe(f.a.id);
  expect(current.digest).not.toBe(f.approved.example.digest);
  expect((await f.call("/lessons", f.approved)).status).toBe(409);
  expect((await f.call("/lessons", { ...f.approved, example: { ...f.approved.example, digest: current.digest } })).status).toBe(200);
});

it("retains approved evidence beyond the rolling list of twelve suggestions", async () => {
  const f = await fixture();
  expect((await f.call("/lessons", f.approved)).status).toBe(200);
  for (let i = 0; i < 15; i++) f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `Q: What is fixture step ${i}?\nA: The owner describes fixture step ${i}.` });
  expect((await f.call("/learning")).data.examples.some(example => example.message === f.a.id)).toBe(false);
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson?.answer).toBe(f.approved.answer);
});

it.each(["question", "answer", "hold", "clear"])("discards an approved derivative on %s change, even after original evidence returns", async mode => {
  const f = await fixture();
  const approved = await f.call("/lessons", f.approved);
  expect(approved.status).toBe(200);
  if (mode === "clear") {
    f.store.clearTaskMessages(f.bot.id, f.thread);
    f.store.importTranscript(f.thread, [f.q, f.a], f.a.id, []);
  } else if (mode === "hold") {
    f.store.patchMessage(f.thread, f.q.id, { workBotReviewHold: true });
    f.store.patchMessage(f.thread, f.q.id, { workBotReviewHold: undefined });
  } else {
    const line = mode === "question" ? f.q : f.a;
    const text = line.text;
    f.store.patchMessage(f.thread, line.id, { text: "The approved source changed." });
    f.store.patchMessage(f.thread, line.id, { text });
  }
  expect((await f.call()).data.lessons).toEqual([]);
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson).toBeNull();
  expect(readFileSync(join(f.dir, "ai-twin/profile.json"), "utf8")).not.toContain(f.approved.answer);
});

it("returns a semantic miss without sending a translation when the only permitted lesson was checked", async () => {
  const f = await fixture();
  const view = (await f.call("/lessons",f.approved)).data;
  f.writer.mockResolvedValue("NONE");
  const result = await f.call("/lookup",{
    ...f.version(), useProvider:true, key:view.preview!.key, question:"How often do we inspect units?",
  });
  expect(result).toMatchObject({status:200,data:{lesson:null}});
  expect(f.writer).toHaveBeenCalledTimes(1);
});

it.each(["semantic", "draft", "phone"])("rechecks the source after the first provider call for %s", async mode => {
  const f = await fixture();
  const view = (await f.call("/lessons", f.approved)).data as AiTwinView;
  if (mode === "phone") {
    expect((await f.call("/phone", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
    f.policy.phone = true;
  }
  let started!: () => void, finish!: (reply: string) => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  f.writer.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; started(); }));
  const request = f.call(mode === "semantic" ? "/lookup" : "/preview", {
    ...f.version(), useProvider: true, key: view.preview!.key,
    ...(mode !== "semantic" ? { question: f.approved.question, useMemory: true } : { question: "How often do we inspect units?" }),
  });
  await running;
  if (mode === "phone") f.host.revokeDevice("fixture");
  else f.policy.visible = false;
  finish(mode === "semantic" ? "0" : "A now-unavailable private draft.");
  const response = await request;
  expect(response).toMatchObject({ status: 409, data: { error: "twin_changed" } });
  expect(f.writer).toHaveBeenCalledTimes(1);
});

it.each([undefined, "manual"])("quarantines version-one Q&A and old grants, even with an untrusted origin of %s", async origin => {
  const f = await fixture();
  const file = join(f.dir, "ai-twin/profile.json");
  const old = JSON.parse(readFileSync(file, "utf8"));
  const legacyId = randomUUID();
  old.schemaVersion = 1;
  old.twin.lessons = [{ id: legacyId, question: "Private legacy question?", answer: "Private legacy answer.", source: "owner", updatedAt: 1, allowProvider: true, origin }];
  old.twin.controls.delegations = [{ room: "fixture", lesson: legacyId }];
  const original = JSON.stringify(old);
  writeFileSync(file, original, { mode: 0o600 });
  for (let i = 0; i < 2; i++) {
    const reopened = createAiTwinStore(f.dir, "fixture");
    expect(reopened.get()).toMatchObject({ lessons: [], unavailableLessonIds: [legacyId], controls: { delegations: [] } });
    expect(reopened.roomReply("fixture", "Private legacy question?")).toBeUndefined();
  }
  expect((await f.call("/inbox-exact-lessons")).data.lessons).toEqual([]);
  expect(readFileSync(file, "utf8")).toBe(original);
  expect((await f.call("/lessons", { ...f.version(), lessonId: legacyId }, "DELETE")).status).toBe(200);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ schemaVersion: 2, twin: { lessons: [] } });
});

it("ignores an existing broad grant without reading histories when the host lacks automatic learning", async () => {
  const f = await fixture();
  f.disk.setLearning({ ...f.version(), thread: f.thread, enabled: false });
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  const history = vi.spyOn(f.store, "activePath");
  expect((await f.call()).data.canEnableAllPersonal).toBeUndefined();
  expect((await f.call("/learning")).data.examples).toEqual([]);
  expect(history).not.toHaveBeenCalled();
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH")).status).toBe(403);
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: false }, "PATCH")).status).toBe(200);
});

it("rechecks a future broad source for conflicts before saving an already reviewed answer", async () => {
  const visibleBots = new Set<string>();
  const f = await fixture(true, visibleBots);
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  const sender = { id: "fixture-owner", name: "Owner" };
  const future = f.store.createBot({ name: "Later conversation" });
  visibleBots.add(future.id);
  const question = f.store.appendMessage(future.threadId, { role: "user", kind: "text", text: f.q.text, sender });
  f.store.appendMessage(future.threadId, { role: "user", kind: "text", replyToId: question.id, text: "Every Monday morning.", sender });
  const path = vi.spyOn(f.store, "activePath");
  const result = await f.call("/lessons", { ...f.approved, ...f.version() });
  expect(result.status).toBe(409);
  expect(result.data).toMatchObject({ error: "twin_source_review_needed" });
  expect(path).not.toHaveBeenCalled();
  expect(f.disk.get().lessons).toEqual([]);
});

it("resumes broad discovery without reading histories until it has checked every candidate", async () => {
  const f = await fixture(true);
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  for (let i = 0; i < 34; i++) {
    const bot = f.store.createBot({ name: "Outside" });
    f.store.patchTask(bot.id, bot.threadId, { outside: true });
  }
  const bounded = vi.spyOn(f.store, "boundedActivePath");
  const first = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(first).toMatchObject({ personalDiscovery: "scanning", examples: [] });
  expect(first.style).toBeUndefined();
  expect(bounded).not.toHaveBeenCalled();
  const ready = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(ready.personalDiscovery).toBeUndefined();
  expect(ready.examples.some(example => example.message === f.a.id)).toBe(true);
  f.policy.source = false;
  expect((await f.call("/learning")).data.examples).toEqual([]);
});

it("withholds partial suggestions and style when broad discovery exceeds its capacity", async () => {
  const f = await fixture(true);
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  for (let i = 0; i < 33; i++) f.store.createBot({ name: "Additional source" });
  const bounded = vi.spyOn(f.store, "boundedActivePath");
  await f.call("/learning");
  const result = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(result).toMatchObject({ personalDiscovery: "too_large", examples: [] });
  expect(result.style).toBeUndefined();
  expect(bounded).not.toHaveBeenCalled();
  expect((await f.call("/lessons", { ...f.approved, ...f.version() })).status).toBe(409);
});

it("rechecks task flags, labels and visibility after a discovery page", async () => {
  const f = await fixture(true);
  f.disk.setLearning({ ...f.version(), thread: f.thread, enabled: false });
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  for (let i = 0; i < 33; i++) {
    const bot = f.store.createBot({ name: "Outside" });
    f.store.patchTask(bot.id, bot.threadId, { outside: true });
  }
  const inspect = async () => (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect((await inspect()).personalDiscovery).toBe("scanning");
  f.store.patchTask(f.bot.id, f.thread, { title: "Now external", outside: true });
  expect((await inspect()).personalDiscovery).toBe("scanning");
  expect((await inspect()).conversations).toEqual([]);
  f.store.patchTask(f.bot.id, f.thread, { title: "Current label", outside: undefined });
  await inspect();
  f.policy.visible = false;
  expect((await inspect()).examples).toEqual([]);
  f.policy.visible = true;
  expect((await inspect()).conversations).toEqual([{ id: f.thread, label: "Fixture · Current label" }]);
});

it("processes source evidence in batches and withdraws cached evidence after edits or lost ownership", async () => {
  const f = await fixture(true);
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  for (let i = 0; i < 7; i++) f.store.createBot({ name: "Other source" });
  const inspect = async () => (await f.call("/learning")).data as unknown as AiTwinLearningView;
  let result = await inspect();
  expect(result).toMatchObject({ personalDiscovery: "scanning", examples: [] });
  expect(result.style).toBeUndefined();
  for (let i = 0; i < 20 && result.personalDiscovery === "scanning"; i++) result = await inspect();
  expect(result.personalDiscovery).toBeUndefined();
  expect(result.examples.some(example => example.message === f.a.id)).toBe(true);
  f.policy.source = false;
  expect((await inspect()).examples).toEqual([]);
  f.policy.source = true;
  f.store.patchMessage(f.thread, f.a.id, { text: "First Wednesday of the month." });
  result = await inspect();
  for (let i = 0; i < 20 && result.personalDiscovery === "scanning"; i++) result = await inspect();
  expect(result.examples.find(example => example.message === f.a.id)?.text).toContain("First Wednesday");
  expect(JSON.stringify(result.examples)).not.toContain("third Tuesday");
});

it.each([true, false])("verifies historical authors before learning a complete recent path (fresh marker=%s)", async fresh => {
  const f = await fixture(true);
  f.policy.completeHistory = true;
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  const bot = f.store.createBot({ name: "Archive" });
  let parent: string | null = null;
  const old = Array.from({ length: 2_100 }, () => {
    const id = randomUUID();
    const line = { ...f.q, id, parentId: parent, text: "Earlier private context." };
    parent = id;
    return line;
  });
  f.store.importTranscript(bot.threadId, old, old.at(-1)!.id, []);
  if (fresh) startFresh(f.store, bot.id, bot.threadId);
  const question = f.store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "When do parcels arrive?", sender: f.q.sender, ...(!fresh && { parentId: null }) });
  const answer = f.store.appendMessage(bot.threadId, { role: "user", kind: "text", replyToId: question.id, text: "Every Friday at noon.", sender: f.q.sender });
  const cold = new Store(() => ({ instanceId: "fixture", model: "fixture" }));
  let coldPage = cold.twinOwnerHistoryPage(bot.threadId, undefined, 128);
  expect(coldPage?.next?.source).toBe("sqlite");
  let coldCount = coldPage?.messages.length ?? 0;
  while (coldPage?.next) {
    coldPage = cold.twinOwnerHistoryPage(bot.threadId, coldPage.next, 128);
    coldCount += coldPage?.messages.length ?? 0;
  }
  expect(coldCount).toBe(f.store.messagesFor(bot.threadId).length);
  expect(coldCount).toBeGreaterThanOrEqual(old.length + (fresh ? 3 : 2));
  expect(cold.boundedRecentTwinPath(bot.threadId, 256)?.at(-1)?.id).toBe(answer.id);
  const page = vi.spyOn(f.store, "twinOwnerHistoryPage");
  const full = vi.spyOn(f.store, "activePath");
  const inspect = async () => (await f.call("/learning")).data as unknown as AiTwinLearningView;
  let result = await inspect();
  expect(result).toMatchObject({ personalDiscovery: "scanning", examples: [] });
  for (let i = 0; i < 40 && result.personalDiscovery === "scanning"; i++) result = await inspect();
  expect(page.mock.calls.length).toBeGreaterThan(10);
  const example = result.examples.find(entry => entry.message === answer.id);
  expect(example?.digest).toBeTruthy();
  expect(JSON.stringify(result.examples)).not.toContain("Earlier private context.");
  expect(full).not.toHaveBeenCalled();
  const saved = await f.call("/lessons", { ...f.approved, ...f.version(), question: "When do parcels arrive?", answer: "Every Friday at noon.",
    example: { thread: bot.threadId, message: answer.id, digest: example!.digest } });
  expect(saved.status).toBe(200);
  expect(saved.data.lessons.some(lesson => lesson.answer === "Every Friday at noon.")).toBe(true);
  f.store.patchMessage(bot.threadId, old[0]!.id, { sender: { id: "former-guest", name: "Guest" } });
  result = await inspect();
  for (let i = 0; i < 40 && result.personalDiscovery === "scanning"; i++) result = await inspect();
  expect(result.examples.some(entry => entry.thread === bot.threadId)).toBe(false);
  expect((await f.call()).data.lessons.some(lesson => lesson.answer === "Every Friday at noon.")).toBe(false);
}, 30_000);

it.each([false, true])("withdraws a warmed answer when a mutable redaction policy starts masking it (versioned=%s)", async versioned => {
  const f = await fixture(true);
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  let masked = false;
  const release = addHeldSecretScrubber(text => masked ? text.replaceAll("third Tuesday", "••••••") : text,
    versioned ? () => Number(masked) : undefined);
  try {
    expect(JSON.stringify((await f.call("/learning")).data.examples)).toContain("third Tuesday");
    masked = true;
    expect(JSON.stringify((await f.call("/learning")).data.examples)).not.toContain("third Tuesday");
    const result = await f.call("/lessons", { ...f.approved, ...f.version() });
    expect(result.status).toBe(409);
  } finally { release(); }
});

it("rechecks a compact authority witness on a warm read without reading the transcript again", async () => {
  const f = await fixture(true);
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  expect((await f.call("/learning")).data.examples.some(e => e.message === f.a.id)).toBe(true);
  const path = vi.spyOn(f.store, "boundedActivePath");
  expect((await f.call("/learning")).data.examples.some(e => e.message === f.a.id)).toBe(true);
  expect(path).not.toHaveBeenCalled();
  f.policy.source = false;
  expect((await f.call("/learning")).data.examples).toEqual([]);
});

it.each(["consistent", "evicted", "conflict", "oversize", "fork", "guest", "unresolved"])("checks linear history across pages (%s)", async scenario => {
  const f = await fixture(true);
  f.policy.completeHistory = true;
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  let parent = f.a.id;
  const filler = Array.from({ length: scenario === "consistent" ? 20_000 : 2_100 }, (_, i) => {
    const id = randomUUID();
    const user = (scenario === "oversize" && i < 128) || (scenario === "guest" && i === 100);
    const row = { id, parentId: scenario === "fork" && i === 155 ? f.q.id : parent, at: i,
      role: user ? "user" as const : "bot" as const, kind: "text" as const, text: "Background.",
      ...(user && { sender: scenario === "guest" ? { id: "former-guest", name: "Guest" } : f.q.sender }) };
    parent = id;
    return row;
  });
  const reply = { ...f.a, id: randomUUID(), parentId: parent,
    replyToId: scenario === "unresolved" ? "missing-question" : f.q.id, text: "Every Monday morning." };
  const addReply = scenario === "conflict" || scenario === "unresolved";
  f.store.importTranscript(f.thread, addReply ? [...filler, reply] : filler, addReply ? reply.id : parent, []);
  let restarted = false;
  if (scenario === "evicted") {
    f.store.messagesFor(f.thread);
    const warm = f.store.twinOwnerHistoryPage.bind(f.store);
    const cold = new Store(() => ({ instanceId: "fixture", model: "fixture" }));
    vi.spyOn(f.store, "twinOwnerHistoryPage").mockImplementation((thread, cursor, limit) => {
      if (!cursor) return warm(thread, cursor, limit);
      const page = cold.twinOwnerHistoryPage(thread, cursor, limit);
      if (page && "restarted" in page && page.restarted) restarted = true;
      return page;
    });
  }
  const inspect = async () => (await f.call("/learning")).data as unknown as AiTwinLearningView;
  let view = await inspect();
  expect(view.personalDiscovery).toBe("scanning");
  expect(view.examples).toEqual([]);
  for (let n = 0; n < 180 && view.personalDiscovery === "scanning"; n++) view = await inspect();
  expect(view.personalDiscovery).not.toBe("scanning");
  const eligible = scenario === "consistent" || scenario === "evicted";
  expect(restarted).toBe(scenario === "evicted");
  expect(view.examples.some(entry => entry.message === f.a.id)).toBe(eligible);
  expect((await f.call("/lessons", { ...f.approved, ...f.version() })).status).toBe(eligible ? 200 : 409);
  expect(f.store.boundedRecentTwinPath(f.thread, 256)).toBeNull();
}, 30_000);

it("learns future desktop sends only while their local owner proof is valid", async () => {
  const f = await fixture(false, undefined, true);
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
  const futureBot = f.store.createBot({ name: "On this computer" });
  const future = futureBot.threadId;
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  desktopTwinProvenance.opened(owner, futureBot.id, future, f.host.desktopProofEpoch);
  const write = async (text: string, replyToId?: string) => {
    const sendId = randomUUID();
    const result = await desktopTwinProvenance.capture(owner, future, sendId, text, f.host.desktopProofEpoch, async () => ({
      ok: true, threadId: future, message: f.store.appendMessage(future, { role: "user", kind: "text", sendId, text, replyToId }),
    }));
    if (!("message" in result)) throw new Error("Missing desktop row");
    return result.message;
  };
  const question = await write("When do parcels arrive?");
  const answer = await write("Every Friday at noon.", question.id);
  expect(desktopTwinProvenance.proves(f.host.desktopProofEpoch()!, future, [answer])).toBe(true);
  const inspect = async () => (await f.call("/learning")).data.examples;
  const offered = (await inspect()).find(row => row.message === answer.id);
  expect(offered?.digest).toBeTruthy();
  expect((await inspect()).some(row => row.thread === f.thread)).toBe(false);
  const approval = { ...f.approved, ...f.version(), question: "When do parcels arrive?", answer: "Every Friday at noon.",
    example: { thread: future, message: answer.id, digest: offered!.digest } };
  expect((await f.call("/lessons", approval)).status).toBe(200);
  expect((await f.call()).data.lessons).toHaveLength(1);
  f.policy.databaseCurrent = false;
  expect((await f.call("/learning")).data).toMatchObject({ examples: [], personalDiscovery: "source_changed" });
  expect((await f.call("/lookup", { ...f.version(), question: approval.question })).data.lesson).toBeNull();
  f.policy.databaseCurrent = true;
  expect((await inspect()).some(row => row.digest === offered!.digest)).toBe(true);
  f.store.patchMessage(future, answer.id, { requestPending: false, turnId: "test-turn" });
  expect((await f.call()).data.lessons).toHaveLength(1);
  f.store.patchMessage(future, answer.id, { text: "Every Saturday." });
  f.store.patchMessage(future, answer.id, { text: "Every Friday at noon." });
  expect(await inspect()).toEqual([]);
  expect((await f.call()).data.lessons).toEqual([]);
});

it("checks every owner receipt when an eligible conversation exceeds 128 owner messages", async () => {
  const f = await fixture(false, undefined, true, { closeConnections: true });
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
  const bot = f.store.createBot({ name: "Long owner conversation" });
  const thread = bot.threadId;
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
  const write = async (text: string, replyToId?: string) => {
    const sendId = randomUUID();
    const result = await desktopTwinProvenance.capture(owner, thread, sendId, text, f.host.desktopProofEpoch, async () => ({
      ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", sendId, text, replyToId }),
    }));
    if (!("message" in result)) throw new Error("Missing desktop row");
    return result.message;
  };
  for (let n = 0; n < 130; n++) await write(`Owner note ${n}.`);
  const question = await write("When are deliveries dispatched?");
  const answer = await write("Every Friday at noon.", question.id);
  const learning = async () => (await f.call("/learning")).data;
  const offered = (await learning()).examples.find(row => row.message === answer.id);
  expect(offered?.digest).toBeTruthy();
  const approval = { ...f.version(), question: "When are deliveries dispatched?", answer: "Every Friday at noon.", saveAsLesson: true,
    example: { thread, message: answer.id, digest: offered!.digest } };
  expect((await f.call("/lessons", approval)).status).toBe(200);
  const fallback = vi.spyOn(f.store, "savedSourcePath");
  prepared("DELETE FROM desktop_twin_sends WHERE thread=? AND message=?").run(thread, answer.id);
  expect((await f.call()).data.lessons).toEqual([]);
  expect(fallback).not.toHaveBeenCalled();
  f.store.patchMessage(thread, answer.id, { text: "Every Monday." });
  expect((await learning()).examples.some(row => row.thread === thread)).toBe(false);
  expect((await f.call()).data.lessons).toEqual([]);
  expect(fallback).not.toHaveBeenCalled();
}, hostTimeout(30_000));

it("resumes desktop evidence across batches and rechecks a cached source after receipt loss", async () => {
  const f = await fixture(false, undefined, true, { closeConnections: true });
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  const setupEpoch = f.host.desktopProofEpoch();
  expect(setupEpoch).toBeTruthy();
  const sources: { thread: string; answer: string }[] = [];
  // Five sources span multiple source batches. Each has more than 128 genuine owner receipts.
  for (let source = 0; source < 5; source++) {
    const bot = f.store.createBot({ name: `Owner ${source}` }, { seedMessages: false });
    const thread = bot.threadId;
    desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
    const write = async (text: string, replyToId?: string, currentEpoch = f.host.desktopProofEpoch) => {
      const sendId = randomUUID();
      const result = await desktopTwinProvenance.capture(owner, thread, sendId, text, currentEpoch, async () => ({
        ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", sendId, text, replyToId }),
      }));
      if (!("message" in result)) throw new Error("Missing desktop row");
      return result.message;
    };
    for (let n = 0; n < 130; n++) await write(`Owner note ${source}-${n}.`, undefined, () => setupEpoch);
    const question = await write(`When does delivery ${source} arrive?`);
    const answer = await write(`Delivery ${source} arrives on Friday.`, question.id);
    expect(prepared("SELECT count(*) AS n FROM desktop_twin_sends WHERE thread=? AND epoch=? AND pending IS NULL").get(thread, setupEpoch!)?.n).toBe(132);
    sources.push({ thread, answer: answer.id });
  }
  const inspect = async () => (await f.call("/learning")).data as unknown as AiTwinLearningView;
  let view = await inspect();
  expect(view.personalDiscovery).toBe("scanning");
  for (let n = 0; n < 20 && view.personalDiscovery === "scanning"; n++) view = await inspect();
  expect(view.personalDiscovery).toBeUndefined();
  for (const source of sources) expect(view.examples.some(row => row.message === source.answer)).toBe(true);
  f.policy.source = false;
  expect((await inspect()).examples).toEqual([]);
  f.policy.source = true;
  prepared("DELETE FROM desktop_twin_sends WHERE thread=? AND message=?").run(sources[2]!.thread, sources[2]!.answer);
  view = await inspect();
  expect(view.examples.some(row => row.message === sources[2]!.answer)).toBe(false);
  prepared("DELETE FROM desktop_twin_sends WHERE thread=? AND message=?").run(sources[1]!.thread, sources[1]!.answer);
  view = await inspect();
  for (let n = 0; n < 20 && view.personalDiscovery === "scanning"; n++) view = await inspect();
  expect(view.personalDiscovery).toBeUndefined();
  expect(view.examples.some(row => row.message === sources[0]!.answer)).toBe(true);
  expect(view.examples.some(row => row.message === sources[1]!.answer || row.message === sources[2]!.answer)).toBe(false);
  for (const source of sources.slice(1)) {
    expect((await f.call("/learning", { ...f.version(), thread: source.thread, enabled: true }, "PATCH")).status).toBe(200);
  }
  view = await inspect();
  for (let n = 0; n < 20 && view.personalDiscovery === "scanning"; n++) view = await inspect();
  expect(view.personalDiscovery).toBeUndefined();
  for (const source of sources) expect(view.examples.some(row => row.message === source.answer)).toBe(true);
  f.policy.source = false;
  expect((await inspect()).examples).toEqual([]);
  f.policy.source = true;
  const boundary = sources[0]!;
  appendBotHistory(f.store, boundary.thread, 1_868);
  view = await inspect();
  for (let n = 0; n < 20 && view.personalDiscovery === "scanning"; n++) view = await inspect();
  expect(view.personalDiscovery).toBeUndefined();
  expect(view.examples.some(row => row.message === boundary.answer)).toBe(true);
  f.store.appendMessage(boundary.thread, { role: "bot", kind: "text", text: "One more message." });
  view = await inspect();
  for (let n = 0; n < 20 && view.personalDiscovery === "scanning"; n++) view = await inspect();
  expect(view.personalDiscovery).toBeUndefined();
  expect(view.examples.some(row => row.message === sources[0]!.answer)).toBe(true);
}, hostTimeout(180_000));

it("checks old and new corrections on a paged desktop transcript and revokes an orphaned receipt", async () => {
  const f = await fixture(false, undefined, true, { closeConnections: true });
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH");
  const bot = f.store.createBot({ name: "Linear history fixture" }, { seedMessages: false });
  const thread = bot.threadId;
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
  const write = async (text: string, replyToId?: string) => {
    const sendId = randomUUID();
    const result = await desktopTwinProvenance.capture(owner, thread, sendId, text, f.host.desktopProofEpoch, async () => ({
      ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", text, sendId, replyToId }),
    }));
    if (!("message" in result)) throw new Error("Missing accepted owner message");
    return result.message;
  };
  const inspect = async () => (await f.call("/learning")).data as unknown as AiTwinLearningView;
  const finish = async () => {
    let result = await inspect();
    for (let i = 0; i < 32 && result.personalDiscovery === "scanning"; i++) {
      expect(result.examples).toEqual([]);
      expect(result.style).toBeUndefined();
      result = await inspect();
    }
    expect(result.personalDiscovery).toBeUndefined();
    return result;
  };
  const q = await write("When do we dispatch boxes?");
  appendBotHistory(f.store, thread, 2_100);
  for (const kind of ["activity", "digest", "options"] as const) {
    f.store.appendMessage(thread, { role: "bot", kind, text: "PRIVATE_BOT_PAYLOAD" });
  }
  const a = await write("Every Friday at noon.", q.id);
  expect(f.store.desktopLinearEvidence(thread, a.id, new Set([q.id, a.id]), undefined, 32)).toBe("budget");
  const first = await inspect();
  expect(first).toMatchObject({ personalDiscovery: "scanning", examples: [] });
  const witness = desktopTwinProvenance.witness();
  f.policy.deviceGrant = "different-device";
  expect(await inspect()).toMatchObject({ personalDiscovery: "scanning", examples: [] });
  expect(desktopTwinProvenance.witness()).toBe(witness);
  f.host.clearPersonalEvidence();
  const complete = await finish();
  expect(JSON.stringify(complete)).not.toContain("PRIVATE_BOT_PAYLOAD");
  const offered = complete.examples.find(row => row.message === a.id)!;
  expect(offered).toMatchObject({ question: q.text, text: a.text });
  f.policy.deviceGrant = "revoked";
  f.policy.deviceAllowed = false;
  expect((await finish()).examples).toEqual([]);
  expect(desktopTwinProvenance.witness()).toBe(witness);
  f.policy.deviceAllowed = true;
  f.policy.deviceGrant = "re-paired-device";
  expect(await inspect()).toMatchObject({ personalDiscovery: "scanning", examples: [] });
  expect((await finish()).examples.some(row => row.digest === offered.digest)).toBe(true);
  const submitted = { ...f.version(), question: offered.question, answer: offered.text, allowProvider: true,
    saveAsLesson: true, example: { thread, message: a.id, digest: offered.digest } };
  expect((await f.call("/lessons", submitted)).status).toBe(200);
  expect((await f.call("/lookup", { ...f.version(), question: q.text })).data.lesson?.answer).toBe(a.text);
  const providerKey = (await f.call()).data.preview!.key;
  f.host.clearPersonalEvidence();
  const grounded = await f.call("/preview", { ...f.version(), useProvider: true, useMemory: true, key: providerKey, question: q.text });
  expect(grounded).toMatchObject({ status: 409, data: { error: "twin_source_verifying", verification: "scanning" } });
  expect(f.writer).not.toHaveBeenCalled();
  f.host.clearPersonalEvidence();
  const coldLookup = () => f.call("/lookup", { ...f.version(), question: q.text });
  expect((await coldLookup()).data).toMatchObject({ lesson: null, verification: "scanning" });
  let restored = false;
  for (let i = 0; i < 32 && !restored; i++) restored = (await coldLookup()).data.lesson?.answer === a.text;
  expect(restored).toBe(true);
  await write("Correction: Every Monday instead.", a.id);
  expect((await f.call("/lookup", { ...f.version(), question: q.text })).data.lesson).toBeNull();
  const corrected = await finish();
  expect(corrected.conflictingQuestions).toContain(q.text);
  expect(corrected.examples.some(row => row.message === a.id)).toBe(false);
  expect((await f.call("/lookup", { ...f.version(), question: q.text })).data.lesson).toBeNull();
  prepared("DELETE FROM desktop_twin_sends WHERE thread=? AND message=?").run(thread, q.id);
  expect((await finish()).examples).toEqual([]);
  expect((await f.call()).data.lessons).toEqual([]);
}, 30_000);

it("resumes a bounded saved profile and rechecks its proof during a grounded request", async () => {
  const f = await fixture(false, undefined, true, { closeConnections: true });
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH");
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  const answers: string[] = [];
  const sources: { thread: string; question: string; answer: string; anchor: string }[] = [];
  for (const name of ["Parcels", "Invoices", "Orders"]) {
    const bot = f.store.createBot({ name }, { seedMessages: false }), thread = bot.threadId;
    desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
    const question = `When do we process ${name}?`, answer = `Every Friday for ${name}.`;
    let anchor = "";
    for (let i = 0; i < 131; i++) {
      if (i === 130) appendBotHistory(f.store, thread, 1_240);
      const sendId = randomUUID(), text = i === 130 ? `Q: ${question}\nA: ${answer}` : "Confirmed.";
      const accepted = await desktopTwinProvenance.capture(owner, thread, sendId, text, f.host.desktopProofEpoch,
        async () => ({ ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", text, sendId }) }));
      if (!i && "message" in accepted) anchor = accepted.message.id;
      f.store.appendMessage(thread, { role: "bot", kind: "text", text: "Recorded." });
    }
    let offered: AiTwinLearningExample | undefined;
    for (let i = 0; i < 40 && !offered; i++) offered = (await f.call("/learning")).data.examples.find(example => example.question === question);
    expect(offered).toBeDefined();
    const saved = await f.call("/lessons", { ...f.version(), question, answer, allowProvider: true, saveAsLesson: true,
      example: { thread, message: offered!.message, digest: offered!.digest } });
    expect(saved.status, name + " " + JSON.stringify(saved.data)).toBe(200);
    sources.push({ thread, question, answer, anchor }); answers.push(answer);
  }
  f.host.clearPersonalEvidence();
  let view = (await f.call()).data;
  expect(view.savedVerification).toBe("scanning");
  for (let i = 0; i < 12 && view.savedVerification; i++) view = (await f.call()).data;
  expect(view.savedVerification).toBeUndefined();
  expect(view.lessons.map(lesson => lesson.answer).sort()).toEqual([...answers].sort());
  const source = sources[0]!;
  const preview = () => f.call("/preview", { ...f.version(), key: view.preview!.key, question: source.question, useMemory: true, useProvider: true });
  expect((await preview()).status).toBe(200);
  expect(f.writer.mock.calls.flat().join(" ")).toContain(source.answer);
  f.writer.mockClear();
  const other = sources[1]!, target = sources[2]!, sendId = randomUUID();
  const correction = `Q: ${target.question}\nA: Every Monday instead.`;
  await desktopTwinProvenance.capture(owner, other.thread, sendId, correction, f.host.desktopProofEpoch,
    async () => ({ ok: true, threadId: other.thread, message: f.store.appendMessage(other.thread, { role: "user", kind: "text", text: correction, sendId }) }));
  let conflict = await f.call("/lookup", { ...f.version(), question: target.question });
  expect(conflict.data.lesson).toBeNull();
  for (let i = 0; i < 15 && conflict.data.verification === "scanning"; i++) {
    conflict = await f.call("/lookup", { ...f.version(), question: target.question });
    expect(conflict.data.lesson).toBeNull();
  }
  expect(conflict.data.verification).toBeUndefined();
  await f.call("/preview", { ...f.version(), key: view.preview!.key, question: target.question, useMemory: true, useProvider: true });
  expect(f.writer.mock.calls.flat().join(" ")).not.toContain(target.answer);
  prepared("DELETE FROM desktop_twin_sends WHERE thread=? AND message=?").run(source.thread, source.anchor);
  const lookup = await f.call("/lookup", { ...f.version(), question: source.question });
  expect(lookup.data.lesson).toBeNull();
  await preview();
  expect(f.writer.mock.calls.flat().join(" ")).not.toContain(source.answer);
}, hostTimeout(120_000));

it("requires individual confirmation for older desktop answers and withdraws them when the source becomes external", async () => {
  const f = await fixture(false, undefined, true);
  f.store.appendMessage(f.thread, { role: "user", kind: "text", queueId: randomUUID(), relayed: true, text: "Queued delivery from elsewhere." });
  const review = await f.call("/learning");
  expect(review.data.examples).toHaveLength(1);
  expect(review.data.examples[0]).toMatchObject({ thread: f.thread, needsOwnerConfirmation: true });
  expect(review.data).not.toHaveProperty("style");
  expect((await f.call("/lessons", f.approved)).status).toBe(409);
  const confirmed = { ...f.approved, example: { ...f.approved.example, confirmMyAnswer: true } };
  expect((await f.call("/lessons", confirmed)).status).toBe(200);
  await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH");
  expect((await f.call("/learning")).data.examples[0]).toMatchObject({ needsOwnerConfirmation: true });
  f.store.patchTask(f.bot.id, f.thread, { outside: true });
  expect((await f.call("/learning")).data.examples).toEqual([]);
  expect((await f.call()).data.lessons).toEqual([]);
  expect((await f.call("/learning", { ...f.version(), thread: f.thread, enabled: true }, "PATCH")).status).toBe(400);
});

it("withholds a reviewed desktop answer when a relayed queued correction arrives", async () => {
  const f = await fixture(false, undefined, true);
  const approval = { ...f.approved, example: { ...f.approved.example, confirmMyAnswer: true } };
  f.store.appendMessage(f.thread, { role: "user", kind: "text", replyToId: f.a.id, queueId: randomUUID(), relayed: true, text: "Correction: Monday morning." });
  const review = (await f.call("/learning")).data as unknown as AiTwinLearningView;
  expect(review.incompleteSources).toContain(f.thread);
  expect(review.examples).toEqual([]);
  expect(JSON.stringify(review)).not.toContain("Monday morning");
  expect((await f.call("/lessons", approval)).data).toMatchObject({ error: "twin_source_incomplete" });
});

it.each(["active", "recovered"] as const)("suspends an approved desktop answer in lookup and preview after a queued correction (%s path)", async mode => {
  const f = await fixture(false, undefined, true);
  const approved = await f.call("/lessons", { ...f.approved, example: { ...f.approved.example, confirmMyAnswer: true } });
  expect(approved.status).toBe(200);
  const lesson = approved.data.lessons[0]!;
  if (mode === "recovered") vi.spyOn(f.store, "boundedActivePath").mockReturnValue(null);
  expect((await f.call("/lookup", { ...f.version(), question: lesson.question })).data.lesson?.id).toBe(lesson.id);
  f.store.appendMessage(f.thread, { role: "user", kind: "text", replyToId: f.a.id, queueId: randomUUID(), text: "Correction: Monday morning." });
  const profile = (await f.call()).data;
  const lookup = (await f.call("/lookup", { ...f.version(), question: lesson.question })).data;
  const preview = await f.call("/preview", { ...f.version(), key: profile.preview!.key, question: lesson.question, useMemory: true, useProvider: true });
  expect(preview.status).toBe(200);
  expect(preview.data.lesson).toBeUndefined();
  expect(f.writer.mock.calls.flat()).not.toEqual(expect.arrayContaining([expect.stringContaining(lesson.answer)]));
  expect(lookup.lesson).toBeNull();
  expect(profile.unavailableLessonIds).toContain(lesson.id);
});

it("withdraws an approved desktop answer when a second selected source contradicts it", async () => {
  const f = await fixture(false, undefined, true);
  const confirmed = { ...f.approved, example: { ...f.approved.example, confirmMyAnswer: true } };
  const approved = await f.call("/lessons", confirmed);
  expect(approved.status).toBe(200);
  const lesson = approved.data.lessons[0]!;
  const independent = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Q: Where are parcels stored?\nA: In the main warehouse." });
  const suggestion = (await f.call("/learning")).data.examples.find(example => example.message === independent.id)!;
  expect((await f.call("/lessons", { ...f.version(), question: suggestion.question, answer: suggestion.text, saveAsLesson: true,
    example: { thread: f.thread, message: independent.id, digest: suggestion.digest, confirmMyAnswer: true } })).status).toBe(200);
  const other = f.store.createBot({ name: "Second source" });
  await f.call("/learning", { ...f.version(), thread: other.threadId, enabled: true }, "PATCH");
  expect((await f.call("/lookup", { ...f.version(), question: lesson.question })).data.lesson?.id).toBe(lesson.id);
  f.store.appendMessage(other.threadId, { role: "user", kind: "text", text: "Q: When are units inspected?\nA: Every Monday instead." });
  const view = (await f.call()).data;
  const lookup = await f.call("/lookup", { ...f.version(), question: lesson.question });
  const preview = await f.call("/preview", { ...f.version(), key: view.preview!.key, question: lesson.question, useMemory: true, useProvider: true });
  expect(lookup.data.lesson).toBeNull();
  expect(preview.data.lesson).toBeUndefined();
  expect(view.unavailableLessonIds).toEqual([lesson.id]);
  expect(view.lessons.some(entry => entry.question === suggestion.question)).toBe(true);
  expect((await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH")).status).toBe(200);
  expect((await f.call("/lookup", { ...f.version(), question: lesson.question })).data.lesson).toBeNull();
  expect(f.writer.mock.calls.flat()).not.toEqual(expect.arrayContaining([expect.stringContaining(lesson.answer)]));
});

it("validates selected older histories once per thread when the automatic grant adds no sources", async () => {
  const f = await fixture(false, undefined, true);
  const confirmed = { ...f.approved, example: { ...f.approved.example, confirmMyAnswer: true } };
  expect((await f.call("/lessons", confirmed)).status).toBe(200);
  for (let index = 0; index < 3; index++) {
    const bot = f.store.createBot({ name: "Earlier history " + index });
    const rows = Array.from({ length: 1_400 }, (_, n) => ({ id: "m" + n, at: n, role: "bot" as const, kind: "text" as const,
      text: "Acknowledged.", parentId: n ? "m" + (n - 1) : null }));
    f.store.importTranscript(bot.threadId, rows, rows.at(-1)!.id, []);
    f.disk.setLearning({ ...f.version(), thread: bot.threadId, enabled: true });
  }
  f.disk.setAllPersonal({ ...f.version(), enabled: true });
  const reads = vi.spyOn(f.store, "boundedActivePath");
  expect((await f.call()).data.lessons).toHaveLength(1);
  expect(reads).toHaveBeenCalledTimes(4);
  expect((await f.call("/learning")).data.examples.some(example => example.message === f.a.id)).toBe(true);
});

it.each([true, false])("withholds an approved answer after a direct same-source correction (selected=%s)", async selected => {
  const f = await fixture(false, undefined, true);
  const confirmed = { ...f.approved, example: { ...f.approved.example, confirmMyAnswer: true } };
  const approved = (await f.call("/lessons", confirmed)).data;
  expect(approved.lessons).toHaveLength(1);
  if (!selected) f.disk.setLearning({ ...f.version(), thread: f.thread, enabled: false });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Q: When are units inspected?\nA: Every Monday instead." });
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson).toBeNull();
  expect((await f.call()).data.unavailableLessonIds).toEqual([approved.lessons[0]!.id]);
});

it.each([false, true])("recovers a confirmed desktop lesson through long bot-only continuations (second source=%s)", async secondSource => {
  // The synchronous history writes can outlast the local HTTP keep-alive timeout.
  const f = await fixture(false, undefined, true, { closeConnections: true });
  const confirmed = { ...f.approved, example: { ...f.approved.example, confirmMyAnswer: true } };
  const approved = (await f.call("/lessons", confirmed)).data;
  expect(approved.lessons).toHaveLength(1);
  const other = secondSource ? f.store.createBot({ name: "Another private history" }) : undefined;
  if (other) f.disk.setLearning({ ...f.version(), thread: other.threadId, enabled: true });
  appendBotHistory(f.store, f.thread, 2_000);
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson?.id).toBe(approved.lessons[0]!.id);
  if (other) {
    f.store.appendMessage(other.threadId, { role: "user", kind: "text", text: "Q: When are units inspected?\nA: Every Monday instead." });
    expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson).toBeNull();
    f.store.clearTaskMessages(other.id, other.threadId);
    expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson?.id).toBe(approved.lessons[0]!.id);
  }
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "Q: When are units inspected?\nA: Every Monday instead." });
  expect((await f.call("/lookup", { ...f.version(), question: f.approved.question })).data.lesson).toBeNull();
});

it("allows individual review of an ordinary queued follow-up without treating the queue as owner proof", async () => {
  const f = await fixture(false, undefined, true);
  const row = f.store.appendMessage(f.thread, { role: "user", kind: "text", queueId: randomUUID(), sendId: randomUUID(),
    text: "Q: When do the vans leave?\nA: Every weekday at eight." });
  const review = (await f.call("/learning")).data;
  const candidate = review.examples.find(example => example.message === row.id)!;
  expect(candidate).toMatchObject({ question: "When do the vans leave?", needsOwnerConfirmation: true });
  const save = { ...f.version(), question: candidate.question, answer: candidate.text, saveAsLesson: true,
    example: { thread: f.thread, message: row.id, digest: candidate.digest } };
  expect((await f.call("/lessons", save)).status).toBe(409);
  expect((await f.call("/lessons", { ...save, example: { ...save.example, confirmMyAnswer: true } })).status).toBe(200);
  expect(review).not.toHaveProperty("style");
});

it.each(["paged", "many questions", "uncached", "cache full", "full profile", "mixed sources", "mixed retries", "unverified history"])("checks all authorized sources before grounded calls (%s)", async mode => {
  if (mode === "uncached" || mode === "cache full") {
    const cache = savedConflicts.createSavedConflictFacts();
    const factory = vi.spyOn(savedConflicts, "createSavedConflictFacts").mockReturnValue({ ...cache, put: () => false });
    onTestFinished(() => { factory.mockRestore(); });
  }
  const f = await fixture(false, undefined, true, { closeConnections: true });
  if (!mode.startsWith("mixed")) await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH");
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  const source = async (name: string, initial: string) => {
    const bot = f.store.createBot({ name }, { seedMessages: false });
    const thread = bot.threadId;
    desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
    const write = async (text: string) => {
      const sendId = randomUUID();
      return desktopTwinProvenance.capture(owner, thread, sendId, text, f.host.desktopProofEpoch, async () => ({
        ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", text, sendId }),
      }));
    };
    await write(initial);
    if (mode === "paged") appendBotHistory(f.store, thread, 2_050);
    return { thread, write };
  };
  const question = "When do we ship the parcels?", answer = "Every Friday at noon.";
  const unverified = mode === "unverified history" ? await source("Unverified history", "A signed introduction") : undefined;
  const a = await source("Shipping", "Q: " + question + "\nA: " + answer);
  const b = await source("Operations", "We prepare the packing slips at the warehouse.");
  const ready = async () => {
    let view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    for (let i = 0; i < 40 && view.personalDiscovery === "scanning"; i++) view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    return view;
  };
  const candidate = (await ready()).examples.find(row => row.thread === a.thread)!;
  expect(candidate?.text).toBe(answer);
  const submitted = await f.call("/lessons", { ...f.version(), question, answer, saveAsLesson: true, allowProvider: true,
    example: { thread: a.thread, message: candidate.message, digest: candidate.digest } });
  expect(submitted.status).toBe(200);
  const version = f.version(), key = (await f.call()).data.preview!.key;
  const lookup = () => f.call("/lookup", { ...version, question });
  const grounded = () => f.call("/preview", { ...version, question, key, useProvider: true, useMemory: true });
  expect((await lookup()).data.lesson?.answer).toBe(answer);
  if (mode !== "paged") {
    if (unverified) {
      const at = Date.now();
      f.store.appendLinkedMessages(unverified.thread, Array.from({ length: 1998 }, (_, i) => ({
        sourceId: String(i), message: { at: at + i, role: "user", kind: "text", text: "Imported note " + i },
      })));
      let result = await lookup();
      for (let i = 0; i < 4 && !result.data.lesson; i++) result = await lookup();
      expect(result.data.lesson?.answer).toBe(answer);
    }
    if (mode === "full profile") {
      appendBotHistory(f.store, a.thread, 1_999);
      const original = f.disk.conversationSources()[0]!;
      const seeded = createAiTwinStore(f.dir, "fixture", sources =>
        new Set(sources.filter(source => source.digest === original.digest).map(source => source.digest)));
      let revision = version.revision;
      for (let i = 0; i < 79; i++) {
        const next = seeded.saveLesson({ id: version.id, revision, question: "What is the schedule for parcel " + i + "?",
          answer, saveAsLesson: true, allowProvider: true, example: original }, original);
        revision = next.twin!.revision;
      }
      expect((await f.call()).data.lessons).toHaveLength(80);
      const preview = () => f.call("/preview", { ...version, revision, question, key, useProvider: true, useMemory: true });
      expect((await preview()).status).toBe(200);
      f.writer.mockImplementationOnce(async () => {
        await b.write("Q: " + question + "\nA: Every Monday instead.");
        return "Obsolete draft";
      });
      expect((await preview()).status).toBe(409);
      return;
    }
    if (mode === "cache full") {
      for (const item of [a, b]) {
        appendBotHistory(f.store, item.thread, 1_998);
        await item.write("Second owner note");
      }
      for (let retry = 0; retry < 2; retry++) {
        expect((await lookup()).data).toMatchObject({ lesson: null, verification: "incomplete" });
      }
      expect(await grounded()).toMatchObject({ status: 409, data: { verification: "incomplete" } });
      expect(f.writer).not.toHaveBeenCalled();
      return;
    }
    if (mode === "mixed retries") {
      // Each history exactly fills the scan budget (1,750 bot rows plus
      // 151 owner rows and their receipts). Cached anchors must still fit.
      const makeBatch = evidenceBatches.twinEvidenceBatch;
      const batch = vi.spyOn(evidenceBatches, "twinEvidenceBatch").mockImplementation(() => ({
        ...makeBatch(), remainingMessages: 2_052,
      }));
      onTestFinished(() => { batch.mockRestore(); });
      for (const item of [a, b]) appendBotHistory(f.store, item.thread, 1_750);
      for (let i = 0; i < 150; i++) {
        await a.write("Shipping note " + i);
        await b.write("Workshop note " + i);
      }
      let result = await lookup();
      for (let i = 0; i < 5 && !result.data.lesson; i++) result = await lookup();
      expect(result.data.lesson?.answer).toBe(answer);
      batch.mockRestore();
    }
    if (mode === "mixed sources") for (let i = 0; i < 800; i++) await b.write("Preparing workshop item " + i);
    if (mode === "many questions") for (let i = 0; i < 769; i++) await b.write("Q: Where is parcel " + i + "?\nA: At the warehouse.");
    expect((await lookup()).data.lesson?.answer).toBe(answer);
    expect((await grounded()).status).toBe(200);
    expect(f.writer.mock.calls.flat().join(" ")).toContain(answer);
    const correction = "Q: " + question + "\nA: Every Monday instead.";
    if (mode === "mixed sources") {
      f.writer.mockImplementationOnce(async () => { await b.write(correction); return "Old workshop answer"; });
      expect((await grounded()).status).toBe(409);
    } else await b.write(correction);
    expect((await lookup()).data.lesson).toBeNull();
    return;
  }
  await b.write("Q: " + question + "\nA: Every Monday instead.");
  expect((await lookup()).data).toMatchObject({ lesson: null, verification: "scanning" });
  expect((await grounded()).status).toBe(409);
  expect(f.writer).not.toHaveBeenCalled();
  expect((await ready()).conflictingQuestions).toContain(question);
  expect((await lookup()).data.lesson).toBeNull();
  f.store.appendMessage(b.thread, { role: "bot", kind: "widget", text: "PRIVATE_PENDING_CORRECTION" });
  expect((await ready()).personalDiscovery).toBe("too_large");
  expect((await lookup()).data).toMatchObject({ lesson: null, verification: "incomplete" });
  expect((await grounded()).status).toBe(409);
  expect(f.writer).not.toHaveBeenCalled();
}, 180_000);

it("offers to forget only the lesson with a structurally unsupported source during an incomplete profile scan", async () => {
  const f = await fixture(false, undefined, true, { closeConnections: true });
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH");
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  const approved: { thread: string; id: string }[] = [];
  for (const name of ["Warehouses", "Parcels"]) {
    const bot = f.store.createBot({ name }, { seedMessages: false }), thread = bot.threadId;
    desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
    const question = `When do we check ${name}?`, answer = `Every Friday for ${name}.`;
    const text = `Q: ${question}\nA: ${answer}`, sendId = randomUUID();
    await desktopTwinProvenance.capture(owner, thread, sendId, text, f.host.desktopProofEpoch,
      async () => ({ ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", text, sendId }) }));
    let discovery = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    for (let i=0; i<40 && discovery.personalDiscovery==="scanning"; i++) {
      discovery = (await f.call("/learning")).data as unknown as AiTwinLearningView;
    }
    expect(discovery.personalDiscovery).not.toBe("scanning");
    const offered = discovery.examples.find(example => example.question === question);
    if (!offered) throw new Error("Completed discovery omitted the approved desktop example");
    const saved = await f.call("/lessons", { ...f.version(), question, answer, saveAsLesson: true,
      example: { thread, message: offered.message, digest: offered.digest } });
    expect(saved.status).toBe(200);
    approved.push({ thread, id: saved.data.lessons.find(lesson => lesson.question === question)!.id });
  }
  for (const { thread } of approved) appendBotHistory(f.store, thread, 2_020);
  const [good, bad] = approved;
  f.store.appendMessage(bad!.thread, { role: "bot", kind: "widget", text: "PRIVATE_UNSUPPORTED_PAYLOAD" });
  f.host.clearPersonalEvidence();
  let profile = (await f.call()).data;
  expect(profile.savedVerification).toBe("scanning");
  for (let retry = 0; retry < 40 && profile.savedVerification === "scanning"; retry++) {
    expect(profile.unavailableLessonIds).toBeUndefined();
    profile = (await f.call()).data;
  }
  expect(profile.savedVerification).toBe("incomplete");
  expect(profile.unavailableLessonIds).toEqual([bad!.id]);
  expect(JSON.stringify(profile)).not.toContain("PRIVATE_UNSUPPORTED_PAYLOAD");
  const removed = await f.call("/lessons/forget-many", { ...f.version(), lessonIds: profile.unavailableLessonIds, confirmForget: true }, "DELETE");
  expect(removed.status).toBe(200);
  expect(f.disk.conversationSources().map(source => source.thread)).toEqual([good!.thread]);
}, 120_000);

it.each([false, true])("keeps a corrected single-source desktop lesson out of repeated lookup and grounded preview (paged=%s)", async paged => {
  const f = await fixture(false, undefined, true, { closeConnections: true });
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH");
  const bot = f.store.createBot({ name: "Shipping schedule" }, { seedMessages: false });
  const thread = bot.threadId;
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
  const write = (text: string) => {
    const sendId = randomUUID();
    return desktopTwinProvenance.capture(owner, thread, sendId, text, f.host.desktopProofEpoch, async () => ({
      ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", text, sendId }),
    }));
  };
  const question = "When do our orders ship?", answer = "Every Friday at noon.";
  await write("Q: " + question + "\nA: " + answer);
  const example = (await f.call("/learning")).data.examples.find(row => row.thread === thread)!;
  const approved = await f.call("/lessons", { ...f.version(), question, answer, saveAsLesson: true, allowProvider: true,
    example: { thread, message: example.message, digest: example.digest } });
  expect(approved.status).toBe(200);
  const lookup = () => f.call("/lookup", { ...f.version(), question });
  expect((await lookup()).data.lesson?.answer).toBe(answer);
  if (paged) {
    appendBotHistory(f.store, thread, 2_100);
    await write("Correction: orders now ship on Monday.");
    let complete = false;
    for (let i = 0; i < 32; i++) {
      const view = (await f.call("/learning")).data as unknown as AiTwinLearningView;
      expect(view.examples).toEqual([]);
      if (view.personalDiscovery !== "scanning") {
        expect(view.incompleteSources).toContain(thread);
        complete = true;
        break;
      }
    }
    expect(complete).toBe(true);
  } else await write("Q: " + question + "\nA: Every Monday instead.");
  for (let i = 0; i < 3; i++) expect((await lookup()).data.lesson).toBeNull();
  const preview = () => f.call("/preview", { ...f.version(), question, key: approved.data.preview!.key, useProvider: true, useMemory: true });
  for (let i = 0; i < 2; i++) expect((await preview()).data.lesson).toBeUndefined();
  expect(f.writer.mock.calls.flat().join(" ")).not.toContain(answer);
}, 180_000);

it.each([
  [true, "When are units inspected\nA: Monday.", false],
  [true, "Correction: units are now inspected Monday.", false],
  [true, "When are units inspected\nA: Monday.\n" + "x".repeat(2_001), false],
  [true, "Đính chính: chuyển sang thứ Hai.\n" + "x".repeat(2_001), false],
  [false, "Correction: units are now inspected Monday.", false],
  [false, "Sửa lại: thứ Hai.", true],
] as const)("withholds a saved lesson after an unbound correction (proof=%s, case %#)", async (proof, text, other) => {
  const f = await fixture(false, undefined, proof);
  const approved = { ...f.approved, example: { ...f.approved.example, ...(proof ? { confirmMyAnswer: true } : {}) } };
  const saved = await f.call("/lessons", approved);
  expect(saved.status).toBe(200);
  const thread = other ? f.store.createBot({ name: "Other authorized source" }).threadId : f.thread;
  if (other) f.disk.setLearning({ ...f.version(), thread, enabled: true });
  const lookup = () => f.call("/lookup", { ...f.version(), question: approved.question });
  expect((await lookup()).data.lesson?.answer).toBe(approved.answer);
  f.store.appendMessage(thread, { role: "user", kind: "text", text });
  expect((await lookup()).data.lesson).toBeNull();
  expect((await lookup()).data.lesson).toBeNull();
  await f.call("/preview", { ...f.version(), question: approved.question, key: saved.data.preview!.key, useProvider: true, useMemory: true });
  expect(f.writer.mock.calls.flat().join(" ")).not.toContain(approved.answer);
  expect(((await f.call("/learning")).data as unknown as AiTwinLearningView).incompleteSources).toContain(thread);
});

// Isolated differential fixture only. The request remains identical while the synthetic privacy policy changes.
it.each([false, true])("requires independent approval before testing supplied text, protected=%s", async protectedValue => {
  const marker = "synthetic-fixture-word";
  const remove = addHeldSecretScrubber(value => protectedValue ? value.replaceAll(marker, "[held]") : value);
  try {
    const f = await fixture();
    const stale = await f.call("", { ...f.version(), revision: 999, name: "Fixture", style: marker, paused: false }, "PATCH");
    expect(stale).toMatchObject({status: 409, data: {error: "twin_changed"}});
    const prior = f.version().revision;
    const previewKey = (await f.call()).data.preview!.key;
    f.review.mockClear().mockResolvedValue(false);
    const refused = [
      await f.call("", { ...f.version(), name: "Fixture", style: marker, paused: false }, "PATCH"),
      await f.call("/lessons", { ...f.version(), saveAsLesson: true, question: "Which phrase?", answer: marker }),
      await f.call("/preview", { ...f.version(), key: previewKey, question: marker, useProvider: true }),
    ];
    for (const result of refused) expect(result).toMatchObject({ status: 409, data: { error: "twin_review_declined" } });
    expect(f.review).toHaveBeenCalledTimes(3);
    expect(f.writer).not.toHaveBeenCalled();
    expect(f.version().revision).toBe(prior);
    f.review.mockResolvedValue(true);
    const update = await f.call("", { ...f.version(), name: "Fixture", style: marker, paused: false }, "PATCH");
    expect(update.status).toBe(protectedValue ? 409 : 200);
    expect(f.version().revision - prior).toBe(protectedValue ? 0 : 1);
    if (!protectedValue) await f.call("", { ...f.version(), name: "Fixture", style: "", paused: false }, "PATCH");
    const lesson = await f.call("/lessons", { ...f.version(), saveAsLesson: true, question: "Which phrase?", answer: marker });
    expect(lesson.status).toBe(protectedValue ? 409 : 200);
    expect((await f.call()).data.lessons).toHaveLength(protectedValue ? 0 : 1);
    for (const phone of [false, true]) {
      if (phone) {
        expect((await f.call("/phone", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
        f.policy.phone = true;
      }
      const key = (await f.call()).data.preview!.key;
      const priorCalls = f.writer.mock.calls.length;
      const result = await f.call("/preview", { ...f.version(), key, question: marker, useProvider: true });
      expect(result.status).toBe(protectedValue ? 503 : 200);
      expect(f.writer.mock.calls.length - priorCalls).toBe(protectedValue ? 0 : 1);
    }
  } finally { remove(); }
});

it("keeps pause available and rejects a phone approval after revocation", async () => {
  const f = await fixture();
  await f.call("/phone", { ...f.version(), enabled: true }, "PATCH");
  f.policy.phone = true;
  const request = { ...f.version(), key: (await f.call()).data.preview!.key, question: "What time?", useProvider: true };
  f.review.mockClear().mockImplementationOnce(async () => { f.host.revokeDevice("fixture"); return true; });
  expect((await f.call("/preview", request)).status).toBe(409);
  expect(f.writer).not.toHaveBeenCalled();
  f.policy.phone = false;
  f.review.mockResolvedValue(false);
  expect((await f.call("", { ...f.version(), paused: true }, "PATCH")).data.twin?.paused).toBe(true);
  expect(f.review).toHaveBeenCalledTimes(1);
});

it("does not expose held-secret membership through learned conversation suggestions", async () => {
  const f = await fixture();
  const marker = "synthetic-private-value";
  const question = f.store.appendMessage(f.thread, { role: "user", kind: "text", text: "What is the fixture phrase?" });
  f.store.appendMessage(f.thread, { role: "user", kind: "text", text: `The fixture phrase is ${marker}.`, replyToId: question.id });
  f.review.mockResolvedValue(false);
  const visible = (await f.call("/learning")).data;
  const remove = addHeldSecretScrubber(text => text.replaceAll(marker, "[held]"));
  try {
    const protectedView = (await f.call("/learning")).data;
    expect(protectedView).toEqual(visible);
  } finally { remove(); }
});

it("allows the live Personal Cloud owner to edit and rejects a revoked session", async () => {
  const f = await fixture(false, undefined, false, { hosted: true });
  const edit = (style: string) => f.call("", { ...f.version(), name: "Fixture", style, paused: false }, "PATCH");
  const remove = addHeldSecretScrubber(value => value.replaceAll("synthetic-fixture-word", "[held]"));
  try {
    expect(await edit("synthetic-fixture-word")).toMatchObject({ status: 409, data: { error: "twin_lesson_sensitive" } });
    expect(await edit("Use short sentences.")).toMatchObject({ status: 200, data: { twin: { style: "Use short sentences." } } });
    const revision = f.version().revision;
    f.policy.sessionLive = false;
    for (const style of ["synthetic-fixture-word", "ordinary text"]) {
      expect(await edit(style)).toMatchObject({ status: 404, data: { error: "not_found" } });
    }
    expect(f.version().revision).toBe(revision);
    expect(f.review).not.toHaveBeenCalled();
  } finally { remove(); }
});

it("accepts owner settings in the local app without asking again and keeps separate sharing decisions", async () => {
  const modulePath = "../../electron/twin-inbox-authority.mjs";
  const { startInboxAuthority, twinSettingsProof } = await import(modulePath);
  const proc = { postMessage: desktopInboxAuthority.receive };
  startInboxAuthority(proc);
  const f = await fixture();
  f.review.mockResolvedValue(false);
  function form(path = "", body?: object, method = body ? "POST" : "GET") {
    const bytes = body ? [{ bytes: Buffer.from(JSON.stringify(body)) }] : undefined;
    return f.call(path, body, method, twinSettingsProof(proc, AI_TWIN_PATH + path, method, bytes));
  }
  expect((await form()).data.twin?.name).toBe("Fixture");
  expect((await form("", { ...f.version(), name: "My Twin", style: "Short replies", paused: false }, "PATCH")).status).toBe(200);
  const question = "When do we open?";
  const manual = await form("/lessons", { ...f.version(), question, answer: "At nine.", saveAsLesson: true });
  expect(manual.status).toBe(200);
  expect((await form("/lessons", { ...f.version(), lessonId: manual.data.lessons[0]!.id, question, answer: "At ten.", saveAsLesson: true })).status).toBe(200);
  expect((await form("/lookup", { ...f.version(), question })).data.lesson?.answer).toBe("At ten.");
  expect(f.review).not.toHaveBeenCalled();
  const version = f.version();
  const key = (await form()).data.preview!.key;
  for (const result of [
    await form("/learning"),
    await form("/phone", { ...version, enabled: true }, "PATCH"),
    await form("/lessons", { ...version, saveAsLesson: true, allowProvider: true, question: "Close?", answer: "Later" }),
    await form("/preview", { ...version, key, question, useProvider: true }),
    await f.call("/lookup", { ...version, question }),
  ]) expect(result).toMatchObject({ status: 409, data: { error: "twin_review_declined" } });
  expect(f.writer).not.toHaveBeenCalled();
  expect(f.version()).toEqual(version);

  f.review.mockResolvedValueOnce(true);
  const learned = await form("/lessons", { ...f.approved, ...version, allowProvider: false });
  const lesson = learned.data.lessons.find(item => item.origin === "conversation")!;
  const edit = { ...f.version(), lessonId: lesson.id, question: lesson.question, answer: "Third Tuesday.", saveAsLesson: true };
  f.review.mockClear();
  f.ownerThread.mockClear();
  expect(await form("/lessons", edit)).toMatchObject({ status: 409, data: { error: "twin_review_declined" } });
  expect(f.review).toHaveBeenCalledTimes(1);
  expect(f.ownerThread).not.toHaveBeenCalled();
  expect(f.version().revision).toBe(edit.revision);
  f.review.mockResolvedValueOnce(true);
  const edited = await form("/lessons", edit);
  expect(edited.data.lessons.find(item => item.id === lesson.id)).toMatchObject({ origin: "conversation", answer: edit.answer });
  expect(f.review).toHaveBeenCalledTimes(2);
  expect(f.writer).not.toHaveBeenCalled();
});

it("requires independent review for exact lookups", async () => {
  const f = await fixture();
  f.review.mockResolvedValue(false);
  const result = await f.call("/lookup", { ...f.version(), question: "What is the fixture phrase?" });
  expect(result).toMatchObject({ status: 409, data: { error: "twin_review_declined" } });
  expect(f.review).toHaveBeenCalledTimes(1);
});

it("discards a learning review if the owner changes the selected sources while it is open", async () => {
  const f = await fixture();
  f.review.mockImplementationOnce(async () => {
    f.disk.setLearning({ ...f.version(), thread: f.thread, enabled: false });
    return true;
  });
  expect(await f.call("/learning")).toMatchObject({ status: 409, data: { error: "twin_changed" } });
});

it("returns only the pause acknowledgment when private profile reads have been declined", async () => {
  const f = await fixture();
  f.review.mockResolvedValue(false);
  for (const path of ["", "/inbox-exact-lessons"]) {
    expect(await f.call(path)).toMatchObject({ status: 409, data: { error: "twin_review_declined" } });
  }
  const { data } = await f.call("", { ...f.version(), paused: true }, "PATCH");
  expect(data).toMatchObject({ statusOnly: true, twin: { paused: true, style: "" } });
  expect(data).not.toHaveProperty("lessons");
  expect(data).not.toHaveProperty("unavailableLessonIds");
  expect(data).not.toHaveProperty("preview");
});

it("requires the same approved provider origin when a private preview is dispatched", async () => {
  const f = await fixture();
  f.instance.driverKind = "openai-compat";
  f.instance.isolatedTextOrigin = "https://first.example";
  const key = (await f.call()).data.preview!.key;
  f.review.mockImplementationOnce(async payload => {
    expect(JSON.parse(payload).provider.destination).toBe("https://first.example");
    f.instance.isolatedTextOrigin = "https://second.example";
    return true;
  });
  expect((await f.call("/preview", { ...f.version(), key, question: "What time?", useProvider: true })).status).toBe(409);
  expect(f.writer).not.toHaveBeenCalled();
  f.instance.isolatedTextOrigin = undefined;
  expect((await f.call()).data.preview).toBeUndefined();
});

it("leaves edits and lessons unchanged and skips the provider when native review is declined", async () => {
  const f = await fixture();
  const version = f.version(), key = (await f.call()).data.preview!.key;
  f.review.mockResolvedValue(false);
  const denied = [
    await f.call("", { ...version, name: "New name", style: "Short replies", paused: false }, "PATCH"),
    await f.call("/lessons", { ...version, saveAsLesson: true, question: "When?", answer: "Tomorrow" }),
    await f.call("/learning"),
    await f.call("/preview", { ...version, key, question: "What time?", useProvider: true }),
  ];
  for (const result of denied) expect(result).toMatchObject({ status: 409, data: { error: "twin_review_declined" } });
  expect(f.version()).toEqual(version);
  expect(f.disk.get().lessons).toEqual([]);
  expect(f.writer).not.toHaveBeenCalled();
});
it("rechecks an edited source answer after more than 128 owner messages", async () => {
  const f = await fixture(false, undefined, true, { closeConnections: true });
  await f.call("/learning", { ...f.version(), thread: f.thread, enabled: false }, "PATCH");
  expect((await f.call("/learning/all-personal", { ...f.version(), enabled: true }, "PATCH")).status).toBe(200);
  const bot = f.store.createBot({ name: "Long owner conversation" });
  const thread = bot.threadId;
  const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] } as const;
  desktopTwinProvenance.opened(owner, bot.id, thread, f.host.desktopProofEpoch);
  const write = async (text: string, replyToId?: string) => {
    const sendId = randomUUID();
    const result = await desktopTwinProvenance.capture(owner, thread, sendId, text, f.host.desktopProofEpoch, async () => ({
      ok: true, threadId: thread, message: f.store.appendMessage(thread, { role: "user", kind: "text", sendId, text, replyToId }),
    }));
    if (!("message" in result)) throw new Error("Missing desktop row");
    return result.message;
  };
  for (let n = 0; n < 130; n++) await write(`Owner note ${n}.`);
  const question = await write("When are deliveries dispatched?");
  const answer = await write("Every Friday at noon.", question.id);
  const learning = async () => (await f.call("/learning")).data;
  const offered = (await learning()).examples.find(row => row.message === answer.id);
  expect(offered?.digest).toBeTruthy();
  const approval = { ...f.version(), question: "When are deliveries dispatched?", answer: "Every Friday at noon.", saveAsLesson: true,
    example: { thread, message: answer.id, digest: offered!.digest } };
  expect((await f.call("/lessons", approval)).status).toBe(200);
  f.store.patchMessage(thread, answer.id, { text: "Every Monday." });
  expect((await learning()).examples.some(row => row.thread === thread)).toBe(false);
  expect((await f.call()).data.lessons).toEqual([]);
}, process.platform === "win32" ? 120_000 : hostTimeout(30_000));

it.each([
  [true, "When are units inspected\nA: Monday.", false],
  [true, "Correction: units are now inspected Monday.", false],
  [true, "When are units inspected\nA: Monday.\n" + "x".repeat(2_001), false],
  [true, "Đính chính: chuyển sang thứ Hai.\n" + "x".repeat(2_001), false],
  [false, "Correction: units are now inspected Monday.", false],
  [false, "Sửa lại: thứ Hai.", true],
] as const)("withholds a saved lesson after an unbound correction (proof=%s, case %#)", async (proof, text, other) => {
  const f = await fixture(false, undefined, proof);
  const approved = { ...f.approved, example: { ...f.approved.example, ...(proof ? { confirmMyAnswer: true } : {}) } };
  const saved = await f.call("/lessons", approved);
  expect(saved.status).toBe(200);
  const thread = other ? f.store.createBot({ name: "Other authorized source" }).threadId : f.thread;
  if (other) f.disk.setLearning({ ...f.version(), thread, enabled: true });
  const lookup = () => f.call("/lookup", { ...f.version(), question: approved.question });
  expect((await lookup()).data.lesson?.answer).toBe(approved.answer);
  f.store.appendMessage(thread, { role: "user", kind: "text", text });
  expect((await lookup()).data.lesson).toBeNull();
  expect((await lookup()).data.lesson).toBeNull();
  await f.call("/preview", { ...f.version(), question: approved.question, key: saved.data.preview!.key, useProvider: true, useMemory: true });
  expect(f.writer.mock.calls.flat().join(" ")).not.toContain(approved.answer);
  expect(((await f.call("/learning")).data as unknown as AiTwinLearningView).incompleteSources).toContain(thread);
});
