import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { AI_TWIN_DELEGATION_PATH, AI_TWIN_FORGET_MANY_PATH, AI_TWIN_LEARNING_PATH, AI_TWIN_PHONE_PATH, AI_TWIN_LESSONS_PATH, AI_TWIN_LOOKUP_PATH, AI_TWIN_PATH, AI_TWIN_PREVIEW_PATH, type AiTwinView, type AiTwinLearningView } from "../shared/ai-twin.ts";
import { AI_TWIN_PRIVATE_DIR, createAiTwinStore } from "./ai-twin.ts";
import type { Message } from "./store.ts";
import { createWorkspaceBackupSnapshot, stagedWorkspaceData, stageWorkspaceBackup } from "./workspace-backup.ts";

async function launchTwin(provider: NodeJS.ProcessEnv = {}) {
  const token = randomBytes(32).toString("base64url");
  const companionToken = randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({
    ...provider,
    OMB_TEST_TWIN_REVIEW: "approve",
    OMB_TEST_COMPANION_OWNER_TOKEN: companionToken,
    OMB_TEST_DESKTOP_OWNER_TOKEN: token,
    OMB_DEV_TRUST_LOCAL_BROWSER: "0",
  });
  const url = fixture.info.url;
  const owner = { "x-openmausbot-desktop-owner": token };
  const call = (method = "GET", data?: unknown, headers: Record<string, string> = owner) =>
    fetch(url + AI_TWIN_PATH, {
      method, headers: { "content-type": "application/json", ...headers },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
  const phone = { "x-openmausbot-companion": "1", "x-openmausbot-companion-auth": companionToken, "x-openmausbot-companion-device": "test-phone" };
  return { fixture, url, owner, phone, call };
}

it("leaves the profile absent when the feature is disabled, even on an authenticated desktop", async () => {
  const { fixture, url, owner, call } = await launchTwin({ OMB_AI_TWIN: "0" });
  try {
    expect((await call()).status).toBe(404);
    const config = await fetch(url + "/api/config", { headers: owner }).then((res) => res.json());
    expect(config).not.toHaveProperty("features.aiTwin");
    expect(existsSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR))).toBe(false);
  } finally {
    await fixture.close();
  }
}, 60_000);

it("does not offer AI Twin on a standalone server", async () => {
  const fixture = await launchVerificationServer({});
  try {
    const config = await fetch(fixture.info.url + "/api/config").then((res) => res.json());
    expect(config).not.toHaveProperty("features.aiTwin");
    expect((await fetch(fixture.info.url + AI_TWIN_PATH)).status).toBe(404);
    expect(existsSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR))).toBe(false);
  } finally {
    await fixture.close();
  }
}, 60_000);

it("offers Twin setup by default only to the desktop owner and keeps the profile absent until creation", async () => {
  const { fixture, url, owner, call } = await launchTwin();
  try {
    const config = await fetch(url + "/api/config", { headers: owner }).then((res) => res.json());
    expect(config).toMatchObject({ features: { aiTwin: true } });
    const start = await call();
    expect(start.status).toBe(200);
    expect(start.headers.get("cache-control")).toBe("private, no-store");
    const { creationEpoch, twin: beforeCreation } = await start.json() as AiTwinView;
    expect(beforeCreation).toBeNull();
    expect(existsSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR))).toBe(false);
    const create = { name: "Thông AI", creationId: randomUUID(), creationEpoch, createConsent: true };
    expect((await call("POST", { ...create, createConsent: false })).status).toBe(400);
    expect((await call("POST", { ...create, owner: "forged" })).status).toBe(400);
    expect(existsSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR))).toBe(false);

    const made = await call("POST", create);
    expect(made.status).toBe(201);
    const twin = (await made.json() as AiTwinView).twin!;
    expect(twin).toEqual({
      id: expect.any(String), name: "Thông AI", style: "", paused: false, revision: 1, createdAt: expect.any(Number), updatedAt: expect.any(Number),
    });
    const replay = await call("POST", create);
    expect(replay.status).toBe(200);
    expect((await replay.json() as AiTwinView).twin?.id).toBe(twin.id);
    expect((await call("POST", { ...create, creationId: randomUUID() })).status).toBe(409);

    const untrusted: Record<string, string>[] = [{}, { "x-openmausbot-desktop-owner": "incorrect" }, { ...owner, "x-forwarded-for": "203.0.113.5" }];
    for (const headers of untrusted) {
      expect((await call("GET", undefined, headers)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await call("GET", undefined, { ...owner, origin: "http://127.0.0.1:1", "sec-fetch-site": "same-site" })).status).toBeGreaterThanOrEqual(400);
    const paired = await fetch(url + "/api/auth/pairing", { method: "POST", headers: { ...owner, "content-type": "application/json" }, body: "{}" });
    expect(paired.status).toBe(200);
    const { code } = await paired.json() as { code: string };
    const exchange = await fetch(url + "/api/auth/pair", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, label: "Fixture device" }),
    });
    const { token } = await exchange.json() as { token: string };
    expect(token).toEqual(expect.any(String));
    expect((await call("GET", undefined, { authorization: `Bearer ${token}` })).status).toBeGreaterThanOrEqual(400);
    expect((await call("PATCH", { id: twin.id, revision: twin.revision }, { authorization: `Bearer ${token}` })).status).toBeGreaterThanOrEqual(400);

    const patch = { id: twin.id, revision: twin.revision, name: twin.name, style: "Viết ngắn gọn và dẫn nguồn.", paused: true };
    const [first, second] = await Promise.all([call("PATCH", patch), call("PATCH", patch)]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const current = (await (await call()).json() as AiTwinView).twin!;
    expect(current).toMatchObject({ style: patch.style, paused: true, revision: 2 });

    const dataDir = fixture.info.dataDir;
    const workspace = readFileSync(join(dataDir, "environment-id"), "utf8").trim();
    expect(createAiTwinStore(dataDir, workspace).get().twin).toEqual(current);
    expect(() => createAiTwinStore(dataDir, "other-workspace").get()).toThrow(/another workspace/);
    const botsBefore = await fetch(url + "/api/bots", { headers: owner }).then((res) => res.text());
    expect(botsBefore).not.toContain(twin.id);
    const password = "fixture backup password";
    const madeBackup = await createWorkspaceBackupSnapshot(dataDir, { password, appVersion: "test" });
    const staged = await stageWorkspaceBackup(dataDir, madeBackup.path, { password, currentAppVersion: "test" });
    expect(existsSync(join(stagedWorkspaceData(dataDir, staged.id).data, AI_TWIN_PRIVATE_DIR))).toBe(false);

    expect((await call("DELETE", { id: twin.id, revision: twin.revision })).status).toBe(409);
    expect((await call("DELETE", { id: twin.id, revision: current.revision })).status).toBe(200);
    expect((await call("POST", create)).status).toBe(409);
    const deleted = await (await call()).json() as AiTwinView;
    expect(deleted.twin).toBeNull();
    expect(deleted.creationEpoch).not.toBe(creationEpoch);
    const persisted = readFileSync(join(dataDir, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8");
    expect(persisted).not.toContain(twin.id);
    expect(persisted).not.toContain(current.style);
  } finally {
    await fixture.close();
  }
}, 90_000);

