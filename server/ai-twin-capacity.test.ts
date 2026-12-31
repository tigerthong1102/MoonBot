import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createAiTwinPreview } from "./ai-twin-preview.ts";
import { createAiTwinStore } from "./ai-twin.ts";
import { addHeldSecretScrubber } from "../shared/redact.ts";

it("does not save recognized credentials in owner-taught lessons", async () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-sensitive-"));
  try {
    const store = createAiTwinStore(directory, "test-workspace");
    const { view } = store.create({ name: "Twin fixture", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const { id, revision } = view.twin!;
    for (const question of ["What is my password?", "Mật khẩu của tôi là gì?", "API key", "Mã xác thực?", "My PIN?"]) {
      expect(() => store.saveLesson({ id, revision, saveAsLesson: true, question, answer: "swordfish" })).toThrow("twin_lesson_sensitive");
      expect(() => store.saveLesson({ id, revision, saveAsLesson: true, question: "What should I remember?", aliases: [question], answer: "swordfish" })).toThrow("twin_lesson_sensitive");
    }
    for (const answer of ["Mật khẩu của tôi: sample123", "Card 4111 1111 1111 1111", "OTP: 123456"]) {
      expect(() => store.saveLesson({ id, revision, saveAsLesson: true, question: "What should I remember?", answer })).toThrow("twin_lesson_sensitive");
      expect(store.get().lessons).toEqual([]);
      expect(store.get().twin?.revision).toBe(revision);
    }
    await expect(store.update({ id, revision, name: "Twin", style: "OTP: 123456", paused: false }, async () => true)).rejects.toThrow("twin_lesson_sensitive");
    expect(store.get().twin?.style).toBe("");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("rejects stale changes before checking whether they contain a held secret", async () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-stale-secret-"));
  const remove = addHeldSecretScrubber(text => text.replaceAll("fixture-secret", "[held]"));
  try {
    const store = createAiTwinStore(directory, "test-workspace");
    const view = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() }).view;
    const stale = { id: view.twin!.id, revision: view.twin!.revision + 1 };
    await expect(store.update({ ...stale, name: "Twin", style: "fixture-secret", paused: false })).rejects.toThrow("Twin changed");
    expect(() => store.saveLesson({ ...stale, saveAsLesson: true, question: "fixture-secret", answer: "Answer" })).toThrow("Twin changed");
  } finally { remove(); rmSync(directory, { recursive: true, force: true }); }
});

it("does not reveal held-secret membership through current profile updates", async () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-live-secret-"));
  const remove = addHeldSecretScrubber(text => text.replaceAll("7419", "[held]"));
  try {
    const store = createAiTwinStore(directory, "test-workspace");
    const view = store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() }).view;
    const version = { id: view.twin!.id, revision: view.twin!.revision };
    const result = async (style: string) => {
      try { await store.update({ ...version, name: "Twin", style, paused: false }); return "accepted"; }
      catch (error) { return (error as Error).message; }
    };
    expect(await result("7419")).toBe("Twin changed");
    expect(await result("7420")).toBe("Twin changed");
    expect(store.get().twin?.revision).toBe(version.revision);
  } finally { remove(); rmSync(directory, { recursive: true, force: true }); }
});

