import { randomUUID } from "node:crypto";

export type ZaloCredentialRequest = { type: "openmausbot:zalo-credential"; requestId: string; action: "put" | "get" | "delete";
  accountId: string; grantId: string; token?: string };
type Pending = { action: ZaloCredentialRequest["action"]; resolve: (token: string | undefined) => void; reject: () => void; timer: ReturnType<typeof setTimeout> };

/** Secure credential values use only the Electron utility-process port, never HTTP or renderer state. */
export class ZaloDesktopCredentials {
  private readonly pending = new Map<string, Pending>();
  private readonly send: (message: ZaloCredentialRequest) => boolean;
  private readonly timeoutMs: number;
  constructor(send: (message: ZaloCredentialRequest) => boolean, timeoutMs = 15_000) { this.send = send; this.timeoutMs = timeoutMs; }
  async request(action: ZaloCredentialRequest["action"], accountId: string, grantId: string, token?: string): Promise<string | undefined> {
    if (this.pending.size >= 8) throw Error("credential store unavailable");
    const requestId = randomUUID();
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(Error("credential store unavailable")); }, this.timeoutMs);
      timer.unref();
      this.pending.set(requestId, { action, resolve, reject: () => reject(Error("credential store unavailable")), timer });
      let sent = false;
      try { sent = this.send({ type: "openmausbot:zalo-credential", requestId, action, accountId, grantId, ...(token ? { token } : {}) }); } catch {}
      if (!sent) {
        clearTimeout(timer); this.pending.delete(requestId); reject(Error("credential store unavailable"));
      }
    });
  }
  receive(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const value = raw as Record<string, unknown>;
    if (value.type !== "openmausbot:zalo-credential-result") return false;
    if (typeof value.requestId !== "string") return true;
    const pending = this.pending.get(value.requestId);
    if (!pending) return true;
    this.pending.delete(value.requestId); clearTimeout(pending.timer);
    const validToken = typeof value.token === "string" && /^\d{1,32}:[A-Za-z0-9_-]{1,256}$/.test(value.token);
    if (value.ok !== true || (value.token !== undefined && (pending.action !== "get" || !validToken))) pending.reject();
    else pending.resolve(validToken ? value.token as string : undefined);
    return true;
  }
}
