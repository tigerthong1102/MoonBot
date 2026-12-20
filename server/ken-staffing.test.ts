import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runScript } from "./routine-script-runner.ts";
import { scanScript, type ScriptInput } from "./routine-script.ts";
import { loadStaffing, staffHandoff, staffingLimit, summarizeWork } from "./ken-staffing.ts";

const code = readFileSync("skills/ken-operations/staffing.js.txt", "utf8");
const scan = scanScript(code);
if (!scan.ok) throw Error(scan.error);
const uses = scan.uses;
const start = Date.UTC(2026, 10, 2);
const week = 7 * 86400000;
const policy = { qualityBps: 9500, onTimeBps: 9000, minChecks: 10, maxBacklog: 4, protected: false };
const team = ["ops", "sales", "lead"].map(bot => bot === "lead" ? { ...policy, bot, protected: true } : { ...policy, bot, backup: "lead" });
const args = { watch: "sales", company: "one", job: "weekly", reviewDays: 7, firstReviewAt: start, endsAt: start + 8 * week, sheet: "book",
  range: "Review!A2:R4", currency: "VND", account: "test", team, reviewer: "control", kenStaffing: "manage" };
const work = (bot: string, passed = 20, revised = 0) =>
  ["one", "weekly", bot, start, "VND", 20, 0, 20, passed, 19, 0, 0, 20, 1200, 40, revised, 1, "control"];
const idle = (bot: string) => ["one", "weekly", bot, start, "VND", 0, 0, 0, 0, 0, 0, 0, 0, 0, 40, 0, 1, "control"];
const deny = async (): Promise<never> => { throw Error("Unexpected capability"); };
const handoff = { message: "Review", rework: false, thread: "new", reply: "resume", consult: false } as const;
type State = ScriptInput["state"];
async function review(values: (string | number)[][], state: State = null, at = start, options = args, now = at) {
  const run = await runScript({ code, uses, args: options, now, state, runs: state ? 1 : 0,
    tools: { app: async input => {
      expect(input).toMatchObject({ account: "test", tool: "GOOGLESHEETS_VALUES_GET", args: { spreadsheet_id: "book", range: "Review!A2:R4" } });
      return { values: values.map(row => row.map((value, i) => i === 3 ? String(at) : String(value))) };
    }, fetch: deny, browser: deny, shell: deny } });
  if (!run.ok) throw Error(run.error);
  return { ...run, limit: staffingLimit(options, run.state, now) };
}

