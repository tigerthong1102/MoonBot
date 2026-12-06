import { randomUUID } from "node:crypto";
import { z } from "zod";

const id = z.string().regex(/^[1-9][0-9]{0,31}$/);
const revision = z.string().uuid();
const credential = z.string().min(1).max(65536);
export type ZaloPersonalCredentialRequest = { type: "openmausbot:zalo-personal-credential"; requestId: string; action: "get" | "put" | "delete" | "list";
  accountId: string; expectedRevision?: string | null; credential?: string; expiresAt?: number; newRevision?: string };
type Reply = { revision?: string; credential?: string; accounts?: string[] };
type Pending = { action: ZaloPersonalCredentialRequest["action"]; newRevision?: string; resolve: (reply: Reply) => void; reject: () => void; timer: ReturnType<typeof setTimeout> };

export class ZaloPersonalDesktopCredentials {
  private readonly pending = new Map<string, Pending>();
  private readonly send: (message: ZaloPersonalCredentialRequest) => boolean;
  constructor(send: (message: ZaloPersonalCredentialRequest) => boolean) { this.send = send; }
  async request(action: ZaloPersonalCredentialRequest["action"], accountId: string, expectedRevision?: string | null, value?: string, proposedRevision?: string): Promise<Reply> {
    if ((action === "list" ? accountId !== "0" : !id.safeParse(accountId).success) || this.pending.size >= 8 || (action === "get" || action === "list" ? expectedRevision !== undefined || value !== undefined :
      (expectedRevision !== null && !revision.safeParse(expectedRevision).success) || (action === "put" ? !credential.safeParse(value).success : value !== undefined)) ||
      (proposedRevision !== undefined && (action !== "put" || !revision.safeParse(proposedRevision).success))) throw Error("credential store unavailable");
    const requestId = randomUUID();
    const newRevision = action === "put" ? proposedRevision ?? randomUUID() : undefined;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(Error("credential store unavailable")); }, 15000);
      timer.unref(); this.pending.set(requestId, { action, newRevision, resolve, reject: () => reject(Error("credential store unavailable")), timer });
      let sent = false;
      try { sent = this.send({ type: "openmausbot:zalo-personal-credential", requestId, action, accountId,
        ...(action === "get" || action === "list" ? {} : { expectedRevision, expiresAt: Date.now() + 14000 }),
        ...(newRevision ? { newRevision } : {}), ...(value === undefined ? {} : { credential: value }) }); } catch {}
      if (!sent) { clearTimeout(timer); this.pending.delete(requestId); reject(Error("credential store unavailable")); }
    });
  }
  receive(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const message = raw as Record<string, unknown>;
    if (message.type !== "openmausbot:zalo-personal-credential-result") return false;
    const pending = typeof message.requestId === "string" ? this.pending.get(message.requestId) : undefined;
    if (!pending) return true;
    this.pending.delete(message.requestId as string); clearTimeout(pending.timer);
    const version = revision.safeParse(message.revision), saved = credential.safeParse(message.credential), accounts = z.array(id).max(32).safeParse(message.accounts);
    if (message.ok !== true || (pending.action === "get" ? (message.revision === undefined) !== (message.credential === undefined) ||
      (message.revision !== undefined && (!version.success || !saved.success)) || message.accounts !== undefined : message.credential !== undefined ||
      (pending.action === "put" ? !version.success || version.data !== pending.newRevision : message.revision !== undefined) ||
      (pending.action === "list" ? !accounts.success : message.accounts !== undefined))) { pending.reject(); return true; }
    pending.resolve({ ...(version.success ? { revision: version.data } : {}), ...(saved.success ? { credential: saved.data } : {}), ...(accounts.success ? { accounts: accounts.data } : {}) });
    return true;
  }
}
