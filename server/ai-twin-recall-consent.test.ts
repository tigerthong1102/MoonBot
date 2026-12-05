import { expect, it, vi } from "vitest";
import type { AiTwinLesson, AiTwinProfile } from "../shared/ai-twin.ts";
import { addHeldSecretScrubber } from "../shared/redact.ts";
import { createAiTwinPreview } from "./ai-twin-preview.ts";

const twin: AiTwinProfile = { id: "twin", name: "Fixture", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 };

function lesson(id: string, question: string, allowed: boolean): AiTwinLesson {
  return { id, question, answer: `Answer ${id}`, source: "owner", updatedAt: 0, ...(allowed ? { allowProvider: true } : {}) };
}

function fixture() {
  const prompts: string[] = [];
  const generateText = vi.fn(async (prompt: string): Promise<string> => { prompts.push(prompt); return prompts.length === 1 ? "0" : "SAME"; });
  const instance = { driverKind: "claudeAgent", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  const preview = createAiTwinPreview({
    selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText }) },
  });
  return { preview, prompts, generateText, key: preview.provider(twin.id)!.key };
}

it("does not call a provider when every lesson lacks permission", async () => {
  const { preview, generateText, key } = fixture();
  const result = await preview.recall(twin, "What is the refund policy?", [lesson("private", "How are refunds handled?", false)], key, new AbortController().signal);
  expect(result).toBeNull();
  expect(generateText).not.toHaveBeenCalled();
});

it("does not send recognizable credentials to a provider or return them from its output", async () => {
  const { preview, generateText, key } = fixture();
  await expect(preview.draft(twin, "My PIN is 1234", key, new AbortController().signal)).rejects.toThrow("twin_preview_unavailable");
  expect(generateText).not.toHaveBeenCalled();
  const legacy = { ...lesson("legacy", "What is the delivery policy?", true), answer: "Basic dXNlcjpwYXNz" };
  await expect(preview.draft(twin, "What is the delivery policy?", key, new AbortController().signal, { lesson: legacy })).rejects.toThrow("twin_preview_unavailable");
  await expect(preview.draft(twin, "Summarize this document", key, new AbortController().signal,
    { lesson: null, zaloEvidence: { citation: "Fixture", quote: '{"pin":"1234"}' } })).rejects.toThrow("twin_preview_unavailable");
  await expect(preview.draft({ ...twin, style: "My PIN is 1234" }, "What is the policy?", key, new AbortController().signal)).rejects.toThrow("twin_preview_unavailable");
  expect(generateText).not.toHaveBeenCalled();
  expect(await preview.recall(twin, legacy.question, [legacy], key, new AbortController().signal)).toBeNull();
  expect(generateText).not.toHaveBeenCalled();
  generateText.mockResolvedValueOnce("My PIN is 1234");
  await expect(preview.draft(twin, "What is the delivery policy?", key, new AbortController().signal)).rejects.toThrow("twin_preview_unavailable");
});

it("checks current authorization at the moment a queued provider request starts", async () => {
  let allowed = true, sent = 0;
  const instance = { driverKind: "claudeAgent", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  const preview = createAiTwinPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: async (_prompt, options) => {
      allowed = false;
      options?.beforeRequest?.();
      sent++;
      return "Fixture response";
    } }) } });
  const current = () => { if (!allowed) throw new Error("authorization revoked"); };
  await expect(preview.draft(twin, "What is the delivery policy?", preview.provider(twin.id)!.key, new AbortController().signal, undefined, current)).rejects.toThrow("authorization revoked");
  expect(sent).toBe(0);
});

it.each([1, 2])("rechecks authorization at semantic provider request %s", async blockedRequest => {
  let request = 0, sent = 0;
  const instance = { driverKind: "claudeAgent", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  const preview = createAiTwinPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: async (_prompt, options) => {
      request++;
      options?.beforeRequest?.();
      sent++;
      return request === 1 ? "0" : "SAME";
    } }) } });
  const current = () => { if (request === blockedRequest) throw new Error("authorization revoked"); };
  await expect(preview.recall(twin, "What is the delivery policy?", [lesson("one", "What is the delivery policy?", true)], preview.provider(twin.id)!.key, new AbortController().signal, current)).rejects.toThrow("authorization revoked");
  expect(sent).toBe(blockedRequest - 1);
});

