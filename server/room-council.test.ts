import { expect, it } from "vitest";
import { councilRequest, councilSeat, runCouncil, seats } from "./room-council.ts";

it("requires all three distinct seats before spending anything and rejects unsupported agent drivers", async () => {
  expect(councilSeat("grok-acp", "grok-agent")).toBeUndefined();
  expect(councilRequest("/councillor heckles")).toBeNull();
  const notices: string[] = [];
  await runCouncil({ question: "Why?", critique: false, members: [], signal: new AbortController().signal, post: () => { throw Error(); }, notice: x => notices.push(x) });
  expect(notices[0]).toContain("Claude, GPT, Grok");
});

it("keeps a missing ballot out of the chair’s evidence and preserves minority opinions", async () => {
  let summary = "";
  const members = seats.map(seat => ({ seat, model: seat, id: seat, ask: async (prompt: string) => {
    if (seat === "Grok") throw Error("disconnected");
    if (prompt.includes("Chair this council")) summary = prompt;
    return seat === "GPT" ? "hold" : "launch";
  } }));
  const errors: string[] = [];
  await runCouncil({ question: "Launch?", critique: false, members, signal: new AbortController().signal, post: () => {}, notice: x => errors.push(x) });
  expect(errors).toHaveLength(1);
  expect(summary).toContain("disagreement");
  expect(summary).toContain('"text":"hold"');
  expect(summary).toContain('"text":"launch"');
  expect(summary).not.toContain('"seat":"Grok"');
});

it("requires an explicit board and an independent quorum before Ken can decide", async () => {
  expect(councilRequest("Board advice")).toBeNull();
  expect(councilRequest("/council Budget")).toEqual({ question: "Budget", critique: false });
  expect(councilRequest("/council --critique Budget")).toEqual({ question: "Budget", critique: true });
  expect(councilRequest("/council --board Budget")).toEqual({ question: "Budget", critique: true, board: true });
  const pitches: string[] = [], votes: string[] = [], notices: string[] = [];
  const peer = (seat: typeof seats[number], id: string) => ({ seat, id, model: id, ask: async (prompt: string) => {
    pitches.push(prompt);
    if (prompt.includes("Critique the arguments") && seat === "Claude") throw Error("Offline");
    return "Hold";
  } });
  const head = { ...peer("GPT", "ken"), ceo: true, ask: async () => { votes.push("CEO"); return "Decision"; } };
  const input = { question: "Change process?", board: true, critique: true, signal: new AbortController().signal,
    post: () => {}, notice: (message: string) => notices.push(message) };
  await runCouncil({ ...input, members: [head, peer("Claude","a"), peer("Claude","b")] });
  expect(pitches).toEqual([]);
  await runCouncil({ ...input, members: [head, peer("Claude","a"), peer("Grok","b")] });
  expect(pitches).toHaveLength(4);
  expect(votes).toEqual([]);
  expect(notices.at(-1)).toContain("At least two");
});
