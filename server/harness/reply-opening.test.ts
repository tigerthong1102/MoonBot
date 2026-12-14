import { describe, expect, it } from "vitest";
import type { RuntimeEvent } from "../contracts.ts";
import { AUTHORITY, PROVENANCE_PROMPT, fromNote } from "../provenance-label.ts";
import { decodeChatMessage, ReplyOpening, replyText } from "./reply-opening.ts";
import { TextItems } from "./text-items.ts";

const header = "[From user · geography question · their own request]";
const answer = "Thủ đô của Pháp là Paris.";
const raw = header + "\n\n" + answer;
const delta = (text: string, threadId = "t", itemId = "m") =>
  ({ type: "content.delta", streamKind: "assistant_text", delta: text, threadId, turnId: "a", itemId }) as RuntimeEvent;
const complete = (text: string) =>
  ({ type: "item.completed", itemType: "assistant_text", text, threadId: "t", turnId: "a", itemId: "m" }) as RuntimeEvent;

describe("assistant reply attribution", () => {
  it("instructs the model to read attribution on input only", () => {
    expect(PROVENANCE_PROMPT).toContain("Who is speaking");
    expect(PROVENANCE_PROMPT).toContain("Never invent or repeat a sender or authority header");
  });

  it.each([
    [raw, answer],
    ["[From user · math question · their own request]\n \nThe result is 383.", "The result is 383."],
    ["[From user · word request · their own request]\n\nMARIGOLD", "MARIGOLD"],
    ["[From user · arithmetic question · their own request]\r\n\r\n8066", "8066"],
    ["[From the user · câu hỏi · their own request]\n    indented", "    indented"],
  ])("removes only the opening through every split of %s", (input, expected) => {
    expect(replyText(input)).toBe(expected);
    for (let i = 0; i <= input.length; i++) {
      const filter = new ReplyOpening();
      expect(filter.feed(input.slice(0, i)) + filter.feed(input.slice(i))).toBe(expected);
    }
    const filter = new ReplyOpening();
    expect(Array.from(input, c => filter.feed(c)).join("")).toBe(expected);
  });

  it("preserves examples, Markdown, ordinary prose, real identities and non-user authority", () => {
    for (const text of [
      "    " + header + "\n    Paris", "\t" + header + "\n\tParis", "\n    " + raw,
      "Hello", "[From user](https://example.org)", header + "(url)", "Example:\n" + raw, "> " + raw,
      "~~~\n" + raw + "\n~~~", "From user feedback", header + " in prose", "[From user · book]\nbody",
      fromNote("user", "message", AUTHORITY.info) + "\nbody", fromNote("Ada (person)", "message", AUTHORITY.own) + "\nbody",
      fromNote("@Scout (bot)", "answer", AUTHORITY.behalf) + "\nbody",
    ]) {
      expect(replyText(text)).toBe(text);
      const filter = new ReplyOpening();
      expect(Array.from(text, c => filter.feed(c)).join("")).toBe(text);
    }
    expect(replyText(header)).toBe(header);
    expect(new ReplyOpening().feed("Direct")).toBe("Direct");
    const long = "[From user · " + "x".repeat(600);
    expect(new ReplyOpening().feed(long)).toBe(long);
  });

  it("keeps Markdown indentation sent on its own before anonymous text", () => {
    const items = new TextItems();
    expect(items.stamp(delta("    ", "t", ""))).toBeNull();
    expect(items.stamp(delta(raw, "t", ""))).toMatchObject({ delta: "    " + raw });
  });

  it("never publishes partial metadata across tokens, preserves item identity and isolates other threads", () => {
    const items = new TextItems();
    for (const c of header + "\n\n") expect(items.stamp(delta(c))).toBeNull();
    expect(items.stamp(delta("Other", "other"))).toMatchObject({ delta: "Other" });
    expect(items.stamp(delta("Thủ "))).toMatchObject({ itemId: "a:m", delta: "Thủ " });
    expect(items.stamp(delta("đô"))).toMatchObject({ itemId: "a:m", delta: "đô" });
    expect(items.stamp(complete(raw))).toMatchObject({ itemId: "a:m", text: answer });
    expect(items.stamp(delta("Next"))).toMatchObject({ delta: "Next" });
    expect(items.stamp({ ...delta(raw), streamKind: "reasoning_text" } as RuntimeEvent)).toMatchObject({ delta: raw });
    expect(items.stamp(delta("[From", "t", "x"))).toBeNull();
    expect(items.stamp(delta("Fresh", "t", "y"))).toMatchObject({ delta: "Fresh" });
  });

  it("projects old assistant text without changing user input or other rows", () => {
    for (const [role, kind] of [["user", "text"], ["bot", "activity"], ["bot", "text"]]) {
      const row = { role, kind, text: raw, id: "same", turnId: "a" };
      expect(decodeChatMessage(JSON.stringify(row))).toEqual({ ...row, text: role === "bot" && kind === "text" ? answer : raw });
    }
  });
});