it("rechecks held secrets when a queued request starts", async () => {
  const secret = "synthetic-sensitive-fixture", instance = { driverKind: "claudeAgent", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  let sent = 0, remove = () => {};
  const preview = createAiTwinPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: async (_prompt, options) => {
      remove = addHeldSecretScrubber(text => text.replaceAll(secret, "[held]"));
      options?.beforeRequest?.(); sent++; return "Fixture response";
    } }) } });
  try {
    await expect(preview.draft(twin, `Question ${secret}`, preview.provider(twin.id)!.key, new AbortController().signal)).rejects.toThrow("twin_preview_unavailable");
    expect(sent).toBe(0);
  } finally { remove(); }
});

it("withholds a response if a secret becomes protected while the provider is running", async () => {
  const secret = "synthetic-newly-protected-fixture", instance = { driverKind: "claudeAgent", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  let remove = () => {};
  const preview = createAiTwinPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: async (_prompt, options) => {
      options?.beforeRequest?.();
      remove = addHeldSecretScrubber(text => text.replaceAll(secret, "[held]"));
      return "Fixture response";
    } }) } });
  try {
    await expect(preview.draft(twin, `Question ${secret}`, preview.provider(twin.id)!.key, new AbortController().signal)).rejects.toThrow("twin_preview_unavailable");
  } finally { remove(); }
});

it.each([true, false])("refuses ambiguous duplicate questions even when provider permission is %s", async (allowed) => {
  const { preview, generateText, key } = fixture();
  const lessons = [lesson("one", "What is the refund policy?", true), lesson("two", "  WHAT IS THE REFUND POLICY！ ", allowed)];
  for (const entries of [lessons, [...lessons].reverse()]) {
    expect(await preview.recall(twin, "Explain the refund policy", entries, key, new AbortController().signal)).toBeNull();
  }
  expect(generateText).not.toHaveBeenCalled();
});

it("never sends unapproved questions or any answers when a caller supplies mixed lessons", async () => {
  const { preview, prompts, key } = fixture();
  const allowed = lesson("public", "How are refunds handled?", true);
  const result = await preview.recall(twin, "What is the refund policy?", [lesson("private", "Private account recovery phrase", false), allowed], key, new AbortController().signal);
  expect(result).toEqual(allowed);
  expect(prompts).toHaveLength(2);
  expect(prompts.join("\n")).toContain(allowed.question);
  expect(prompts.join("\n")).not.toContain("Private account recovery phrase");
  expect(prompts.join("\n")).not.toContain("Answer public");
  expect(prompts.join("\n")).not.toContain("Answer private");
});

it.each([
  ["Are tripods allowed in the gallery?", "Why does the gallery prohibit tripods?"],
  ["Why does the gallery prohibit tripods?", "Are tripods allowed in the gallery?"],
  ["Bảo tàng có cho mang chân máy không?", "Tại sao bảo tàng cấm chân máy?"],
  ["Phí hủy đơn là bao nhiêu?", "Lý do thu phí hủy đơn là gì?"],
  ["Is this expense deductible?", "What is the reason this expense is deductible?"],
])("does not use a policy answer as an explanation or vice versa", async (saved, query) => {
  const { preview, generateText, key } = fixture();
  expect(await preview.recall(twin, query, [lesson("source", saved, true)], key, new AbortController().signal)).toBeNull();
  expect(generateText).not.toHaveBeenCalled();
});

it.each([
  ["Why are tripods prohibited?", "What is the reason for the tripod ban?"],
  ["Tại sao không được mang chân máy?", "Lý do không được mang chân máy là gì?"],
])("still considers matching requests for an explanation", async (saved, query) => {
  const { preview, generateText, key } = fixture();
  expect((await preview.recall(twin, query, [lesson("source", saved, true)], key, new AbortController().signal))?.id).toBe("source");
  expect(generateText).toHaveBeenCalledTimes(2);
});
