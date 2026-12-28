import { useLayoutEffect, useSyncExternalStore } from "react";

// Only mounted composers can select the StartupBot plan. A fork, another thread,
// or a new blank conversation must never suppress the current provider's meter.
const active = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function usageScope(botId: string, threadId: string, session?: number) {
  return JSON.stringify([botId, threadId, session]);
}

export function useMarkPaidScope(scope: string, paid: boolean) {
  useLayoutEffect(() => {
    if (!paid) return;
    active.set(scope, (active.get(scope) ?? 0) + 1);
    listeners.forEach(notify => notify());
    return () => {
      const remaining = (active.get(scope) ?? 1) - 1;
      if (remaining) active.set(scope, remaining);
      else active.delete(scope);
      listeners.forEach(notify => notify());
    };
  }, [scope, paid]);
}

export function usePaidScope(scope?: string) {
  return useSyncExternalStore(subscribe, () => !!scope && active.has(scope), () => false);
}
