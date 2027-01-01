import { OPENCODE_GO_MODEL_PREFIX, typedOpenCodeModel } from "./opencode-model-id.ts";

export function planCoversModel(driver: string, model?: string): boolean {
  if (driver === "codex") return !model?.includes("::") || model.startsWith("openai::");
  if (driver === "opencode") return !!(typedOpenCodeModel(model) ?? model)?.startsWith(OPENCODE_GO_MODEL_PREFIX);
  return true;
}
