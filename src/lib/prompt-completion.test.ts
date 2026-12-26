import { expect, it } from "vitest";
import { completePrompt } from "./prompt-completion";

const prompt = { id: "saved", sendId: "mine", role: "user", kind: "text", text: "Review the open invoices" } as const;

it("finds a recent matching send and preserves the person's input", () => {
  const last = { ...prompt, text: "Review the overdue invoices" };
  expect(completePrompt([prompt, last], "review the ")).toBe("review the overdue invoices");
  expect(completePrompt([{ ...prompt, text: "Đối soát công nợ tuần này" }], "đối soát")).toBe("đối soát công nợ tuần này");
  expect(completePrompt([prompt], "Rev")).toBeNull();
  expect(completePrompt([prompt], prompt.text)).toBeNull();
  expect(completePrompt([prompt, ...Array(100).fill({ ...prompt, role: "bot" })], "Review")).toBeNull();
});

it("keeps credentials, pasted multi-line prompts, automated work and messages from elsewhere out of suggestions", () => {
  for (const text of ["Review my password is abc", "Review OTP 123456", "Review mã xác thực", "Review the API key",
    "Review mail for alex@example.test", "Review\na draft", "Review this https://example.test", "Review this\u202e end"]) {
    expect(completePrompt([{ ...prompt, text }], "Review")).toBeNull();
  }
  for (const change of [{ id: "optimistic-mine" }, { sendId: undefined }, { role: "bot" as const }, { sender: {} },
    { fromApp: true }, { automated: true }, { peerAsk: {} }, { from: {} }, { via: "api" }, { secret: {} },
    { attachments: [{}] }, { replyToId: "quoted" }, { queued: true }, { channelMode: "goal" }]) {
    expect(completePrompt([{ ...prompt, ...change }], "Review")).toBeNull();
  }
});
