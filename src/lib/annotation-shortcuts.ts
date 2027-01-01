import { useSyncExternalStore, type KeyboardEvent } from "react";
import { imeComposing } from "./send-key";

export const annotationActions = ["pick", "element", "pen"] as const;
type Action = typeof annotationActions[number];
export const defaultAnnotationKeys = "AGD";
const storageKey = "startupbot.annotation-keys.v1";
const changed = "startupbot-annotation-keys";
let temporary: string | undefined;

function valid(value: string | null): value is string {
  if (!value || !/^[A-Z-]{3}$/.test(value)) return false;
  const active = value.replaceAll("-", "");
  return active.length === new Set(active).size;
}

export function annotationKeys() {
  if (temporary !== undefined) return temporary;
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (valid(stored)) return stored;
  } catch { /* Storage may be disabled. */ }
  return defaultAnnotationKeys;
}

export function setAnnotationKey(action?: Action, key = "-") {
  let next = defaultAnnotationKeys;
  if (action) {
    const keys = [...annotationKeys()];
    const index = annotationActions.indexOf(action);
    if (!/^[A-Z-]$/.test(key) || (key !== "-" && keys.includes(key) && keys[index] !== key)) return;
    keys[index] = key;
    next = keys.join("");
  }
  try {
    if (next === defaultAnnotationKeys) window.localStorage.removeItem(storageKey);
    else window.localStorage.setItem(storageKey, next);
    temporary = undefined;
  } catch { temporary = next; }
  window.dispatchEvent(new Event(changed));
}

function subscribe(refresh: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) {
      temporary = undefined;
      refresh();
    }
  };
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", storage);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", storage);
  };
}

export function useAnnotationKeys() {
  const keys = useSyncExternalStore(subscribe, annotationKeys, () => defaultAnnotationKeys);
  const key = (index: number) => keys[index] === "-" ? undefined : keys[index];
  return { pick: key(0), element: key(1), pen: key(2) };
}

export function annotationKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      imeComposing(event.nativeEvent) || !/^[a-zA-Z]$/.test(event.key)) return "";
  return event.key.toUpperCase();
}

export function keyHint(label: string, key?: string) {
  return key ? label + " · " + key : label;
}
