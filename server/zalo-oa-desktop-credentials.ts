import { randomUUID } from "node:crypto";
import { z } from "zod";

const id = z.string().regex(/^[0-9]{1,32}$/);
const revision = z.string().uuid();
const secret = z.string().min(1).max(4096).regex(/^[\x21-\x7e]+$/);
const refresh = z.string().min(1).max(4096).regex(/^[^\p{Cc}\p{Cf}\p{Cs}\s]+$/u);
const value = z.object({ accessToken: secret, refreshToken: refresh, appSecret: secret, webhookSecret: secret,
  expiresAt: z.number().int().positive().safe() }).strict();
const credential = z.object({ appId: id, accountId: id, revision, value }).strict();
const connections = z.array(z.object({ appId: id, accountId: id, expiresAt: z.number().int().positive().safe() }).strict()).max(32);
type Value = z.infer<typeof value>;
export type ZaloOaCredentialRequest = { type: "openmausbot:zalo-oa-credential"; requestId: string;
  action: "get" | "put" | "delete" | "list" | "fence"; appId: string; accountId: string; expectedRevision?: string | null; value?: Value };
type Result = { credential?: z.infer<typeof credential>; revision?: string; connections?: z.infer<typeof connections> };
type Pending = { action: "get" | "put" | "delete" | "list" | "fence"; appId: string; accountId: string; timer: ReturnType<typeof setTimeout>;
  resolve: (result: Result) => void; reject: () => void };

/** OA secrets travel only through the desktop utility process port, never the renderer or HTTP. */
export class ZaloOaDesktopCredentials {
  private readonly pending = new Map<string, Pending>();
  private readonly send: (message: ZaloOaCredentialRequest) => boolean;
  private readonly timeoutMs: number;
  constructor(send: (message: ZaloOaCredentialRequest) => boolean, timeoutMs = 15_000) { this.send = send; this.timeoutMs = timeoutMs; }
  async request(action: "get" | "put" | "delete" | "list" | "fence", appId: string, accountId: string,
    expectedRevision?: string | null, replacement?: Value): Promise<Result> {
    if (!id.safeParse(appId).success || !id.safeParse(accountId).success || this.pending.size >= 8 ||
      (action === "get" || action === "list" || action === "fence" ? expectedRevision !== undefined || replacement !== undefined || ((action === "list" || action === "fence") && (appId !== "0" || accountId !== "0")) :
        (expectedRevision !== null && !revision.safeParse(expectedRevision).success) ||
          (action === "put" ? !value.safeParse(replacement).success : replacement !== undefined))) throw Error("credential store unavailable");
    const requestId = randomUUID();
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(Error("credential store unavailable")); }, this.timeoutMs);
      timer.unref();
      this.pending.set(requestId, { action, appId, accountId, timer, resolve, reject: () => reject(Error("credential store unavailable")) });
      let sent = false;
      try { sent = this.send({ type: "openmausbot:zalo-oa-credential", requestId, action, appId, accountId,
        ...(action === "get" || action === "list" || action === "fence" ? {} : { expectedRevision }), ...(replacement ? { value: replacement } : {}) }); } catch {}
      if (!sent) { clearTimeout(timer); this.pending.delete(requestId); reject(Error("credential store unavailable")); }
    });
  }
  receive(raw: unknown): boolean {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const msg = raw as Record<string, unknown>;
    if (msg.type !== "openmausbot:zalo-oa-credential-result") return false;
    const pending = typeof msg.requestId === "string" ? this.pending.get(msg.requestId) : undefined;
    if (!pending) return true;
    this.pending.delete(msg.requestId as string); clearTimeout(pending.timer);
    const stored = credential.safeParse(msg.credential), version = revision.safeParse(msg.revision), listed = connections.safeParse(msg.connections);
    if (msg.ok !== true || (msg.credential !== undefined && (pending.action !== "get" || !stored.success ||
      stored.data.appId !== pending.appId || stored.data.accountId !== pending.accountId)) ||
      (pending.action === "put" ? !version.success : msg.revision !== undefined) ||
      (pending.action === "list" ? !listed.success : msg.connections !== undefined)) { pending.reject(); return true; }
    pending.resolve({ ...(stored.success ? { credential: stored.data } : {}), ...(version.success ? { revision: version.data } : {}),
      ...(listed.success ? { connections: listed.data } : {}) });
    return true;
  }
}