it("only makes a consented, tool-free text preview through the selected provider and keeps it out of the chat", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-twin-preview-"));
  const routes = join(scratch, "routes.json");
  const promptLog = join(scratch, "prompts.jsonl");
  const question = "PROBE_TWIN: Mời khách đặt lịch trao đổi thế nào?";
  const sample = "Mời bạn gửi hai khung giờ thuận tiện để trao đổi.";
  writeFileSync(routes, JSON.stringify({ PROBE_TWIN: sample, PROBE_ZALO: "Cần đối chiếu công nợ." }));

  try {
    const { fixture, url, owner, call } = await launchTwin({
      FAKE_CLAUDE_TEXT_ROUTES: routes, FAKE_CLAUDE_TEXT_LOG: promptLog, FAKE_CLAUDE_VERSION: "2.1.321",
    });
    try {
      const { creationEpoch } = (await (await call()).json()) as AiTwinView;
      const made = await call("POST", { name: "Thông AI", creationId: randomUUID(), creationEpoch, createConsent: true });
      const twin = ((await made.json()) as AiTwinView).twin!;
      const styled = await call("PATCH", { id: twin.id, revision: twin.revision, paused: false, name: twin.name, style: "Viết lịch sự, ngắn gọn." });
      expect(styled.status).toBe(200);
      const current = (await styled.json()) as AiTwinView;
      expect(current.preview).toMatchObject({ key: expect.any(String), model: expect.any(String) });
      const version = { id: twin.id, revision: current.twin!.revision };
      const input = { ...version, key: current.preview!.key, question, useProvider: true };
      const preview = (data: unknown, headers = owner) => fetch(url + AI_TWIN_PREVIEW_PATH, {
        method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
      });
      const recorded = () => existsSync(promptLog) ? readFileSync(promptLog, "utf8") : "";
      expect((await preview({ ...input, useProvider: false })).status).toBe(400);
      expect((await preview({ ...input, key: randomUUID() })).status).toBe(409);
      expect((await preview(input, { "x-openmausbot-desktop-owner": "wrong" })).status).toBeGreaterThanOrEqual(400);
      expect(recorded()).not.toContain("PROBE_TWIN");

      expect((await preview({ ...input, zaloRecipe: "arbitrary-tool" })).status).toBe(400);
      expect((await preview({ ...input, zaloRecipe: "zalo-ke-toan" })).status).toBe(400);
      const industry = await preview({ ...input, question: "PROBE_ZALO: Xin đối chiếu công nợ", zaloRecipe: "zalo-ke-toan", zaloSource: { source: "Nhóm mẫu", line: 42 } });
      expect(industry.status).toBe(200);
      expect(recorded()).toContain("Rà soát yêu cầu kế toán");
      expect(recorded()).toContain("Nhóm mẫu");
      expect(recorded()).toContain("42");
      expect(recorded().match(/PROBE_ZALO/g)).toHaveLength(1);
      const citedInput = { ...input, question: "PROBE_ZALO: Quy trình đối soát thế nào?",
        zaloSource: { source: "Nhóm tổng hợp", line: 4 },
        zaloEvidence: { citation: "Quy trình mẫu · trang 2", quote: "Đối soát theo chu kỳ 17 ngày." } };
      expect((await preview({ ...citedInput, zaloSource: undefined })).status).toBe(400);
      expect((await preview({ ...citedInput, useMemory: true })).status).toBe(400);
      expect((await preview({ ...citedInput, zaloRecipe: "zalo-ke-toan" })).status).toBe(400);
      expect((await preview(citedInput)).status).toBe(200);
      expect(recorded()).toContain("Đối soát theo chu kỳ 17 ngày.");
      expect(recorded()).toContain("Quy trình mẫu · trang 2");

      const skill = {scope:"twin",kind:"skill",name:"SKILL.md",text:"Prefer a clear greeting."};
      expect((await preview({...input,localMemory:[{...skill,scope:"personal"}]})).status).toBe(400);
      const long = {...skill, name:"資料".repeat(70)+".md", text:"Xin chào...".repeat(400)};
      const full = {...input, question:"你好".repeat(500), localMemory:[long]};
      expect((await preview({...full,localMemory:[{...long,text:long.text+"x"}]})).status).toBe(400);
      expect((await preview(full)).status).toBe(200);
      const response = await preview({...input,localMemory:[skill]});
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await response.json()).toEqual({ draft: sample });
      expect(recorded()).toContain("Viết lịch sự, ngắn gọn.");
      expect(recorded().match(/PROBE_TWIN/g)).toHaveLength(1);
      const archived = readFileSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8");
      expect(recorded()).toContain(skill.text);
      expect(archived).not.toContain(skill.text);
      expect(archived).not.toContain("PROBE_TWIN");
      expect(archived).not.toContain(sample);

      expect((await call("PATCH", { ...version, paused: true, name: twin.name, style: current.twin!.style })).status).toBe(200);
      expect((await preview(input)).status).toBe(409);
      expect(recorded().match(/PROBE_TWIN/g)).toHaveLength(1);
    } finally {
      await fixture.close();
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);

it("stores only explicitly approved owner lessons and looks them up offline with source metadata", async () => {
  const { fixture, url, owner, call } = await launchTwin();
  try {
    const { creationEpoch } = (await (await call()).json()) as AiTwinView;
    const made = await call("POST", { name: "Thông AI", creationId: randomUUID(), creationEpoch, createConsent: true });
    const twin = ((await made.json()) as AiTwinView).twin!;
    const withVersion = { id: twin.id, revision: twin.revision };
    const question = "Số dư -10 nghĩa là gì?";
    const answer = "Hồ sơ giả lập đang thiếu 10.";
    const request = (path: string, method: string, data: object, headers: Record<string, string> = owner) =>
      fetch(url + path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data) });
    const teach = { ...withVersion, question, answer, saveAsLesson: true };
    expect((await request(AI_TWIN_LESSONS_PATH, "POST", { ...teach, saveAsLesson: false })).status).toBe(400);
    expect((await request(AI_TWIN_LESSONS_PATH, "POST", { ...teach, source: "model" })).status).toBe(400);
    expect((await request(AI_TWIN_LESSONS_PATH, "POST", teach, {})).status).toBeGreaterThanOrEqual(400);

    const saved = await request(AI_TWIN_LESSONS_PATH, "POST", teach);
    expect(saved.status).toBe(200);
    const next = await saved.json() as AiTwinView;
    const learned = next.lessons![0]!;
    const version = { id: twin.id, revision: next.twin!.revision };
    expect(learned).toMatchObject({ question, answer, source: "owner", id: expect.any(String) });
    expect((await request(AI_TWIN_LESSONS_PATH, "POST", { ...teach, ...version, question: "SỐ DƯ -10 NGHĨA LÀ GÌ" })).status).toBe(409);
    const lookup = { ...version, question: question.toUpperCase() };
    const recalled = await request(AI_TWIN_LOOKUP_PATH, "POST", lookup);
    expect(recalled.headers.get("cache-control")).toBe("private, no-store");
    expect(await recalled.json()).toEqual({ lesson: learned });
    expect(await (await request(AI_TWIN_LOOKUP_PATH, "POST", { ...lookup, question: "Số dư 10 nghĩa là gì?" })).json()).toEqual({ lesson: null });
    expect((await request(AI_TWIN_LOOKUP_PATH, "POST", lookup, {})).status).toBeGreaterThanOrEqual(400);

    const removed = await request(AI_TWIN_LESSONS_PATH, "DELETE", { ...version, lessonId: learned.id });
    expect(removed.status).toBe(200);
    const replaced = (await removed.json()) as AiTwinView;
    expect(replaced.statusOnly).toBe(true);
    expect(((await (await call()).json()) as AiTwinView).lessons).toEqual([]);
    expect((await request(AI_TWIN_LOOKUP_PATH, "POST", lookup)).status).toBe(409);
    expect(await (await request(AI_TWIN_LOOKUP_PATH, "POST", { ...lookup, revision: replaced.twin!.revision })).json()).toEqual({ lesson: null });
    expect(readFileSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8")).not.toContain(answer);
  } finally {
    await fixture.close();
  }
}, 90_000);

