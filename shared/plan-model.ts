import { OPENCODE_GO_MODEL_PREFIX, typedOpenCodeModel } from "./opencode-model-id.ts";

// An account refusal is separate from its subscription. A different provider on
// the same engine cannot use that subscription or consume its remaining window.
export function planCoversModel(driver: string, model?: string): boolean {
  if (driver === "codex") return !model?.includes("::") || model.startsWith("openai::");
  if (driver === "opencode") return !!(typedOpenCodeModel(model) ?? model)?.startsWith(OPENCODE_GO_MODEL_PREFIX);
  return true;
}
