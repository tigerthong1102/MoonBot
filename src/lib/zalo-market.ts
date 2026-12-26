import { activeLocale } from "./i18n";

// Prefer the local connector without collecting location or changing the app language.
export function preferZalo() {
  return activeLocale() === "vi" || /-VN$/i.test(globalThis.navigator?.language ?? "") ||
    (typeof window !== "undefined" && ["Asia/Ho_Chi_Minh", "Asia/Saigon"].includes(Intl.DateTimeFormat().resolvedOptions().timeZone));
}
