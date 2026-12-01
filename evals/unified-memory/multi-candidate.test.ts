import { expect, it } from "vitest";
import { createAiTwinPreview } from "../../server/ai-twin-preview.ts";
import type { AiTwinLesson, AiTwinProfile } from "../../shared/ai-twin.ts";

const twin: AiTwinProfile = { id: "fixture", name: "Fixture", style: "", paused: false, revision: 1, createdAt: 0, updatedAt: 0 };
const lesson = (id: string, question: string, allowProvider: boolean): AiTwinLesson => ({ id, question, answer: "fixture answer", source: "owner", ...(allowProvider ? { allowProvider: true as const } : {}), updatedAt: 0 });

function fixture(replies: string[]) {
  const prompts: string[] = [];
  const instance = { driverKind: "openai-compat", instanceId: "fixture", enabled: true, models: { default: "fixture", options: [] }, adapter: { capabilities: { agentsMcp: false } } };
  const preview = createAiTwinPreview({ selection: () => ({ instanceId: "fixture", model: "fixture" }),
    jobs: { twinPreview: () => ({ name: "Fixture", instance, generateText: async prompt => { prompts.push(prompt); return replies.shift() ?? "NONE"; } }) } });
  return { preview, prompts, key: preview.provider(twin.id)!.key };
}

it("never sends an unapproved candidate and maps the selected index to the remaining lesson", async () => {
  const f = fixture(["0", "SAME"]), hidden = lesson("private", "Private unapproved lesson", false), allowed = lesson("allowed", "How do I request a refund?", true);
  const result = await f.preview.recall(twin, "How can I request a refund?", [hidden, allowed], f.key, new AbortController().signal);
  expect(result?.id).toBe("allowed");
  expect(f.prompts).toHaveLength(2);
  expect(f.prompts.every(prompt => !prompt.includes(hidden.question))).toBe(true);
});

it("does not return a candidate when the model abstains, selects an invalid index or fails verification", async () => {
  const lessons = [lesson("refund", "What is the refund policy?", true), lesson("exchange", "What is the exchange policy?", true)];
  for (const replies of [["NONE"], ["9"], ["0", "DIFFERENT"]]) {
    const f = fixture(replies);
    expect(await f.preview.recall(twin, "What is the refund policy?", lessons, f.key, new AbortController().signal)).toBeNull();
  }
});