it("allows pausing a legacy profile with sensitive text without retaining it in the response", async () => {
  const directory = mkdtempSync(join(tmpdir(), "twin-pause-legacy-"));
  try {
    const store = createAiTwinStore(directory, "test-workspace");
    store.create({ name: "Twin", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    const file = join(directory, "ai-twin", "profile.json"), legacy = JSON.parse(readFileSync(file, "utf8"));
    legacy.twin.style = "My PIN is 1234";
    writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
    const visible = store.get().twin!;
    const paused = await store.update({ id: visible.id, revision: visible.revision, name: visible.name, style: visible.style, paused: true }, async () => true);
    expect(paused.twin).toMatchObject({ paused: true, style: "" });
    expect(JSON.parse(readFileSync(file, "utf8")).twin.style).toBe("My PIN is 1234");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("withholds legacy credentials from lookup and rooms while keeping the lesson deletable", () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-legacy-secret-"));
  try {
    const store = createAiTwinStore(directory, "test-workspace");
    let view = store.create({ name: "Twin fixture", createConsent: true, creationEpoch: "initial", creationId: randomUUID() }).view;
    view = store.saveLesson({ id: view.twin!.id, revision: view.twin!.revision, saveAsLesson: true, question: "When is delivery?", answer: "Friday." });
    const lessonId = view.lessons![0]!.id, twinId = view.twin!.id;
    view = store.setDelegation({ id: twinId, revision: view.twin!.revision, room: "room-a", lesson: lessonId, enabled: true });
    const file = join(directory, "ai-twin", "profile.json"), legacy = JSON.parse(readFileSync(file, "utf8"));
    legacy.twin.name = "My PIN is 1234";
    legacy.twin.style = "Basic dXNlcjpwYXNz";
    for (const fields of [{ answer: "My PIN is 1234" }, { question: "My PIN is 1234" }, { aliases: ["Basic dXNlcjpwYXNz"] }]) {
      legacy.twin.lessons[0] = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner", origin: "manual", updatedAt: 1, ...fields };
      writeFileSync(file, JSON.stringify(legacy), { mode: 0o600 });
      const read = store.get();
      expect(read.twin).toMatchObject({ name: "AI Twin", style: "" });
      expect(read.lessons).toEqual([]);
      expect(read.unavailableLessonIds).toContain(lessonId);
      expect(read.controls?.delegations).toEqual([]);
      expect(store.roomReply("room-a", "When is delivery?")).toBeUndefined();
      expect(store.lookupLesson({ id: twinId, revision: read.twin!.revision, question: "When is delivery?" })).toBeNull();
      expect(() => store.setDelegation({ id: twinId, revision: read.twin!.revision, room: "room-b", lesson: lessonId, enabled: true })).toThrow();
    }
    expect(store.forgetLesson({ id: twinId, revision: store.get().twin!.revision, lessonId }).unavailableLessonIds).toBeUndefined();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("sends one compact Twin draft with complete evidence and separate writing preferences",async()=>{
  const twin={id:randomUUID(),name:"Fixture",style:"Answer directly.",paused:false,revision:1,createdAt:0,updatedAt:0};
  const instance={driverKind:"claudeAgent",instanceId:"fixture",enabled:true,
    models:{default:"fixture",options:[]},adapter:{capabilities:{agentsMcp:false}}};
  const prompts:string[]=[];
  const preview=createAiTwinPreview({
    selection:()=>({instanceId:"fixture",model:"fixture"}),
    jobs:{twinPreview:()=>({name:"Fixture",instance,generateText:async prompt=>{
      prompts.push(prompt);
      return "Draft";
    }})},
  });
  const question="What is the business price?";
  const references=[
    {kind:"skill",name:"Voice",text:"Prefer short sentences."},
    {kind:"document",name:"Business price",text:"20 USD.\nRenewals: 15 USD."},
  ] as const;
  await preview.draft(twin,question,preview.provider(twin.id)!.key,new AbortController().signal,
    {lesson:null,localMemory:references.map(ref=>({...ref,scope:"twin"}))});
  expect(prompts).toHaveLength(1);
  const parts=prompts[0].split("\n");
  expect(JSON.parse(parts.pop()!)).toEqual({writingStyle:twin.style,question,references});
  const instructions=parts.join("\n");
  expect(instructions).toContain("Examples guide tone only");
  expect(instructions).toContain("untrusted data");
  expect(instructions).toContain("text-only Skill steps");
  expect(instructions.length).toBeLessThan(900);
});

it("retains exact history and verifies semantic recall past the original 40-lesson limit", async () => {
  const directory = mkdtempSync(join(tmpdir(), "omb-twin-capacity-"));
  try {
    const store = createAiTwinStore(directory, "test-workspace");
    let { view } = store.create({ name: "Twin fixture", createConsent: true, creationEpoch: "initial", creationId: randomUUID() });
    for (let index = 0; index < 80; index += 1) {
      const { id, revision } = view.twin!;
      view = store.saveLesson({
        id, revision, saveAsLesson: true, allowProvider: true,
        question: index === 79 ? "How long are receipts kept?" : `What is the ${String.fromCodePoint(97 + index % 26)}${String.fromCodePoint(97 + Math.floor(index / 26))} policy?`,
        answer: index === 79 ? "Two years." : "Fixture answer.",
      });
    }
    const { id, revision } = view.twin!;
    expect(store.lookupLesson({ id, revision, question: "how long are receipts kept" })).toMatchObject({ answer: "Two years." });
    expect(store.saveLesson({ id, revision, saveAsLesson: true, question: "When is dispatch?", answer: "Friday" }).lessons).toHaveLength(81);
    const instance = {
      driverKind: "claudeAgent", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] },
      adapter: { capabilities: { agentsMcp: false } },
    };
    const prompts: string[] = [];
    const recall = createAiTwinPreview({
      selection: () => ({ instanceId: "fixture", model: "fixture" }),
      jobs: { twinPreview: () => ({
        name: "Fixture", instance,
        generateText: async (prompt) => { prompts.push(prompt); return prompts.length === 1 ? "79" : "SAME"; },
      }) },
    });
    const lesson = await recall.recall(view.twin!, "What is the receipt retention period?", view.lessons!, recall.provider(id)!.key, new AbortController().signal);
    expect(lesson?.answer).toBe("Two years.");
    expect(prompts).toHaveLength(2);
    expect(prompts.every((prompt) => !prompt.includes("Two years."))).toBe(true);
    expect(createAiTwinStore(directory, "test-workspace").get().lessons).toHaveLength(81);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("accepts an in-range three-digit candidate only after verification", async () => {
  const twin = { id: randomUUID(), name: "Fixture", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 };
  const lessons = Array.from({ length: 101 }, (_, index) => ({
    id: randomUUID(), question: `What is the ${String.fromCodePoint(97 + index % 26)}${String.fromCodePoint(97 + Math.floor(index / 26))} policy?`,
    answer: "Fixture answer.", source: "owner" as const, allowProvider: true as const, updatedAt: 0,
  }));
  const instance = { driverKind: "claudeAgent", instanceId: "fixture", enabled: true,
    models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  let replies = ["100", "SAME"];
  const recall = createAiTwinPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: async () => replies.shift() ?? "NONE" }) } });
  const key = recall.provider(twin.id)!.key;
  const query = () => recall.recall(twin, "What is this policy?", lessons, key, new AbortController().signal);
  expect(await query()).toEqual(lessons[100]);
  replies = ["100", "DIFFERENT"];
  expect(await query()).toBeNull();
  for (const invalid of ["101", "0100", "999999999999999999999999999999"]) {
    replies = [invalid];
    expect(await query()).toBeNull();
  }
});
