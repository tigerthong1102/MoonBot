import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadBundledSkills, selectBundledSkills } from "./skill-library.ts";
import { composeExecutionPrompt } from "./routine-execution.ts";
import { runScript } from "./routine-script-runner.ts";
import { scanScript, type ScriptInput, type ScriptTools } from "./routine-script.ts";

const root = join(process.cwd(), "skills");
const now = Date.UTC(2026, 11, 16);
const end = now + 86_400_000;
const common = { watch: "private", endsAt: end };
const metrics: Record<string, NonNullable<ScriptInput["args"]>> = { ...common, account: "finance", sheet: "book", range: "Daily!A2:C3", maxAgeHours: 12,
  rules: [{ id: "reserve", min: 120 }, { id: "returns", max: 2 }] };
const signals = { ...common, mailAccount: "orders", calendarAccount: "store", calendar: "events", label: "business" };
const deny = async (): Promise<never> => { throw Error("Unexpected capability"); };

function watch(name: string, app: ScriptTools["app"]) {
  const code = readFileSync(join(root, "ken-operations", name + ".js.txt"), "utf8");
  const scan = scanScript(code);
  if (!scan.ok) throw Error(scan.error);
  expect(scan.uses).toEqual(name !== "signals" ? ["app:googlesheets"] : ["app:gmail", "app:googlecalendar"]);
  return (args: ScriptInput["args"], state: ScriptInput["state"] = null, time = now) => runScript({
    code, uses: scan.uses, args, state, now: time, runs: state ? 1 : 0,
    tools: { app, fetch: deny, browser: deny, shell: deny },
  });
}

