// Owner/admin routes for the person's mailboxes. A client session never reaches these: request-auth denies any route not
// on its allow-list. No answer ever carries a password.
import { z } from "zod";
import { TEXTING_TERMS } from "../../shared/imessage.ts";

import type { EmailService } from "../email/service.ts";
import type { RequestAuth } from "../request-auth.ts";
import { botAddresses, disconnectedToken, type AddressDeps } from "./bot-address.ts";
import { userError } from "../user-errors.ts";
import { PASS, type RouteHandler } from "./table.ts";

const outgoing = z.object({
  smtpHost: z.string().trim().max(253).optional(),
  smtpPort: z.number().int().min(1).max(65_535).optional(),
  smtpSecurity: z.enum(["tls", "starttls"]).optional(),
  smtpUsername: z.string().trim().max(320).optional(),
  smtpPassword: z.string().max(4_096).optional(),
}).strict();

const body = outgoing.extend({
  address: z.string().trim().min(3).max(320),
  password: z.string().min(1).max(4_096),
  imapHost: z.string().trim().max(253).optional(),
  imapPort: z.number().int().min(1).max(65_535).optional(),
  username: z.string().trim().max(320).optional(),
}).strict();

const ACCOUNT = /^\/api\/email\/accounts\/([^/]{3,960})(?:\/(outgoing|test))?$/u;

const sharedApproval = z.strictObject({ useShared: z.literal(true), disconnectedRevision: z.string().regex(/^[0-9a-f]{64}$/) });

export function createEmailRoutes(deps: { service: EmailService; addresses?: AddressDeps; sharedOwner?(auth: RequestAuth, id: string): boolean }): RouteHandler {
  const { service } = deps;
  const addressRoute = deps.addresses && botAddresses(service, deps.addresses, body.extend({ accept: z.literal(TEXTING_TERMS) }));
  return async ctx => {
    const { req, res, path, method, auth, json, readBody } = ctx;
    const addressBot = /^\/api\/email\/bot-address\/([\w-]{1,128})$/.exec(path);
    if (addressBot && addressRoute) return addressRoute(addressBot[1]!, ctx);
    if (path !== "/api/email" && !path.startsWith("/api/email/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, userError("serverError.mailbox.adminOnly"));
    res.setHeader("Cache-Control", "no-store");
    const sharedBot = /^\/api\/email\/shared-access\/([\w-]{1,128})$/.exec(path)?.[1];
    if (sharedBot) {
      // Personal Cloud shares existing accounts only. No desktop mailbox management or credentials cross this route.
      const owner = () => auth.kind === "session" && !auth.session.installation && auth.via !== "ticket" &&
        deps.sharedOwner?.(auth, sharedBot) && service.mounted() && service.store.readable();
      const fail = (code: number) => json(res, code, { error: "mail_access_unavailable" });
      if (!owner()) return fail(403);
      if (method === "GET") {
        const disconnectedRevision = disconnectedToken(service, sharedBot);
        return json(res, 200, { disconnected: Boolean(disconnectedRevision), disconnectedRevision });
      }
      if (method !== "PUT") return fail(405);
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) return fail(415);
      const approval = sharedApproval.safeParse(await readBody(req, 1024));
      if (!owner()) return fail(403);
      if (!approval.success || approval.data.disconnectedRevision !== disconnectedToken(service, sharedBot)) return fail(409);
      service.store.forget(sharedBot, "shared");
      return json(res, 200, { disconnected: false });
    }
    if (path === "/api/email") return method === "GET" ? json(res, 200, service.status()) : json(res, 405, { error: "method not allowed" });
    if (path === "/api/email/accounts") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return json(res, 415, { error: "content-type must be application/json" });
      const parsed = body.safeParse(await readBody(req, 20_480));
      if (!parsed.success) return json(res, 400, userError("serverError.mailbox.addressAndPassword"));
      const answer = await service.connect(parsed.data);
      return json(res, 200, answer);
    }
    const one = ACCOUNT.exec(path);
    let address: string | null = null;
    try { address = one ? decodeURIComponent(one[1]!) : null; } catch {}
    if (!one || !address) return json(res, 404, { error: "not found" });
    if (!one[2]) return method === "DELETE" ? json(res, 200, service.disconnect(address)) : json(res, 405, { error: "method not allowed" });
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    // JSON only, so a form posted from another page can't send a message or change where mail goes.
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return json(res, 415, { error: "content-type must be application/json" });
    if (one[2] === "test") return json(res, 200, await service.sendTest(address));
    const fields = outgoing.safeParse(await readBody(req, 20_480));
    if (!fields.success) return json(res, 400, userError("serverError.mailbox.outgoingFields"));
    return json(res, 200, await service.checkOutgoing(address, fields.data));
  };
}
