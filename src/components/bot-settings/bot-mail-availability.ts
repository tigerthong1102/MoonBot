import { pageIsThisComputer } from "@/lib/companion-bridge";
import { ApiError } from "@/state/api";
import { api } from "@/state/store";
import type { EmailStatus } from "../../../shared/email";

type MailState = Pick<EmailStatus, "state">;

/** Only the owner desktop can have a dedicated mailbox. Never use its address for app discovery. */
export function botMailPath(id?: string) {
  return id && pageIsThisComputer() ? "/api/email/bot-availability/" + encodeURIComponent(id) : "/api/email";
}

export async function readMailState(path: string, signal: AbortSignal): Promise<MailState> {
  const { state } = await api<MailState>(path, { signal, timeoutMs: 10_000 }).catch(error => {
    // Drafts and shared desktops lack the owner-only inventory. The shared list checks admin access independently.
    if (path !== "/api/email" && error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      return api<MailState>("/api/email", { signal, timeoutMs: 10_000 });
    }
    throw error;
  });
  if (state !== "connected" && state !== "signed-out" && state !== "unavailable") throw new Error("Unknown email availability");
  return { state };
}

const listeners = new Set<(id: string) => void>();
export function onBotMailChange(listener: (id: string) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function botMailChanged(id: string) {
  for (const listener of listeners) listener(id);
}