it("resolves an approved alias through the API without invoking the provider", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-twin-alias-api-"));
  const log = join(scratch, "prompts.jsonl");
  const { fixture, url, owner, phone, call } = await launchTwin({ FAKE_CLAUDE_TEXT_LOG: log, FAKE_CLAUDE_VERSION: "2.1.321" });
  try {
    const { creationEpoch } = await (await call()).json() as AiTwinView;
    const view = await (await call("POST", { name: "Twin", creationId: randomUUID(), creationEpoch, createConsent: true })).json() as AiTwinView;
    const post = (path: string, body: object) => fetch(url + path, { method: "POST", headers: { ...owner, "content-type": "application/json" }, body: JSON.stringify(body) });
    const saved = await post(AI_TWIN_LESSONS_PATH, { id: view.twin!.id, revision: view.twin!.revision, question: "Chính sách hoàn tiền?", aliases: ["Bao giờ được hoàn tiền?"], answer: "Đáp án giả lập", saveAsLesson: true });
    expect(saved.status).toBe(200);
    const next = await saved.json() as AiTwinView;
    const response = await post(AI_TWIN_LOOKUP_PATH, { id: next.twin!.id, revision: next.twin!.revision, question: "BAO GIỜ ĐƯỢC HOÀN TIỀN！", useProvider: true, key: next.preview!.key });
    expect(await response.json()).toEqual({ lesson: next.lessons![0] });
    const release = await fetch(url + AI_TWIN_PATH + "/inbox-exact-lessons", { headers: owner });
    expect(release.status).toBe(200);
    expect(JSON.stringify(await release.json())).not.toContain("Bao giờ được hoàn tiền");
    const granted = await fetch(url + AI_TWIN_PHONE_PATH, { method: "PATCH", headers: { ...owner, "content-type": "application/json" },
      body: JSON.stringify({ id: next.twin!.id, revision: next.twin!.revision, enabled: true }) });
    expect(granted.status).toBe(200);
    const enabled = await granted.json() as AiTwinView;
    const phoneLookup = await fetch(url + AI_TWIN_LOOKUP_PATH, { method: "POST", headers: { ...phone, "content-type": "application/json" },
      body: JSON.stringify({ id: enabled.twin!.id, revision: enabled.twin!.revision, question: "Bao giờ được hoàn tiền?" }) });
    const phoneResult = await phoneLookup.json() as { lesson: { answer: string } };
    expect(phoneResult.lesson.answer).toBe("Đáp án giả lập");
    expect(phoneResult.lesson).not.toHaveProperty("aliases");
    const revoke = await fetch(url + AI_TWIN_PHONE_PATH, { method: "PATCH", headers: { ...owner, "content-type": "application/json" },
      body: JSON.stringify({ id: enabled.twin!.id, revision: enabled.twin!.revision, enabled: false }) });
    expect(revoke.status).toBe(200);
    const revoked = await revoke.json() as AiTwinView;
    const denied = await fetch(url + AI_TWIN_LOOKUP_PATH, { method: "POST", headers: { ...phone, "content-type": "application/json" },
      body: JSON.stringify({ id: revoked.twin!.id, revision: revoked.twin!.revision, question: "Bao giờ được hoàn tiền?" }) });
    expect(denied.status).toBe(404);
    const longLesson = { id: revoked.twin!.id, revision: revoked.twin!.revision, question: "問".repeat(250),
      aliases: [..."天地玄黄宇宙洪荒"].map(char => "文".repeat(249) + char), answer: "答".repeat(750), saveAsLesson: true };
    expect(Buffer.byteLength(JSON.stringify(longLesson))).toBeGreaterThan(8_192);
    expect((await post(AI_TWIN_LESSONS_PATH, longLesson)).status).toBe(200);
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").not.toContain("Find a saved FAQ question");
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);

it("does not invoke semantic recall when visible lessons contain ambiguous duplicates", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-twin-ambiguous-"));
  const log = join(scratch, "prompts.jsonl");
  const { fixture, url, owner, call } = await launchTwin({ FAKE_CLAUDE_TEXT_LOG: log, FAKE_CLAUDE_VERSION: "2.1.321" });
  try {
    const { creationEpoch } = await (await call()).json() as AiTwinView;
    let view = await (await call("POST", { name: "Twin", creationId: randomUUID(), creationEpoch, createConsent: true })).json() as AiTwinView;
    const post = (path: string, body: object) => fetch(url + path, { method: "POST", headers: { ...owner, "content-type": "application/json" }, body: JSON.stringify(body) });
    for (const question of ["Chính sách hoàn tiền là gì?", "Chính sách đổi hàng là gì?"]) {
      const response = await post(AI_TWIN_LESSONS_PATH, { id: view.twin!.id, revision: view.twin!.revision, question, answer: "Đáp án giả lập", saveAsLesson: true, allowProvider: true });
      expect(response.status).toBe(200);
      view = await response.json() as AiTwinView;
    }
    const file = join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR, "profile.json");
    const state = JSON.parse(readFileSync(file, "utf8"));
    state.twin.lessons.push({ ...state.twin.lessons[0], id: randomUUID(), answer: "Đáp án khác" });
    writeFileSync(file, JSON.stringify(state));
    const version = { id: view.twin!.id, revision: view.twin!.revision };
    const exact = await post(AI_TWIN_LOOKUP_PATH, { ...version, question: "Chính sách đổi hàng là gì?" });
    expect(await exact.json()).toEqual({ lesson: view.lessons![1] });
    const response = await post(AI_TWIN_LOOKUP_PATH, { ...version, question: "Chính sách hoàn tiền thế nào?", useProvider: true, key: view.preview!.key });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ lesson: null });
    state.twin.lessons[2].question = "Chính sách khác?";
    writeFileSync(file, JSON.stringify(state));
    const conflicting = state.twin.lessons[2];
    const fingerprint = createHash("sha256").update(JSON.stringify([conflicting.id, conflicting.question, conflicting.answer,
      conflicting.origin ?? null, conflicting.allowProvider ?? false, conflicting.updatedAt])).digest("hex");
    writeFileSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR, "aliases.json"), JSON.stringify({ schemaVersion: 1, workspace: state.workspace,
      twinId: state.twin.id, revision: state.twin.revision, entries: [{ lessonId: conflicting.id, fingerprint, aliases: ["Chính sách hoàn tiền là gì?"] }] }), { mode: 0o600 });
    const localConflict = await post(AI_TWIN_LOOKUP_PATH, { ...version, question: "Chính sách hoàn tiền là gì?" });
    expect(await localConflict.json()).toEqual({ lesson: null, ambiguous:true });
    const aliasConflict = await post(AI_TWIN_LOOKUP_PATH, { ...version, question: "Chính sách hoàn tiền là gì?", useProvider: true, key: view.preview!.key });
    expect(aliasConflict.status).toBe(200);
    expect(await aliasConflict.json()).toEqual({ lesson: null });
    const uniqueQuestion = "Chính sách khác?";
    const direct = await post(AI_TWIN_LOOKUP_PATH, { ...version, question: uniqueQuestion });
    expect(((await direct.json()) as { lesson: { id: string } }).lesson.id).toBe(conflicting.id);
    const withProvider = await post(AI_TWIN_LOOKUP_PATH, { ...version, question: uniqueQuestion, useProvider: true, key: view.preview!.key });
    expect(withProvider.status).toBe(200);
    expect(((await withProvider.json()) as { lesson: { id: string } }).lesson.id).toBe(conflicting.id);
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").not.toContain("Find a saved FAQ question");
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);

