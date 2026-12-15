import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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
  expect(scan.uses).toEqual(name === "metrics" ? ["app:googlesheets"] : ["app:gmail", "app:googlecalendar"]);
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
    for (const request of [routine, "Ken vận hành công ty", "Ken daily operations"]) {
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
