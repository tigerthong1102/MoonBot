import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer } from "../scripts/control-omb.ts";
import { AI_TWIN_PATH, type AiTwinLearningView, type AiTwinView } from "../shared/ai-twin.ts";

it("learns a new authenticated companion chat only after device consent and withdraws its lesson on revoke", async () => {
  const ownerToken = randomBytes(32).toString("base64url"), companionToken = randomBytes(32).toString("base64url");
  const toolOnly = "Tool output must never become my lesson.";
  const fixture = await launchVerificationServer({ FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", output: "Q: Tool sourced?\nA: " + toolOnly }]),
    OMB_TEST_TWIN_REVIEW: "approve", OMB_TEST_DESKTOP_OWNER_TOKEN: ownerToken,
    OMB_TEST_COMPANION_OWNER_TOKEN: companionToken, OMB_DEV_TRUST_LOCAL_BROWSER: "0" });
  try {
    const device = randomUUID();
    const directory = join(fixture.info.dataDir, ".startupbot-companion");
    mkdirSync(directory, { recursive: true });
    const registry = join(directory, "devices.json");
    const identity = { id: device, tokenHash: createHash("sha256").update("fixture phone").digest("hex") };
    writeFileSync(registry, JSON.stringify({ devices: [identity] }));
    const owner = { "x-openmausbot-desktop-owner": ownerToken };
    const phone = { "x-openmausbot-companion": "1", "x-openmausbot-companion-auth": companionToken, "x-openmausbot-companion-device": device };
    type Grant = { version: string | null; scope: string; enabled: boolean };
    async function request<T = AiTwinView>(path: string, method = "GET", body?: object, headers: Record<string, string> = owner) {
      const result = await fetch(fixture.info.url + path, { method, headers: { ...headers, "content-type": "application/json" },
        ...(body && { body: JSON.stringify(body) }) });
      return { status: result.status, data: await result.json() as T };
    }
    const { creationEpoch } = (await request(AI_TWIN_PATH)).data;
    const twin = (await request(AI_TWIN_PATH, "POST", { creationEpoch, creationId: randomUUID(), createConsent: true, name: "Fixture" })).data.twin!;
    const all = await request(AI_TWIN_PATH + "/learning/all-personal", "PATCH", { id: twin.id, revision: twin.revision, enabled: true });
    expect(all.status).toBe(200);
    const path = AI_TWIN_PATH + "/owner-phones/" + device;
    const off = await request<Grant>(path);
    expect(off.data).toMatchObject({ version: null, enabled: false });
    expect((await request<Grant>(path, "POST", { ...off.data, enabled: true }, phone)).status).toBeGreaterThanOrEqual(400);
    const on = await request<Grant>(path, "POST", { ...off.data, enabled: true });
    expect(on.data.enabled).toBe(true);
    const bot = (await request<{ bot: { id: string } }>("/api/bots", "POST", { name: "Phone fixture" })).data.bot;
    const task = await request<{ task: { threadId: string } }>(`/api/bots/${bot.id}/tasks`, "POST", { title: "Phone conversation" }, phone);
    expect(task.status).toBe(201);
    const thread = task.data.task.threadId;
    const question = "Khi nào nhóm họp?", answer = "Thứ sáu hằng tuần.";
    const sent = await request(`/api/bots/${bot.id}/messages`, "POST", {
      threadId: thread, sendId: randomUUID(), text: `Hỏi: ${question}\nĐáp: ${answer}`,
    }, phone);
    expect(sent.status).toBe(202);
    const learning = async () => (await request<AiTwinLearningView>(AI_TWIN_PATH + "/learning")).data;
    await expect.poll(async () => {
      const read = await request<{ messages: Array<{ kind: string }> }>(`/api/threads/${thread}/messages`);
      return read.data.messages.map(row => row.kind);
    }, { timeout: 15_000 }).toContain("digest");
    const view = await learning();
    expect(JSON.stringify(view)).not.toContain(toolOnly);
    const example = view.examples.find(x => x.thread === thread)!;
    expect(example?.text).toBe(answer);
    const approved = await request(AI_TWIN_PATH + "/lessons", "POST", { id: twin.id, revision: all.data.twin!.revision,
      question, answer, saveAsLesson: true, example: { thread, message: example.message, digest: example.digest } });
    expect(approved.status).toBe(200);
    expect(approved.data.lessons?.some((x) => x.answer === answer)).toBe(true);
    const desktopBot = (await request<{ bot: { id: string } }>("/api/bots", "POST", { name: "Desktop fixture" })).data.bot;
    const desktop = await request<{ task: { threadId: string } }>(`/api/bots/${desktopBot.id}/tasks`, "POST", { title: "Desktop origin" });
    expect(desktop.status).toBe(201);
    const desktopThread = desktop.data.task.threadId;
    const desktopText = "Q: When do parcels arrive?\nA: Every Friday at noon.";
    const desktopSend = await request<{ message?: { id: string } }>(`/api/bots/${desktopBot.id}/messages`, "POST", { threadId: desktopThread, sendId: randomUUID(), text: desktopText });
    expect(desktopSend.data.message?.id).toBeTruthy();
    expect((await learning()).examples.map(e => e.thread)).toContain(desktopThread);
    for (let i = 0; i < 32; i++) {
      expect((await request(`/api/bots/${bot.id}/tasks`, "POST", { title: `Additional phone chat ${i}` }, phone)).status).toBe(201);
    }
    await expect.poll(async () => (await learning()).personalDiscovery).toBe("too_large");
    writeFileSync(registry, JSON.stringify({ devices: [] }));
    expect((await request(AI_TWIN_PATH)).data.lessons).toEqual([]);
    const restored = await learning();
    expect(restored.examples.map(e => e.thread)).toContain(desktopThread);
    expect((await learning()).examples.some(e => e.thread === thread)).toBe(false);
    writeFileSync(registry, JSON.stringify({ devices: [identity] }));
    expect((await request<Grant>(path, "POST", { ...on.data, enabled: false })).data.enabled).toBe(false);
    expect((await request(AI_TWIN_PATH)).data.lessons).toEqual([]);
    expect((await request<Grant>(path, "POST", { ...on.data, enabled: true })).status).toBe(409);
    const regrant = await request<Grant>(path, "POST", { ...(await request<Grant>(path)).data, enabled: true });
    expect(regrant.status).toBe(200);
    expect((await request(AI_TWIN_PATH)).data.lessons).toEqual([]);
  } finally { await fixture.close(); }
}, 90_000);
