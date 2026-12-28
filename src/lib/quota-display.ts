import type { InstanceInfo } from "@/state/store";
import type { EngineLimit } from "../../shared/limit-reset";
import { parseLocalInjectId } from "../../shared/local-inject-id";
import { planCoversModel } from "../../shared/plan-model";
import { isPrivateHost } from "../../shared/private-host";

export function isLocalSelection(instance: InstanceInfo | undefined, model: string | undefined): boolean {
  if (parseLocalInjectId(model) || instance?.serverKind === "ollama" || instance?.snapshot?.ollama) return true;
  if (instance?.models?.options?.some(option => option.id === model && option.local != null)) return true;
  if (instance?.driverKind !== "openai-compat" || !instance.url) return false;
  try { return isPrivateHost(new URL(instance.url).hostname); } catch { return false; }
}

export function modelLimit(limit: EngineLimit | undefined, model?: string, hidePlan = false): EngineLimit | undefined {
  if (!limit) return;
  if (!hidePlan && planCoversModel(limit.driver, model)) return limit;
  // An account refusal still applies to other providers on that engine.
  return limit.held ? { ...limit, window: null, windows: undefined, usedPercent: null } : undefined;
}

// Allow one shared poll after the provider's five-minute cache. A reset
// invalidates the sample without implying a recharge.
export function quotaExpiry(limit: EngineLimit, checked: number, now: number): number | null {
  const { usedPercent: used, resetsAt: reset } = limit;
  const expires = Math.min(checked + 360_000, reset ?? Infinity);
  if (!Number.isFinite(checked) || checked <= 0 || now < checked - 60_000 || now >= expires ||
      limit.checkedAt !== undefined || (reset !== null && (!Number.isFinite(reset) || reset > 8.64e15))) return null;
  if (!limit.blocked && (used === null || !Number.isFinite(used) || used < 0 || used > 100)) return null;
  return expires;
}

export function quotaText(left: number) {
  if (left > 0 && left < 1) return "<1";
  if (left > 99 && left < 100) return ">99";
  return String(Math.round(left));
}

export function quotaUsedText(left: number) {
  if (left > 0 && left < 1) return ">99";
  if (left > 99 && left < 100) return "<1";
  return String(100 - Math.round(left));
}
