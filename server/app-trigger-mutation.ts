import { isDeepStrictEqual } from "node:util";
import type { AppTriggerManager, AppTriggerManagerOptions } from "./app-triggers.ts";
import { GMAIL_APP, type AppTrigger, type AppTriggerFilter } from "../shared/app-triggers.ts";
import type { AppTriggerBroker, BrokerInventory } from "./app-trigger-broker.ts";
import { active, AppTriggerError, type AppTriggerPatch, type ConnectedApps } from "./app-trigger-config.ts";
import type { StoredTrigger } from "./app-trigger-file.ts";
import { isEventHoldProblem } from "./app-trigger-held.ts";

export function stageTriggerUpdate(trigger: StoredTrigger, patch: AppTriggerPatch, name: string, config: Record<string, unknown>, filter: AppTriggerFilter | undefined, now: number): StoredTrigger {
  const staged = structuredClone(trigger);
  Object.assign(staged, { name: patch.name === undefined ? staged.name : name, prompt: patch.prompt === undefined ? staged.prompt : patch.prompt.trim(),
    runOn: patch.runOn ?? staged.runOn, enabled: patch.enabled ?? staged.enabled, config, updatedAt: now });
  if (filter) staged.filter = filter; else delete staged.filter;
  if (patch.sameConversation === true) staged.sameConversation = true;
  else if (patch.sameConversation === false) delete staged.sameConversation;
  if (patch.preferredThreadId) staged.preferredThreadId = patch.preferredThreadId;
  else if (patch.preferredThreadId === null) delete staged.preferredThreadId;
  return staged;
}

export function replaceTrigger(target: StoredTrigger, value: StoredTrigger): void {
  for (const key of Object.keys(target)) delete (target as Record<string, unknown>)[key];
  Object.assign(target, value);
}

export async function reconcileTrigger(trigger: StoredTrigger, bindings: Map<string, BrokerInventory["triggers"][number]>, accounts: ConnectedApps | null,
  deps: { botState: (id: string) => string; restoreHeld: (trigger: StoredTrigger) => void; bind: (trigger: StoredTrigger) => Promise<void>;
    accountRefusal?: string; assertCredential: () => void; broker: AppTriggerBroker; now: () => number }): Promise<void> {
  if (trigger.enabled && deps.botState(trigger.botId) === "missing") trigger.enabled = false;
  const account = accounts?.[trigger.app]?.accounts.find(candidate => candidate.id === trigger.accountId);
  if (accounts && (!account || !active(account.status))) {
    if (trigger.problem?.kind !== "reconnect") trigger.problem = { kind: "reconnect", at: deps.now() };
    return;
  }
  if (account && trigger.problem?.kind === "reconnect") deps.restoreHeld(trigger);
  if (trigger.problem?.kind === "error" && !isEventHoldProblem(trigger.problem) && trigger.problem.text !== deps.accountRefusal) deps.restoreHeld(trigger);
  if (deps.accountRefusal && !trigger.problem) trigger.problem = { kind: "error", text: deps.accountRefusal, at: deps.now() };
  const binding = trigger.remote.triggerId ? bindings.get(trigger.remote.triggerId) : undefined;
  if (!binding || binding.remote?.state === "missing") {
    trigger.remote = { state: "pending" };
    if (deps.accountRefusal) return;
    await deps.bind(trigger);
    deps.assertCredential();
    if (!trigger.enabled && trigger.remote.triggerId) await deps.broker.setEnabled(trigger.remote.triggerId, false);
    return;
  }
  trigger.remote = { triggerId: binding.triggerId, state: "active", syncedAt: deps.now() };
}

export async function syncReplacementBinding(triggerId: string | undefined, previous: StoredTrigger, next: StoredTrigger, triggers: readonly StoredTrigger[],
  outOfReach: () => boolean, broker: AppTriggerBroker, pending: () => void, mayUse: (trigger: StoredTrigger) => boolean): Promise<void> {
  if (!triggerId) return;
  const bindings = triggers.filter(trigger => trigger !== previous && trigger.remote.triggerId === triggerId);
  if (next.remote.triggerId === triggerId) bindings.push(next);
  if (!bindings.length) {
    if (outOfReach()) pending(); else await broker.remove(triggerId);
  } else if (!outOfReach()) await broker.setEnabled(triggerId, bindings.some(trigger => trigger.enabled && mayUse(trigger)));
}

export async function adoptTrigger(record: AppTrigger, manager: Pick<AppTriggerManager, "get" | "create" | "update">): Promise<AppTrigger> {
  const config = Object.fromEntries(Object.entries(record.config).filter(([key, value]) => value !== undefined && !(record.app === GMAIL_APP && key === "query")));
  if (manager.get(record.id)) {
    return (await manager.update(record.id, { name: record.name, prompt: record.prompt, runOn: record.runOn, filter: record.filter ?? null, config,
      sameConversation: record.sameConversation === true }))!;
  }
  try {
    return await manager.create({ id: record.id, botId: record.botId, name: record.name, prompt: record.prompt, app: record.app, event: record.event, account: record.accountId,
      ...(record.filter ? { filter: record.filter } : {}), config, runOn: record.runOn, enabled: false, ...(record.sourceThreadId ? { sourceThreadId: record.sourceThreadId } : {}),
      ...(record.sameConversation ? { sameConversation: true } : {}) });
  } catch (error) {
    // Another copy of the same move may have completed while this one validated its account and event.
    if (error instanceof AppTriggerError && error.status === 409 && manager.get(record.id)) {
      return (await manager.update(record.id, { name: record.name, prompt: record.prompt, runOn: record.runOn, filter: record.filter ?? null, config,
        sameConversation: record.sameConversation === true }))!;
    }
    throw error;
  }
}

export function assertNoDuplicate(triggers: readonly StoredTrigger[], linkedBots: AppTriggerManagerOptions["linkedBots"], trigger: StoredTrigger, checkSameBotWhenDisabled: boolean): void {
  const duplicate = triggers.find(existing => existing.id !== trigger.id && existing.enabled && existing.event === trigger.event &&
    existing.accountId === trigger.accountId && existing.prompt === trigger.prompt && isDeepStrictEqual(existing.config, trigger.config) &&
    (existing.botId === trigger.botId ? trigger.enabled || checkSameBotWhenDisabled : trigger.enabled && linkedBots?.(existing.botId, trigger.botId)));
  if (duplicate) throw new AppTriggerError("A matching automation may already be active. Review the existing automation before creating another.", 409);
}
