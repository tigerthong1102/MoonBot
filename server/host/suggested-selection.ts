// Modified for StartupBot.
import type { ModelSelection } from "../contracts.ts";
import { ENGINE_LIST_REUSE_MS } from "../harness/registry.ts";

/** The oldest engine status New bot's offer may rest on; past it the engine is read again before the answer. */
export const SUGGESTION_MAX_AGE_MS = 10 * 60_000;

/** An engine removed or signed out after its last status check may still be offered until the first turn. */
export async function suggestedSelection<Instance>(engines: {
  reused(age: { ms: number; maxAgeMs: number }): Promise<readonly Instance[]>;
  fresh(): Promise<readonly Instance[]>;
  select(instances: readonly Instance[]): Promise<ModelSelection>;
}): Promise<ModelSelection> {
  const quick = await engines.select(await engines.reused({ ms: ENGINE_LIST_REUSE_MS, maxAgeMs: SUGGESTION_MAX_AGE_MS }));
  if (quick.instanceId && quick.model) return quick;
  return engines.select(await engines.fresh());
}