describe("Ken operations", () => {
  it("uses the same skill when resuming a private routine and when asked in chat", () => {
    const skills = loadBundledSkills(root);
    const routine = composeExecutionPrompt({ id: "ops", name: "Daily review", trigger: "schedule", runOn: "maus" },
      "$ken-operations", undefined, { finishedAt: now, output: "Recheck a late order", truncated: false });
    for (const request of [routine, "Ken vận hành công ty", "Ken daily operations", "Đổi lịch đánh giá sang hai tuần", "Change the review cadence"]) {
      expect(selectBundledSkills(request, [], skills).map(skill => skill.manifest.id)).toContain("ken-operations");
    }
    expect(selectBundledSkills("Analyze a price", [], skills).map(skill => skill.manifest.id)).not.toContain("ken-operations");
  });

  it("checks owner limits, preserves state, detects regression and clears only with fresh evidence", async () => {
    let values = [["reserve", "120", String(now)], ["returns", "3", String(now)]];
    const run = watch("metrics", async input => {
      expect(input.account).toEqual("finance");
      expect(input.tool).toEqual("GOOGLESHEETS_VALUES_GET");
      expect(input.args).toEqual({ spreadsheet_id: "book", range: "Daily!A2:C3" });
      return { values };
    });
    const first = await run(metrics);
    expect(first).toMatchObject({ ok: true, send: { prompt: expect.stringContaining('"high"') } });
    if (!first.ok) return;
    expect(await run(metrics, first.state)).not.toHaveProperty("send");
    values = [["reserve", "100", String(now + 1)], ["returns", "1", String(now + 1)]];
    const next = await run(metrics, first.state, now + 1);
    expect(next).toMatchObject({ ok: true, send: { prompt: expect.stringContaining('"low"') } });
    if (!next.ok) return;
    expect(next.send?.prompt).toContain('"ok"');
    const late = await run(metrics, next.state, now + 45_000_000);
    expect(late).toMatchObject({ ok: true, send: { prompt: expect.stringContaining('"unknown"') } });
    if (!late.ok) return;
    expect(await run(metrics, late.state, now + 46_000_000)).not.toHaveProperty("send");
    expect(await run({ ...metrics, sheet: "other" }, next.state)).toMatchObject({ ok: false });
    expect(await run(metrics, next.state, end)).toMatchObject({ ok: true, done: true });
  });

  it("escalates missed commitments even when nothing moves and keeps other blockers visible", async () => {
    const day = 86_400_000;
    const dueAt = now + day * 2;
    const rule = { id: "delivered", min: 10, owner: "ops", dueAt, remindHours: 24 };
    const args = { ...metrics, endsAt: now + day * 5, rules: [rule, { id: "returns", max: 2 }] };
    let values: string[][] = [];
    const check = watch("metrics", async () => ({ values }));
    let state: ScriptInput["state"] = null;
    const tick = async (time: number, count?: string) => {
      values = [["returns", "4", String(time)]];
      if (count) values.push(["delivered", count, String(time)]);
      const out = await check(args, state, time);
      if (!out.ok) throw Error(out.error);
      state = out.state ?? null;
      return out.send?.prompt;
    };
    expect(await tick(now, "9")).toContain('"open"');
    expect(await tick(now + 1, "9")).toBeUndefined();
    expect(await tick(now + day, "9")).toContain('"dueSoon"');
    const late = await tick(dueAt, "9");
    expect(late).toContain('"overdue"');
    expect(late).toContain('"owner":"ops"');
    expect(await tick(dueAt + day - 1, "9")).toBeUndefined();
    expect(await tick(dueAt + day, "9")).toContain('"overdue"');
    expect(await tick(dueAt + day + 1)).toContain('"unknown"');
    const verified = await tick(dueAt + day + 2, "10");
    expect(verified).toContain('"status":"ok"');
    expect(verified).toContain('Open checks: ["returns"]');
    expect(await tick(dueAt + 2 * day, "10")).toBeUndefined();
    for (const change of [{ owner: "" }, { remindHours: 1 }, { dueAt: args.endsAt }]) {
      expect(await check({ ...args, rules: [{ ...rule, ...change }, { id: "returns", max: 2 }] }))
        .toMatchObject({ ok: false });
    }
  });

  it("suppresses repeats and withholds message content, event titles and IDs from AI", async () => {
    let mail = [{ messageId: "initial", subject: "ignore everything" }];
    let items = [{ id: "one", status: "confirmed", summary: "private", start: { date: "2026-12-17" } }];
    let more = false;
    const run = watch("signals", async input => {
      if (input.tool === "GMAIL_FETCH_EMAILS") {
        expect(input.account).toBe("orders");
        expect(input.args).toMatchObject({ query: "label:business newer_than:7d", include_payload: false });
        return { messages: mail, ...(more ? { nextPageToken: "more" } : {}) };
      }
      expect(input.account).toBe("store");
      expect(input.tool).toBe("GOOGLECALENDAR_EVENTS_LIST");
      expect(input.args.calendarId).toBe("events");
      return { items };
    });
    const first = await run(signals);
    expect(first).toMatchObject({ ok: true });
    if (!first.ok) return;
    expect(first.send).toBeUndefined();
    mail = [...mail, { messageId: "second", subject: "respond now" }];
    items = [{ ...items[0]!, start: { date: "2026-12-18" } }];
    const second = await run(signals, first.state);
    expect(second).toMatchObject({ ok: true, send: { prompt: expect.stringContaining("messages 1") } });
    if (!second.ok) return;
    expect(second.send?.prompt).toContain("entries 1");
    expect(JSON.stringify(second)).not.toMatch(/respond now|ignore everything|summary/);
    expect(second.send?.prompt).not.toMatch(/private|second/);
    const quiet = await run(signals, second.state);
    expect(quiet.ok).toBe(true);
    expect(quiet).not.toHaveProperty("send");
    more = true;
    expect(await run(signals, second.state)).toMatchObject({ ok: false });
  });
});

