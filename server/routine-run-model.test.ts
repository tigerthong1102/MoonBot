// Modified for StartupBot.
import { describe, expect, it } from "vitest";

import type { ModelSelection } from "../shared/wire.ts";
import { routineRunModel } from "./routine-input.ts";

const CLAUDE: ModelSelection = { instanceId: "claude", model: "claude-haiku-5-5" };
const CODEX: ModelSelection = { instanceId: "codex", model: "gpt-6" };

function runModel(routine: { modelSelection?: ModelSelection; sameConversation?: boolean }, options: { thread?: ModelSelection } = {}) {
  return routineRunModel({ id: "r1", botId: "b1", target: "bot", ...routine }, {
    bot: () => ({ approvalMode: "full", modelSelection: CODEX }),
    engineSwitchNeedsAsk: () => false,
    continued: () => (options.thread ? "t1" : null),
    threadModel: () => options.thread,
  });
}

describe("the model a routine's next run works on", () => {
  it("is the routine's own model when its run opens on it", () => {
    expect(runModel({ modelSelection: CLAUDE })).toEqual(CLAUDE);
  });

  it("uses the bot default only when no separate selection was supplied", () => {
    expect(runModel({})).toBeUndefined();
    expect(runModel({ modelSelection: { ...CLAUDE, model: "ollama::chosen" } })?.model).toBe("ollama::chosen");
  });

  it("is the continued conversation's model for a run that keeps one conversation", () => {
    expect(runModel({ modelSelection: CLAUDE, sameConversation: true }, { thread: CODEX })).toEqual(CODEX);
  });

  it("is the routine's own model on the first run of a routine that keeps one conversation", () => {
    expect(runModel({ modelSelection: CLAUDE, sameConversation: true })).toEqual(CLAUDE);
  });
});