describe("Ken staffing", () => {
  it("requires an owner cadence, skips stale periods and never joins evidence across different windows", async () => {
    const values = [idle("ops"), work("sales"), work("lead")];
    for (const reviewDays of [0, -1, 0.5, NaN, 91]) await expect(review(values, null, start, { ...args, reviewDays })).rejects.toThrow(/owner/);
    await expect(review(values, null, start, { ...args, firstReviewAt: args.endsAt })).rejects.toThrow(/owner/);
    const first = await review(values);
    const changed = { ...args, reviewDays: 14, firstReviewAt: start + 2 * week };
    const waiting = await review(values, first.state, start + week, changed);
    expect(waiting.send).toBeUndefined();
    expect(waiting.state).toMatchObject({ nextReviewAt: start + 2 * week });
    const second = await review(values, waiting.state, start + 2 * week, changed);
    expect(second.state).toMatchObject({ benched: [], until: start + 4 * week });
    const missed = await review(values, second.state, start + 6 * week, changed, start + 7 * week);
    expect(missed.state).toMatchObject({ benched: [], until: args.endsAt });
    const third = await review(values, second.state, start + 4 * week, changed);
    expect(third.state).toMatchObject({ benched: ["ops"] });
    const shorter = { ...args, reviewDays: 3, firstReviewAt: start + 4 * week + 3 * 86400000 };
    expect((await review(values, third.state, shorter.firstReviewAt, shorter)).state).toMatchObject({ benched: ["ops"] });
    expect((await review(values, third.state, args.endsAt, shorter)).done).toBe(true);
  });

  it("redirects only this job for repair, never retires for poor quality and restores after verification", async () => {
    expect(uses).toEqual(["app:googlesheets"]);
    const values = [work("ops", 12), work("sales"), work("lead")];
    const first = await review(values);
    expect(first.send?.prompt).toContain('"action":"diagnose"');
    expect(first.limit?.eligible).not.toContain("ops");
    expect((await review([...values].reverse(), first.state)).send).toBeUndefined();
    expect((await review(values, first.state, start + week)).limit?.eligible).not.toContain("ops");
    values[0] = work("ops", 12, 1);
    const next = await review(values, first.state, start + week);
    expect(next.send?.prompt).toContain("compare_workflows");
    expect(next.state).toMatchObject({ benched: [], needsProof: ["ops"] });
    expect(next.limit?.eligible).toEqual(["sales", "lead"]);
    const send = vi.fn(async () => ({ status: 200, body: {} }));
    const dispatch = (botIds: string[], time = start + week) =>
      staffHandoff({ staffing: next.limit }, { ...handoff, botIds }, send, time);
    expect((await dispatch(["lead", "ops"])).status).toBe(409);
    expect((await dispatch(["other"])).status).toBe(409);
    expect((await dispatch(["lead"], start + 2 * week)).status).toBe(409);
    expect(send).not.toHaveBeenCalled();
    expect((await dispatch(["lead"])).status).toBe(200);
    values[0] = work("ops", 20, 1);
    const good = await review(values, next.state, start + 2 * week);
    const better = await review(values, good.state, start + 3 * week);
    expect(good.state).toMatchObject({ benched: [], needsProof: [] });
    expect(better.limit?.eligible).toContain("ops");
    expect((await staffHandoff(null, { ...handoff, botIds: ["ops"] }, send)).status).toBe(200);
  });

  it("requires independent recovery evidence even after an idle week or a better score from the unchanged workflow", async () => {
    const first = await review([work("ops", 15), work("sales"), work("lead")]);
    const inactive = [idle("ops"), work("sales"), work("lead")];
    const second = await review(inactive, first.state, start + week);
    const third = await review(inactive, second.state, start + 2 * week);
    const fourth = await review([work("ops"), work("sales"), work("lead")], third.state, start + 3 * week);
    for (const run of [second, third, fourth]) {
      expect(run.state).toMatchObject({ benched: [], needsProof: ["ops"] });
      expect(run.limit?.eligible).not.toContain("ops");
    }
  });

  it("requires measurable savings and a separate slot per transfer, even for unused bots", async () => {
    const lead = work("lead");
    lead[12] = 1;
    const values = [idle("ops"), idle("sales"), lead];
    const first = await review(values);
    const next = await review(values, first.state, start + week);
    expect(next.limit?.eligible).toEqual(["sales", "lead"]);
    expect(next.send?.prompt).toContain("handover_review");
    values[0]![14] = 0;
    values[1]![10] = 1;
    expect((await review(values, first.state, start + week)).limit?.eligible).toHaveLength(3);
  });

  it("distinguishes persistent profitable demand, spare capacity, losses and blocked sources", async () => {
    const values = [work("ops"), work("sales"), work("lead")];
    for (const r of values) r[12] = 0;
    values[0]![11] = 5;
    values[1]![13] = -1;
    values[2]![6] = 1;
    values[2]![7] = values[2]![8] = 19;
    const first = await review(values);
    const next = await review(values, first.state, start + week);
    for (const action of ["pilot_one", "cost", "source"]) expect(next.send?.prompt).toContain('"' + action + '"');
    expect(next.limit?.eligible).toEqual(["ops","sales"]);
    values[1] = work("sales");
    expect((await review(values, first.state, start + week)).send?.prompt).toContain("rebalance");
  });

  it("protects critical functions, distinguishes review from automation and requires matching closed periods", async () => {
    const values = [idle("ops"), work("sales"), work("lead")];
    const first = await review(values);
    const skipped = await review(values, first.state, start + 2 * week);
    expect(skipped.limit?.eligible).toContain("ops");
    const protect = { ...args, team: team.map(b => ({ ...b, protected: true })) };
    const prior = await review(values, null, start, protect);
    expect((await review(values, prior.state, start + week, protect)).limit?.eligible).toContain("ops");
    const advice = { ...args, kenStaffing: "review" };
    const preview = await review(values, null, start, advice);
    const proposed = await review(values, preview.state, start + week, advice);
    expect(proposed.send?.prompt).toContain("propose_pause");
    expect(proposed.limit?.eligible).toEqual([]);
    expect(proposed.state).toMatchObject({ benched: [] });
    await expect(review(values, first.state, start + week, { ...args, company: "other" })).rejects.toThrow();
    await expect(review(values, null, start, { ...args, reviewer: "ops" })).rejects.toThrow();
  });

  it("withholds assignments on mismatched, overlapping, stale, duplicated or contradictory evidence", async () => {
    const values = [work("ops"), work("sales"), work("lead")];
    const first = await review(values);
    const blocked = await Promise.all([
      review(values, first.state, start + week - 1),
      review(values, null, start, args, start + week),
      review([work("ops"), work("ops"), work("lead")]),
      review([idle("ops"), work("sales"), work("lead")], first.state),
      ...[[0, "other"], [1, "else"], [4, "USD"], [7, 0], [8, 21], [13, "NaN"], [17, "ops"]].map(([index, bad]) =>
        review(values.map(row => row.map((x, i) => i === index ? bad! : x)))),
    ]);
    for (const result of blocked) expect(result.limit?.eligible).toEqual([]);
    expect(loadStaffing({ until: Infinity, eligible: ["ops"] })).toEqual({ until: 0, eligible: [] });
    expect(staffingLimit(undefined, first.state, start)).toBeUndefined();
  });

  it("does not score access, billing, advisory replies or stale activity as poor work", () => {
    const r = { botId: "ops", mode: "work", status: "completed", outcome: "done", createdAt: start } as const;
    expect(summarizeWork([r, { ...r, outcome: "duplicate" }, { ...r, statusOnly: true }, { ...r, botId: "sales" },
      { ...r, groupId: "private" }, { ...r, mode: "consult" }, { ...r, createdAt: start - 1 },
      { ...r, status: "failed", outcome: "budget" }, { ...r, status: "failed", outcome: "denied" },
      { ...r, status: "failed", outcome: "stalled" }], "ops", start, start + 1))
      .toMatchObject({ completed: 1, blocked: 2, stalled: 1, pending: 0, unconfirmed: 1 });
  });
});