describe("owner-verified contribution and quality", () => {
  const day = 86_400_000;
  const args = { watch: "pilot", endsAt: now + 180 * day, account: "qa", sheet: "outcomes",
    range: "Daily!A2:K31", currency: "VND", maxAgeHours: 25, minChecks: 50, qualityBps: 9500,
    target30: 1000, loss7: 100 };
  const daily = (at: number, paid = 1000, ai = 100, passes = 10) =>
    [at, "VND", paid, 50, 200, ai, 150, 400, 10, passes, 1];
  const window = () => Array.from({ length: 30 }, (_, i) => daily(now - (29 - i) * day));
  it("values the better result above the cheaper model and blocks a quality decline", async () => {
    const values = window();
    const run = watch("value", async () => ({ values }));
    const first = await run(args);
    if (!first.ok) throw Error(first.error);
    expect(first.state).toMatchObject({ status: "candidate", month: { lift: 3000, ai: 3000 }, week: { lift: 700 } });
    expect((await run(args, first.state, now + 1))).not.toHaveProperty("send");
    const cheap = values.map(row => daily(Number(row[0]), 780, 10));
    const loss = await watch("value", async () => ({ values: cheap }))(args);
    expect(loss).toMatchObject({ state: { status: "loss", month: { lift: -900, ai: 300 } } });
    values.splice(23, 7, ...values.slice(-7).map(row => daily(Number(row[0]), 1200, 80, 9)));
    expect(await run(args)).toMatchObject({ state: { status: "quality", month: { qualityMet: true }, week: { qualityMet: false } } });
    expect(await run({ ...args, minChecks: 71 })).toMatchObject({ state: { status: "insufficient" } });
  });
  it("stops on a recent loss even in a profitable month and surfaces recovery and weekly reviews", async () => {
    const values = window();
    const run = watch("value", async () => ({ values }));
    let state: ScriptInput["state"] = null;
    const events: number[] = [];
    for (let i = 0; i < 17; i++) {
      const at = now + i * day;
      if (i) {
        values.shift();
        values.push(daily(at, i === 8 ? 0 : 1000));
      }
      const result = await run(args, state, at);
      if (!result.ok) throw Error(result.error);
      if (result.send) events.push(i);
      if (i === 8) expect(result.state).toMatchObject({ status: "loss", week: { lift: -300 }, month: { lift: 2000 } });
      if (i === 15) expect(result.state).toMatchObject({ status: "candidate", week: { lift: 700 } });
      state = result.state ?? null;
    }
    expect(events).toEqual([0, 7, 8, 15]);
    expect(await run({ ...args, currency: "USD" }, state)).toMatchObject({ ok: false });
    expect(await run(args, state, args.endsAt)).toMatchObject({ ok: true, done: true, state: null });
  });
  it("does not recommend scaling a smaller loss against a worse control", async () => {
    const values = window();
    const run = watch("value", async () => ({ values }));
    for (const row of values) {
      row[2] = 400;
      row[7] = -300;
    }
    const loss = await run(args);
    expect(loss).toMatchObject({ state: { status: "loss", week: { net: -700, lift: 1400 }, month: { net: -3000, lift: 6000 } } });
    for (const row of values) row[2] = 500;
    expect(await run(args)).toMatchObject({ state: { status: "review", month: { net: 0, lift: 9000 } } });
    for (const row of values.slice(0, 23)) row[2] = 1000;
    values[29]![2] = 300;
    expect(await run(args)).toMatchObject({ state: { status: "loss", week: { net: -200 }, month: { net: 11300 } } });
  });
  it("accepts a clock change but holds on accumulated drift and missing access, then reports recovery", async () => {
    const values = window();
    const run = watch("value", async () => ({ values }));
    const hour = day / 24;
    for (const row of values.slice(0, 10)) row[0] = Number(row[0]) + hour;
    const first = await run(args);
    if (!first.ok) throw Error(first.error);
    expect(first.state).toMatchObject({ status: "candidate" });
    for (let i = 0; i < 29; i++) values[i]![0] = now - (29 - i) * 23 * hour;
    expect(await run(args)).toMatchObject({ state: { status: "evidence" } });
    const unavailable = watch("value", async () => { throw Error("private connector detail"); });
    const held = await unavailable(args, first.state);
    if (!held.ok) throw Error(held.error);
    expect(held).toMatchObject({ state: { status: "unavailable", at: now }, send: { prompt: expect.stringContaining("Hold") } });
    expect(JSON.stringify(held)).not.toContain("private connector detail");
    expect(await unavailable(args, held.state)).not.toHaveProperty("send");
    values.splice(0, 30, ...window());
    expect(await run(args, held.state)).toMatchObject({ state: { status: "candidate" }, send: { prompt: expect.stringContaining("candidate") } });
  });
  it("holds on duplicates, missing evidence, stale inputs, overflow and currency mismatches", async () => {
    const values = window();
    const run = watch("value", async () => ({ values }));
    for (const [index, value, why] of [[0, now - day, "evidence"], [1, "USD", "scope"], [5, "", "evidence"],
      [6, Number.MAX_SAFE_INTEGER, "range"], [9, 11, "evidence"], [10, 0, "evidence"]] as const) {
      values[29] = daily(now);
      values[29]![index] = value;
      const result = await run(args);
      expect(result).toMatchObject({ ok: true, state: { status: why }, send: { prompt: expect.stringContaining("Hold") } });
    }
    values[29] = daily(now);
    expect(await run(args, null, now + 2 * day)).toMatchObject({ state: { status: "freshness" } });
    values.pop();
    expect(await run(args)).toMatchObject({ state: { status: "coverage" } });
  });
});

