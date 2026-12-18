import { expect, it } from "vitest";
import { boardState, councilRequest, councilSeat, runCouncil, seats } from "./room-council.ts";

it("requires an explicit chair with two CEOs and excludes the other CEO from both rounds", async () => {
  const calls: string[] = [];
  const member = (id: string, seat: "Ken" | "Claude" | "Grok") => ({
    id, seat, model: id, ceo: seat === "Ken", title: seat === "Ken" ? "CEO" : "",
    ask: async () => { calls.push(id); return "Assess"; },
  });
  const members = [member("a", "Ken"), member("b", "Ken"), member("c", "Claude"), member("d", "Grok")];
  const ask = (chairId?: string) => runCouncil({ members, board: true, critique: true, question: "Approve?",
    signal: new AbortController().signal, post: () => {}, notice: () => {}, chairId });
  expect(boardState(members, undefined, x => x)).toBe("setup");
  expect(boardState(members, "b", x => x)).toBe("ready");
  expect(boardState(members, "b", x => x.id === "b" ? undefined : x)).toBe("setup");
  await ask();
  expect(calls).toEqual([]);
  await ask("b");
  expect(calls).toEqual(["c", "d", "c", "d", "b"]);
  calls.length = 0;
  members[2]!.model = "vendor/B";
  expect(boardState(members, "b", x => x)).toBe("setup");
  await ask("b");
  expect(calls).toEqual([]);
  await ask("a");
  expect(calls).toEqual(["c", "d", "c", "d", "a"]);
});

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
