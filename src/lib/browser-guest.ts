import { createContext } from "react";

export type GuestDraft = {
  text: string;
  edit(text: string, composing: boolean): void;
  requireAccount(): void;
};
export const GuestComposer = createContext<GuestDraft | null>(null);
const key = "startupbot.web.pending-message";
export function keepGuestDraft(sessionId: string, text: string) {
  try {
    if (text) sessionStorage.setItem(key, JSON.stringify({ sessionId, text, expires: Date.now() + 300000 }));
    else sessionStorage.removeItem(key);
  } catch {}
}
export function takeGuestDraft(sessionId?: string) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return;
    sessionStorage.removeItem(key);
    const pending = JSON.parse(raw);
    if (sessionId !== undefined && pending.sessionId !== sessionId) return;
    if (pending.expires > Date.now() && pending.sessionId === localStorage.getItem("startupbot.web.session")
      && typeof pending.text === "string") return pending.text as string;
  } catch {}
}