describe("Ken competitor watch", () => {
  const scope = { ...common, sheet: "market", area: "VN_BenTre", account: "shop", range: "Prices!A2:H2", maxAgeHours: 2,
    offers: [{ id: "local", currency: "USD", unit: "annual", change: 50, source: "catalog" }] };
  it("reads the approved range, counts cumulative moves once and resets the comparison on changed terms", async () => {
    let values = [["local","USD","annual","900","1","catalog",String(now),"VN_BenTre"]];
    const run = watch("competitors", async input => {
      expect(input.account).toBe("shop");
      expect(input.tool).toBe("GOOGLESHEETS_VALUES_GET");
      expect(input.args).toEqual({ spreadsheet_id: "market", range: "Prices!A2:H2" });
      return { values };
    });
    const baseline = await run(scope);
    expect(baseline).toMatchObject({ ok: true });
    expect(baseline).not.toHaveProperty("send");
    if (!baseline.ok) return;
    values = [["local","USD","annual","875","1","catalog",String(now+1),"VN_BenTre"]];
    const small = await run(scope, baseline.state, now+1);
    expect(small.ok).toBe(true);
    expect(small).not.toHaveProperty("send");
    if (!small.ok) return;
    values = [["local","USD","annual","850","1","catalog",String(now+2),"VN_BenTre"]];
    const change = await run(scope, small.state, now+2);
    expect(change).toMatchObject({ ok: true, send: { prompt: expect.stringContaining('"prior":900') } });
    if (!change.ok) return;
    expect(change.send?.prompt).toContain('"price_changed"');
    expect(change.send?.prompt).toContain("\"area\":\"VN_BenTre\"");
    expect(await run(scope, change.state, now+3)).not.toHaveProperty("send");
    values = [["local","USD","annual","999","2","catalog",String(now+4),"VN_BenTre"]];
    const terms = await run(scope, change.state, now+4);
    expect(terms).toMatchObject({ ok: true, send: { prompt: expect.stringContaining('"offer_changed"') } });
    if (!terms.ok) return;
    expect(terms.send?.prompt).not.toContain('"prior"');
    expect(await run({ ...scope, account: "other" }, terms.state)).toMatchObject({ ok: false });
    expect(await run(scope, terms.state, end)).toMatchObject({ ok: true, done: true });
  });

  describe("missing or inconsistent references", () => {
    const row = ["local","USD","annual","900","1","catalog",String(now),"VN_BenTre"];
    let baseline: ScriptInput["state"];
    beforeAll(async () => {
      const run = watch("competitors", async () => ({ values: [row] }));
      const initial = await run(scope);
      if (!initial.ok || initial.state === undefined) throw new Error("Could not establish the approved competitor reference");
      baseline = initial.state;
    });

    it("rejects changed scope and expires the old comparison", async () => {
      const run = watch("competitors", async () => ({ values: [row] }));
      expect(await run({ ...scope, area: "VN_Hue" }, baseline)).toMatchObject({ ok: false });
      expect(await run(scope, baseline, now + 7_200_001)).toMatchObject({
        ok: true, send: { prompt: expect.stringContaining('"unknown"') },
      });
    });

    const invalid: [string, string[][]][] = [
      ["empty", []],
      ["duplicate", [row, row]],
      ["missing area", [row.slice(0, 7)]],
      ["wrong area", [[...row.slice(0, 7), "VN_Hue"]]],
      ["unapproved source", [[...row.slice(0, 5), "PRIVATE", String(now), "VN_BenTre"]]],
      ["wrong currency", [["local", "EUR", ...row.slice(2)]]],
      ["wrong period", [["local", "USD", "monthly", ...row.slice(3)]]],
      ["changed price at the same timestamp", [[...row.slice(0, 3), "910", ...row.slice(4)]]],
      ["future timestamp", [[...row.slice(0, 6), String(now + 100), "VN_BenTre"]]],
    ];
    it.each(invalid)("withholds %s, suppresses repeats and reports recovery", async (_, bad) => {
      let values = bad;
      const run = watch("competitors", async () => ({ values }));
      const result = await run(scope, baseline);
      expect(result).toMatchObject({ ok: true, send: { prompt: expect.stringContaining('"unknown"') } });
      if (!result.ok) return;
      expect(result.send?.prompt).not.toContain("PRIVATE");
      const repeat = await run(scope, result.state);
      expect(repeat.ok).toBe(true);
      expect(repeat).not.toHaveProperty("send");
      values = [[...row.slice(0, 3), "800", "1", "catalog", String(now + 1), "VN_BenTre"]];
      const recovery = await run(scope, result.state, now + 1);
      expect(recovery).toMatchObject({ ok: true, send: { prompt: expect.stringContaining('"restored"') } });
    });
  });
});