it("recalls a Vietnamese paraphrase on request, abstains on different amounts, and sends answers only to a grounded draft", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-twin-recall-"));
  const routes = join(scratch, "routes.json");
  const log = join(scratch, "prompts.jsonl");
  const canonical = "Bên mình hoàn tiền trong bao lâu?";
  const answer = "Mốc hoàn tiền nội bộ là hai ngày.";
  const question = "Sau mấy ngày tôi nhận lại tiền?";
  writeFileSync(routes, JSON.stringify({ "approvedLesson": "Chúng tôi hoàn tiền trong hai ngày.", "Verify this possible FAQ match": "SAME", [question]: "0", "Khi nào chốt lịch họp": "NONE" }));
  const { fixture, url, owner, call } = await launchTwin({
    FAKE_CLAUDE_TEXT_ROUTES: routes, FAKE_CLAUDE_TEXT_LOG: log, FAKE_CLAUDE_VERSION: "2.1.321",
  });
  try {
    const initial = await (await call()).json() as AiTwinView;
    const view = await (await call("POST", {
      name: "Twin kiểm thử", creationId: randomUUID(), creationEpoch: initial.creationEpoch, createConsent: true,
    })).json() as AiTwinView;
    const post = (path: string, input: object) => fetch(url + path, {
      method: "POST", headers: { ...owner, "content-type": "application/json" }, body: JSON.stringify(input),
    });
    const teach = async (current: AiTwinView, question: string, answer: string, allowProvider = true) => {
      const response = await post(AI_TWIN_LESSONS_PATH, { id: current.twin!.id, revision: current.twin!.revision, question, answer, saveAsLesson: true, allowProvider });
      expect(response.status).toBe(200);
      return await response.json() as AiTwinView;
    };
    const one = await teach(view, canonical, answer);
    const amount = await teach(one, "Phí hủy là -10 đúng không?", "Giá trị âm trong hồ sơ giả lập.");
    const two = await teach(amount, "Câu hỏi riêng chỉ được tra nội bộ", "Đáp án vẫn giữ riêng tư", false);
    const three = await teach(two, "Are tripods allowed in the gallery?", "Tripods are not allowed.");
    const provider = three.preview!;
    const version = { id: three.twin!.id, revision: three.twin!.revision };
    const choice = { ...version, question, useProvider: true, key: provider.key };
    const read = () => existsSync(log) ? readFileSync(log, "utf8") : "";
    expect(await (await post(AI_TWIN_LOOKUP_PATH, { ...version, question })).json()).toEqual({ lesson: null });
    expect(read()).not.toContain(question);
    expect(await (await post(AI_TWIN_LOOKUP_PATH, choice)).json()).toEqual({ lesson: three.lessons![0], match: "semantic" });
    expect(read()).toContain(canonical);
    expect(read()).not.toContain(answer);
    expect(read()).not.toContain("Câu hỏi riêng chỉ được tra nội bộ");
    expect(read()).not.toContain("Phí hủy là -10 đúng không?");
    const before = read();
    expect(await (await post(AI_TWIN_LOOKUP_PATH, { ...choice, question: "Phí hủy là +10 đúng không?" })).json()).toEqual({ lesson: null });
    expect(read()).toBe(before);
    expect(await (await post(AI_TWIN_LOOKUP_PATH, { ...choice, question: "Why does the gallery prohibit tripods?" })).json()).toEqual({ lesson: null });
    expect(read()).toBe(before);
    expect(await (await post(AI_TWIN_LOOKUP_PATH, { ...choice, question: "Khi nào chốt lịch họp?" })).json()).toEqual({ lesson: null });
    expect((await post(AI_TWIN_LOOKUP_PATH, { ...choice, key: randomUUID() })).status).toBe(409);
    expect(await (await post(AI_TWIN_PREVIEW_PATH, { ...choice, useMemory: true })).json()).toEqual({
      draft: "Chúng tôi hoàn tiền trong hai ngày.", lesson: three.lessons![0], match: "semantic",
    });
    expect(read().split("\n").filter(line => line.includes(answer))).toHaveLength(1);
    const localMemory = [{scope:"twin",kind:"skill",name:"legacy.md",text:"Obsolete quote 199"}];
    for (const options of [{}, {useMemory:true}]) {
      const request = {...choice,...options,localMemory,question:"CÂU HỎI RIÊNG CHỈ ĐƯỢC TRA NỘI BỘ?"};
      expect((await post(AI_TWIN_PREVIEW_PATH, request)).status).toBe(200);
      expect(read()).not.toContain("Obsolete quote 199");
      expect(read()).not.toContain("Đáp án vẫn giữ riêng tư");
    }
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);

it("reviews older private chat answers by revision and learns style only from proven desktop sends", async () => {
  const { fixture, url, owner, phone, call } = await launchTwin();
  try {
    const request = async (path: string, method = "GET", body?: unknown) => fetch(url + path, {
      method, headers: { ...owner, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const { creationEpoch } = await (await call()).json() as AiTwinView;
    const view = await (await call("POST", { name: "Twin", creationEpoch, creationId: randomUUID(), createConsent: true })).json() as AiTwinView;
    const named = async (name: string) => {
      const response = await request("/api/bots", "POST", { name });
      expect(response.status).toBe(201);
      return (await response.json() as { bot: { id: string; threadId: string } }).bot;
    };
    const selected = await named("Approved chat");
    const excluded = await named("Other chat");
    const send = async (bot: typeof selected, text: string) => {
      const response = await request(`/api/bots/${bot.id}/messages`, "POST", { text, threadId: bot.threadId, sendId: randomUUID() });
      expect(response.status).toBe(202);
    };
    await send(selected, "Mình thường gửi báo giá sau cuộc họp.");
    await send(selected, "Tôi có thể nhờ bạn ghi chú cuộc họp?");
    await send(selected, "Báo cáo nội bộ được gửi vào thứ Sáu.");
    const faq = { question: "Khi nào chốt sổ?", answer: "Chốt sổ vào trưa thứ Sáu." };
    await send(selected, `Hỏi: ${faq.question}\nĐáp: ${faq.answer}`);
    await send(selected, "Liên hệ fixture@example.test để nhận dữ liệu.");
    await send(excluded, "Nội dung riêng từ cuộc trò chuyện khác.");
    const learning = () => request(AI_TWIN_LEARNING_PATH).then(r => r.json() as Promise<AiTwinLearningView>);
    expect((await learning()).examples).toEqual([]);
    const version = { id: view.twin!.id, revision: view.twin!.revision };
    const enabled = await request(AI_TWIN_LEARNING_PATH, "PATCH", { ...version, thread: selected.threadId, enabled: true });
    expect(enabled.status).toBe(200);
    let learned = await enabled.json() as AiTwinView;
    expect((await learning()).style).toBeUndefined();
    const learnedStyles = await learning();
    expect(learnedStyles.examples.map(entry => entry.text)).toEqual([
      faq.answer, "Báo cáo nội bộ được gửi vào thứ Sáu.", "Mình thường gửi báo giá sau cuộc họp.",
    ]);
    const candidate = learnedStyles.examples[0]!;
    expect(candidate).toMatchObject({ thread: selected.threadId, question: faq.question });
    expect(JSON.stringify(learnedStyles.examples)).not.toContain("fixture@example.test");
    expect(JSON.stringify(learnedStyles.examples)).not.toContain("Nội dung riêng");
    const stored = readFileSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8");
    expect(stored).not.toContain("Báo cáo nội bộ");
    expect(stored).not.toContain(faq.answer);
    const lessonFromExample = {
      ...faq,
      example: { thread: candidate.thread, message: candidate.message, digest: candidate.digest, confirmMyAnswer: true },
      saveAsLesson: true,
    };
    const addSecond = await request(AI_TWIN_LEARNING_PATH, "PATCH", { ...version, revision: learned.twin!.revision, thread: excluded.threadId, enabled: true });
    expect(addSecond.status).toBe(200);
    learned = await addSecond.json() as AiTwinView;
    await send(excluded, `Hỏi: ${faq.question}\nĐáp: Liên hệ fixture@example.test để xác nhận.`);
    await expect.poll(async () => (await learning()).conflictingQuestions, { timeout: 20_000 }).toContain(faq.question);
    expect(JSON.stringify(await learning())).not.toContain("fixture@example.test");
    const staleSuggestion = await request(AI_TWIN_LESSONS_PATH, "POST", { ...version, revision: learned.twin!.revision, ...lessonFromExample });
    expect(staleSuggestion.status).toBe(409);
    expect(await staleSuggestion.json()).toEqual({ error: "twin_source_review_needed" });
    const secondQuestion = "Ai duyệt báo cáo tháng?";
    await send(selected, `Hỏi: ${secondQuestion}\nĐáp: Nhóm tài chính.`);
    await send(excluded, `Hỏi: Ai liên hệ fixture@example.test?\nĐáp: Nhóm kế toán.\nHỏi: ${secondQuestion}\nĐáp: Nhóm bán hàng.`);
    await expect.poll(async () => (await learning()).conflictingQuestions, { timeout: 20_000 }).toContain(secondQuestion);
    expect(JSON.stringify(await learning())).not.toContain("fixture@example.test");
    await send(excluded, `Hỏi: ${faq.question}\nĐáp: Chốt sổ vào thứ Hai. ${"x".repeat(2_001)}`);
    await expect.poll(async () => (await learning()).incompleteSources, { timeout: 20_000 }).toContain(excluded.threadId);
    const removeSecond = await request(AI_TWIN_LEARNING_PATH, "PATCH", { ...version, revision: learned.twin!.revision, thread: excluded.threadId, enabled: false });
    expect(removeSecond.status).toBe(200);
    learned = await removeSecond.json() as AiTwinView;
    const approved = await request(AI_TWIN_LESSONS_PATH, "POST", {
      ...version, revision: learned.twin!.revision, ...lessonFromExample,
    });
    expect(approved.status).toBe(200);
    const approvedView = await approved.json() as AiTwinView;
    expect(approvedView.lessons).toEqual([expect.objectContaining({ ...faq, source: "owner" })]);
    expect(approvedView.lessons?.[0]).not.toHaveProperty("allowProvider");
    expect((await request(AI_TWIN_LEARNING_PATH, "PATCH", { ...version, thread: selected.threadId, enabled: false })).status).toBe(409);
    const revoked = await request(AI_TWIN_LEARNING_PATH, "PATCH", {
      ...version, revision: approvedView.twin!.revision, thread: selected.threadId, enabled: false,
    });
    expect(revoked.status).toBe(200);
    const revokedView = await revoked.json() as AiTwinView;
    const blockedSave = await request(AI_TWIN_LESSONS_PATH, "POST", {
      ...version, revision: revokedView.twin!.revision, ...lessonFromExample, question: "Một bài học sao chép từ nguồn đã thu hồi?",
    });
    expect(blockedSave.status).toBe(409);
    expect(revokedView.statusOnly).toBe(true);
    expect(((await (await call()).json()) as AiTwinView).lessons).toEqual(approvedView.lessons);
    expect(await learning()).toMatchObject({ examples: [] });
    expect((await learning()).style).toBeUndefined();
    const allPath = AI_TWIN_LEARNING_PATH + "/all-personal";
    const phoneGrant = await fetch(url + allPath, { method: "PATCH", headers: { ...phone, "content-type": "application/json" },
      body: JSON.stringify({ id: revokedView.twin!.id, revision: revokedView.twin!.revision, enabled: true }) });
    expect(phoneGrant.status).toBe(403);
    const allGrant = await request(allPath, "PATCH", { id: revokedView.twin!.id, revision: revokedView.twin!.revision, enabled: true });
    expect(allGrant.status).toBe(200);
    const automatic = await allGrant.json() as AiTwinView;
    expect(automatic.desktopForwardOnly).toBe(true);
    expect((await learning()).examples).toEqual([]);
    const newTask = await request(`/api/bots/${selected.id}/tasks`, "POST", { title: "Future desktop chat" });
    expect(newTask.status).toBe(201);
    const { task } = await newTask.json() as { task: { threadId: string } };
    const future = { question: "When do parcels arrive?", answer: "Every Friday at noon." };
    await send({ ...selected, threadId: task.threadId }, `Q: ${future.question}\nA: ${future.answer}`);
    const futureExample = (await learning()).examples.find(row => row.thread === task.threadId);
    expect(futureExample?.digest).toBeTruthy();
    const approvedAutomatic = await request(AI_TWIN_LESSONS_PATH, "POST", {
      id: automatic.twin!.id, revision: automatic.twin!.revision, ...future, saveAsLesson: true,
      example: { thread: task.threadId, message: futureExample!.message, digest: futureExample!.digest },
    });
    expect(approvedAutomatic.status).toBe(200);
    const withAutomatic = await approvedAutomatic.json() as AiTwinView;
    expect(withAutomatic.lessons?.some(lesson => lesson.answer === future.answer)).toBe(true);
    await expect.poll(async () => {
      const response = await request(`/api/threads/${task.threadId}/messages`);
      expect(response.status).toBe(200);
      const { messages } = await response.json() as { messages: Message[] };
      return messages.find(row => row.id === futureExample!.message)?.requestPending;
    }, { timeout: 30_000 }).toBe(false);
    for (const signIn of [
      { admins: ["one@example.test", "two@example.test"], members: [] },
      { admins: ["@example.test"], members: [] },
      { admins: ["one@example.test"], members: ["member@example.test"] },
    ]) {
      expect((await request("/api/config", "PUT", { signIn })).status).toBe(200);
      const shared = await (await call()).json() as AiTwinView;
      expect(shared.canEnableAllPersonal).toBeFalsy();
      expect(shared.desktopForwardOnly).toBeFalsy();
      expect(shared.lessons).toEqual([]);
      expect((await learning()).examples).toEqual([]);
      expect((await request(allPath, "PATCH", { id: shared.twin!.id, revision: shared.twin!.revision, enabled: true })).status).toBe(403);
    }
    const current = await (await call()).json() as AiTwinView;
    const disable = await request(allPath, "PATCH", { id: current.twin!.id, revision: current.twin!.revision, enabled: false });
    expect(disable.status, await disable.clone().text()).toBe(200);
    expect(await disable.json()).toMatchObject({ statusOnly: true });
    const disabled = await (await call()).json() as AiTwinView;
    expect(disabled.lessons?.some(lesson => lesson.answer === future.answer)).toBe(false);
    const scopeFile = join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR, "personal-scope.json");
    writeFileSync(scopeFile, JSON.stringify({ twin: revokedView.twin!.id, revision: revokedView.twin!.revision, enabled: true }), { mode: 0o600 });
    expect((await learning()).examples).toEqual([]);
    expect((await request(`/api/bots/${selected.id}`, "DELETE")).status).toBe(200);
    const afterSourceRemoval = await (await call()).json() as AiTwinView;
    expect(afterSourceRemoval.lessons).toEqual([]);
    expect(afterSourceRemoval.twin!.revision).toBeGreaterThanOrEqual(disabled.twin!.revision);
    const allRevoke = await request(allPath, "PATCH", { id: afterSourceRemoval.twin!.id, revision: afterSourceRemoval.twin!.revision, enabled: false });
    expect(allRevoke.status, await allRevoke.clone().text()).toBe(200);
    const afterDelete = await (await call()).json() as AiTwinView;
    expect(afterDelete.lessons).toEqual([]);
    expect(JSON.stringify(afterDelete)).not.toContain(faq.answer);
    const lookup = await request(AI_TWIN_LOOKUP_PATH, "POST", { id: afterDelete.twin!.id, revision: afterDelete.twin!.revision, question: faq.question });
    expect(await lookup.json()).toEqual({ lesson: null });
    expect(readFileSync(join(fixture.info.dataDir, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8")).not.toContain(faq.answer);
  } finally {
    await fixture.close();
  }
}, 90_000);

it("publishes only explicitly released answers in the approved room and revokes on lesson edit", async () => {
  const { fixture, url, owner, call } = await launchTwin();
  try {
    const request = async (path: string, method = "GET", body?: unknown) => fetch(url + path, {
      method, headers: { ...owner, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const { creationEpoch } = await (await call()).json() as AiTwinView;
    const view = await (await call("POST", { name: "Twin", creationEpoch, creationId: randomUUID(), createConsent: true })).json() as AiTwinView;
    const question = "Khi nào họp nhóm?";
    const answer = "Câu trả lời nhóm giả lập: chiều thứ Sáu.";
    const taught = await (await request(AI_TWIN_LESSONS_PATH, "POST", {
      id: view.twin!.id, revision: view.twin!.revision, question, answer, saveAsLesson: true,
    })).json() as AiTwinView;
    const bot = await (await request("/api/bots", "POST", { name: "Participant fixture" })).json() as { bot: { id: string } };
    async function room(name: string) {
      const made = await request("/api/groups", "POST", { name, memberIds: [bot.bot.id], defaultResponder: { kind: "mentions" } });
      expect(made.status).toBe(201);
      const { group } = await made.json() as { group: { id: string; threadId: string } };
      const setup = await request(`/api/groups/${group.id}/setup`, "PATCH", {
        action: "complete", cwd: null, bulletin: "", defaultResponder: { kind: "mentions" },
      });
      expect(setup.status).toBe(200);
      return group;
    }
    const approved = await room("Approved fixture group");
    const other = await room("Other fixture group");
    const version = { id: taught.twin!.id, revision: taught.twin!.revision };
    const grant = await request(AI_TWIN_DELEGATION_PATH, "PATCH", { ...version, room: approved.id, lesson: taught.lessons![0]!.id, enabled: true });
    expect(grant.status).toBe(200);
    const granted = await grant.json() as AiTwinView;
    const send = (room: typeof approved, text: string, sendId = randomUUID()) =>
      request(`/api/groups/${room.id}/messages`, "POST", { text, sendId, threadId: room.threadId });
    const messages = async (group: typeof approved) => {
      const body = await (await request(`/api/threads/${group.threadId}/messages`)).json() as {
        messages: Array<{ id: string; text?: string; from?: { botId: string; name: string }; replyToId?: string; sendId?: string }>;
      };
      return body.messages;
    };
    const replies = async (group: typeof approved) => (await messages(group)).filter(line => line.from?.botId === "ai-twin");
    expect((await send(other, "/twin " + question)).status).toBe(409);
    expect((await send(other, "@AITwin " + question)).status).toBe(409);
    expect((await send(approved, "@AICouncil.other Share")).status).toBe(400);
    expect((await send(approved, "@AICouncil @AITwin Share")).status).toBe(409);
    expect((await send(approved, "/twin unapproved question")).status).toBe(409);
    expect((await send(other, "@AI Twin " + question)).status).toBe(202);
    expect(await replies(other)).toEqual([]);
    expect((await send(approved, question)).status).toBe(202);
    expect(await replies(approved)).toEqual([]);
    const sendId = randomUUID();
    const sent = await send(approved, "/twin " + question, sendId);
    expect(sent.status).toBe(202);
    await expect.poll(async () => (await replies(approved)).length, { timeout: 15_000 }).toBe(1);
    const message = (await messages(approved)).find((line) => line.sendId === sendId)!;
    expect(message).toBeDefined();
    const replayed = await send(approved, "/twin " + question, sendId);
    expect(replayed.status).toBe(202);
    expect(await replayed.json()).toMatchObject({ message: { id: message.id } });
    expect(await replies(approved)).toEqual([expect.objectContaining({ text: answer, replyToId: message.id, from: expect.objectContaining({ name: "AI Twin" }) })]);

    const combinedId = randomUUID();
    const share = () => send(approved, "@AICouncil @AITwin Share", combinedId);
    expect((await share()).status).toBe(202);
    await expect.poll(async () => (await messages(approved)).filter(m => m.sendId === combinedId).length).toBe(1);
    expect((await share()).status).toBe(202);
    expect((await messages(approved)).find(m => m.sendId === combinedId)?.replyToId).toBeUndefined();
    expect((await send(other, "/council --board-twin Share")).status).toBe(409);
    const edit = await request(AI_TWIN_LESSONS_PATH, "POST", {
      ...version, revision: granted.twin!.revision, lessonId: taught.lessons![0]!.id, question, answer: "Mốc mới chỉ dùng riêng.", saveAsLesson: true,
    });
    expect(edit.status).toBe(200);
    expect((await edit.json() as AiTwinView).controls?.delegations).toEqual([]);
    expect((await share()).status).toBe(202);
    expect((await messages(approved)).filter(m => m.sendId === combinedId)).toHaveLength(1);
    expect((await send(approved, "/council --board-twin Share")).status).toBe(409);
    expect((await send(approved, "@AI Twin " + question)).status).toBe(202);
    expect(await replies(approved)).toHaveLength(1);
  } finally {
    await fixture.close();
  }
}, 90_000);

it("gives an opted-in companion only the private lookup and draft routes, then closes access on revocation", async () => {
  const { fixture, url, owner, phone, call } = await launchTwin();
  try {
    const { creationEpoch } = await (await call()).json() as AiTwinView;
    const made = await (await call("POST", { name: "Fixture", creationEpoch, creationId: randomUUID(), createConsent: true })).json() as AiTwinView;
    const request = (path: string, method: string, body: object, headers: Record<string, string> = owner) => fetch(url + path, {
      method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const version = { id: made.twin!.id, revision: made.twin!.revision };
    expect((await call("GET", undefined, phone)).status).toBe(404);
    const enabled = await request(AI_TWIN_PHONE_PATH, "PATCH", { ...version, enabled: true });
    expect(enabled.status).toBe(200);
    const current = await enabled.json() as AiTwinView;
    const read = await call("GET", undefined, phone);
    expect(read.status).toBe(200);
    const mobile = await read.json() as AiTwinView;
    expect(mobile.twin?.name).toBe("Fixture");
    expect(mobile).not.toHaveProperty("lessons");
    expect(mobile).not.toHaveProperty("controls");
    const next = { ...version, revision: current.twin!.revision };
    expect(await (await request(AI_TWIN_LOOKUP_PATH, "POST", { ...next, question: "A question" }, phone)).json()).toEqual({ lesson: null });
    expect((await request(AI_TWIN_PHONE_PATH, "PATCH", { ...next, enabled: false }, phone)).status).toBe(403);
    expect((await call("GET", undefined, { ...phone, "x-openmausbot-companion-auth": "fake" })).status).toBe(403);
    expect((await request(AI_TWIN_PHONE_PATH, "PATCH", { ...next, enabled: false })).status).toBe(200);
    expect((await call("GET", undefined, phone)).status).toBe(404);
  } finally {
    await fixture.close();
  }
}, 90_000);

it("forgets exactly the selected lessons and their grants only for the owner", async () => {
  const { fixture, url, owner, phone, call } = await launchTwin();
  try {
    const request = (path: string, method: string, data: unknown, headers: Record<string, string> = owner) => fetch(url + path, {
      method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(data),
    });
    const { creationEpoch } = await (await call()).json() as AiTwinView;
    let view = await (await call("POST", { name: "Fixture", creationEpoch, creationId: randomUUID(), createConsent: true })).json() as AiTwinView;
    const version = () => ({ id: view.twin!.id, revision: view.twin!.revision });
    for (const question of ["First question?", "Second question?", "Keep question?"]) {
      const response = await request(AI_TWIN_LESSONS_PATH, "POST", { ...version(), question, answer: question + " answer", saveAsLesson: true });
      expect(response.status).toBe(200); view = await response.json() as AiTwinView;
    }
    const bot = await (await request("/api/bots", "POST", { name: "Fixture member" })).json() as { bot: { id: string } };
    const created = await request("/api/groups", "POST", { name: "Fixture room", memberIds: [bot.bot.id] });
    expect(created.status).toBe(201);
    const { group } = await created.json() as { group: { id: string } };
    expect((await request(`/api/groups/${group.id}/setup`, "PATCH", { action: "complete", cwd: null, bulletin: "", defaultResponder: { kind: "mentions" } })).status).toBe(200);
    for (const lesson of view.lessons!) {
      const response = await request(AI_TWIN_DELEGATION_PATH, "PATCH", { ...version(), room: group.id, lesson: lesson.id, enabled: true });
      expect(response.status).toBe(200); view = await response.json() as AiTwinView;
    }
    const phoneEnabled = await request(AI_TWIN_PHONE_PATH, "PATCH", { ...version(), enabled: true });
    expect(phoneEnabled.status).toBe(200); view = await phoneEnabled.json() as AiTwinView;
    const ids = view.lessons!.slice(0, 2).map((lesson) => lesson.id), kept = view.lessons![2]!.id;
    const body = { ...version(), lessonIds: ids, confirmForget: true };
    expect([403, 404]).toContain((await request(AI_TWIN_FORGET_MANY_PATH, "DELETE", body, phone)).status);
    expect((await request(AI_TWIN_FORGET_MANY_PATH, "DELETE", { ...body, confirmForget: false })).status).toBe(400);
    expect((await request(AI_TWIN_FORGET_MANY_PATH, "DELETE", { ...body, lessonIds: [ids[0], ids[0]] })).status).toBe(400);
    expect((await request(AI_TWIN_FORGET_MANY_PATH, "DELETE", { ...body, lessonIds: [ids[0], randomUUID()] })).status).toBe(409);
    expect((await request(AI_TWIN_FORGET_MANY_PATH, "DELETE", { ...body, revision: body.revision - 1 })).status).toBe(409);
    expect((await (await call()).json() as AiTwinView).lessons).toHaveLength(3);
    const removed = await request(AI_TWIN_FORGET_MANY_PATH, "DELETE", body);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({ statusOnly: true });
    const after = await (await call()).json() as AiTwinView;
    expect(after.lessons?.map((lesson) => lesson.id)).toEqual([kept]);
    expect(after.controls?.delegations).toEqual([{ room: group.id, lesson: kept }]);
    expect((await request(AI_TWIN_FORGET_MANY_PATH, "DELETE", body)).status).toBe(409);
    expect((await (await call()).json() as AiTwinView).lessons?.map((lesson) => lesson.id)).toEqual([kept]);
  } finally { await fixture.close(); }
}, 90_000);

it.each(["one", "selected"])("drops semantic recall when %s lesson is forgotten while the provider is running", async (mode) => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-twin-revoke-"));
  const log = join(scratch, "calls.jsonl");
  const { fixture, url, owner, call } = await launchTwin({ FAKE_CLAUDE_TEXT_LOG: log, FAKE_CLAUDE_TEXT_HANG: "1", FAKE_CLAUDE_VERSION: "2.1.321" });
  try {
    const { creationEpoch } = await (await call()).json() as AiTwinView;
    const { twin } = await (await call("POST", { name: "Twin", creationEpoch, creationId: randomUUID(), createConsent: true })).json() as AiTwinView;
    const request = (path: string, method: string, data: unknown) => fetch(url + path, {
      method, headers: { ...owner, "content-type": "application/json" }, body: JSON.stringify(data),
    });
    const saved = await (await request(AI_TWIN_LESSONS_PATH, "POST", {
      id: twin!.id, revision: twin!.revision, question: "When is the invoice due?", answer: "Private fixture answer.", saveAsLesson: true, allowProvider: true,
    })).json() as AiTwinView;
    const version = { id: twin!.id, revision: saved.twin!.revision };
    const query = "What is the invoice due date?";
    const pending = request(AI_TWIN_LOOKUP_PATH, "POST", { ...version, question: query, key: saved.preview!.key, useProvider: true });
    await expect.poll(() => existsSync(log) && readFileSync(log, "utf8").includes(query), { timeout: 10_000 }).toBe(true);
    const removal = mode === "one"
      ? request(AI_TWIN_LESSONS_PATH, "DELETE", { ...version, lessonId: saved.lessons![0]!.id })
      : request(AI_TWIN_FORGET_MANY_PATH, "DELETE", { ...version, lessonIds: [saved.lessons![0]!.id], confirmForget: true });
    expect((await removal).status).toBe(200);
    const response = await pending;
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("Private fixture answer.");
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
  } finally {
    await fixture.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}, 90_000);

it("smokes owner-authored Zalo style on the isolated desktop and excludes it from general Twin state and workspace backup", async () => {
  const { fixture, url, owner, call } = await launchTwin();
  const path = url + "/api/ai-twin/zalo-owner-style";
  try {
    expect((await fetch(path)).status).toBe(404);
    const setup = await (await call()).json() as AiTwinView;
    expect(setup.canReviewOwnerStyle).toBe(true);
    const created = await (await call("POST", { name: "Style fixture", creationEpoch: setup.creationEpoch,
      creationId: randomUUID(), createConsent: true })).json() as AiTwinView;
    const twin = created.twin!;
    const post = (body: object) => fetch(path, { method: "POST", headers: { ...owner, "content-type": "application/json" },
      body: JSON.stringify({ id: twin.id, revision: twin.revision, ...body }) });
    const sample = "Dạ, em đang chuẩn bị gói tranh cho buổi trưng bày.";
    const proposal = await (await post({ action: "propose", provenance: "owner-desktop-editor", authorConsent: true, sample })).json() as { proposalId: string };
    expect((await post({ action: "approve", proposalId: proposal.proposalId, approveConsent: true, traits: ["polite", "em"] })).status).toBe(200);
    expect(await (await fetch(path, { headers: owner })).json()).toMatchObject({ approved: { traits: ["polite", "em"], provenance: "owner-desktop-editor" } });
    expect(JSON.stringify(await (await call()).json())).not.toContain("owner-desktop-editor");
    const dataDir = fixture.info.dataDir;
    expect(readFileSync(join(dataDir, AI_TWIN_PRIVATE_DIR, "profile.json"), "utf8")).not.toContain(sample);
    const password = "synthetic workspace archive fixture";
    const backup = await createWorkspaceBackupSnapshot(dataDir, { password, appVersion: "test" });
    const stage = await stageWorkspaceBackup(dataDir, backup.path, { password, currentAppVersion: "test" });
    expect(existsSync(join(stagedWorkspaceData(dataDir, stage.id).data, AI_TWIN_PRIVATE_DIR))).toBe(false);
  } finally { await fixture.close(); }
}, 90_000);
