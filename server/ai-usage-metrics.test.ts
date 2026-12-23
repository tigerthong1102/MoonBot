import { expect, it } from "vitest";
import { createAiUsageReporter } from "./ai-usage-metrics.ts";
import type { ParentMessageListener } from "./parent-port.ts";
import type { UsageRow } from "./usage-ledger.ts";

const base: UsageRow = {
  botId: "private", botName: "private", instanceId: "private", threadId: "private", at: "private",
  trigger: { kind: "routine", label: "private" }, model: "gpt-5.4", driverKind: "codex",
  input: 400, cachedInput: 100, output: 20, costUsd: 0.000234, costSource: "estimated",
  billing: "subscription", outcome: { status: "error", reason: "private" }, tools: 3, toolErrors: 1,
  startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:00:01.001Z", usageStatus: "complete",
};
function setup() {
  let receive: ParentMessageListener = () => {};
  const events: object[] = [];
  const report = createAiUsageReporter({ on(_, listener) { receive = listener; }, postMessage: event => events.push(event) });
  const enable = (enabled: unknown) => receive({ data: { type: "startupbot:ai-consent", enabled } });
  return { report, enable, events };
}
it("requires explicit permission, never backfills, and excludes team activity", () => {
  const { report, enable, events } = setup();
  report(base, true);
  enable("true");
  report(base, true);
  enable(true);
  report({ ...base, trigger: { kind: "user" } }, true);
  report({ ...base, trigger: { kind: "bot", email: "private" } }, true);
  report(base, true);
  enable(false);
  report(base, true);
  expect(events).toEqual([{ type: "startupbot:ai-turn", metrics: {
    ai_model: "gpt-5.4", ai_engine: "codex", ai_trigger: "routine", ai_outcome: "error",
    ai_billing: "subscription", ai_price_source: "estimated", ai_cost_microusd: 234,
    ai_tokens: "complete", ai_input: 400, ai_cached: 100, ai_output: 20, ai_duration_ms: 1001,
    ai_tools: 3, ai_tool_errors: 1,
  } }]);
});
it("never transmits private names, fallback zeros, invalid counts or price guesses", () => {
  const { report, enable, events } = setup();
  enable(true);
  report({ ...base, model: "private", driverKind: "private", billing: undefined, costUsd: NaN,
    endedAt: "private", tools: -1, toolErrors: 0.2 }, false);
  expect(JSON.parse(JSON.stringify(events))).toEqual([{ type: "startupbot:ai-turn", metrics: {
    ai_model: "other", ai_engine: "other", ai_trigger: "routine", ai_outcome: "error",
    ai_billing: "unknown", ai_price_source: "unknown", ai_tokens: "unavailable",
  } }]);
  report({ ...base, costUsd: 0, costSource: "reported", billing: "metered" }, true);
  expect(events[1]).toMatchObject({ metrics: { ai_price_source: "reported", ai_cost_microusd: 0, ai_billing: "metered" } });
});