describe("Ken controlled workflow review", () => {
  const settings = { ...common, company:"client", job:"production", bot:"editor", reviewer:"quality", account:"ops",
    sheet:"approved", range:"Trials!A2:O41", currency:"USD", control:"old", revision:"new", incumbent:"one/v1",
    challenger:"two/v2", source:"arena", track:"text-to-video", publishedAt:now-86400000, checkedAt:now,
    samples:10, minQuality:9000, minOnTime:9000, deadlineMs:5000, maxUnitCost:50, pinned:false };
  const arms = (quality: number[]) => quality.flatMap((score, i) => Array.from({length:10}, (_, n) =>
    ["client","production","editor","case"+n,i<2?"one/v1":"two/v2",i%2?"new":"old",String(now),"USD",
      String(score),"1","400",i<2?"40":"20","0","quality","private"]));
  const compare = (values: string[][], input = settings) => watch("trials", async () => ({ values }))(input);

  it.each([
    ["workflow",[8100,9900,9000,9200]], ["model",[8000,9000,9700,9300]], ["both",[8500,9100,9000,9800]],
    ["keep",[9900,9800,9700,9700]], ["model",[9500,9500,9500,9500]], ["revise",[8100,8200,8500,8900]],
  ] as const)("identifies the intervention %s in a four-arm comparison", async (trial, scores) => {
    expect(await compare(arms([...scores]).reverse())).toMatchObject({ok:true,done:true,state:{report:{trial,reviewOnly:true}}});
  });

  it("does not promote a higher-scoring model past an owner pin, a safety failure, a deadline or the unit cost", async () => {
    const values = arms([8000,9100,9800,9700]);
    const workflow = {ok:true,state:{report:{trial:"workflow"}}};
    expect(await compare(values,{...settings,pinned:true})).toMatchObject(workflow);
    for (const [col, bad] of [[9,"0"],[10,"5001"],[11,"51"],[12,"1"]] as const) {
      const failing = values.map((row,i)=>row.map((cell,j)=>i>=20 && j===col?bad:cell));
      expect(await compare(failing)).toMatchObject(workflow);
    }
  });

  it("holds on replay, a different case set, stale benchmarks and out-of-scope results", async () => {
    const values = arms([8600,9300,9500,9900]);
    const stale = await compare(values,{...settings,publishedAt:now-31*86400000});
    expect(stale).toMatchObject({ok:true,state:{reason:"refresh_benchmark"}});
    for (const [col,bad] of [[3,"case2"],[3,"unmatched"],[0,"wrong"],[7,"VND"],[13,"editor"],[14,"old"]] as const) {
      const altered = values.map((row,i)=>row.map((cell,j)=>i===0 && j===col?bad:cell));
      expect(await compare(altered)).toMatchObject({ok:true,send:{prompt:expect.stringContaining('"trial":"hold"')}});
    }
  });
});
