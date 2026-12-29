// Owner/admin routes for the person's mailboxes. A client session never reaches these: request-auth denies any route not
// on its allow-list. No answer ever carries a password.
import { z } from "zod";
import { TEXTING_TERMS } from "../../shared/imessage.ts";

import type { EmailService } from "../email/service.ts";
import type { createOwnHome } from "../own-home.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SessionRegistry } from "../sessions.ts";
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

type SharedOwner = {
  sessions: Pick<SessionRegistry, "isLive">;
  personalCloud(auth: RequestAuth): boolean;
  ownServer?: Pick<ReturnType<typeof createOwnHome>, "takesMove" | "owner">;
  permitted(auth: RequestAuth, id: string): boolean;
};

function sharedMailOwner(owner: SharedOwner | undefined, auth: RequestAuth, bot: string): boolean {
  if (!owner || auth.kind !== "session" || auth.via === "ticket") return false;
  const session = auth.session;
  if (!session.scopes.includes("admin") || session.token || session.installation || session.moveIn ||
      session.audience === "guest" || session.membershipAuthority || session.teamRole) return false;
  const eligible = owner.personalCloud(auth) || (owner.ownServer?.takesMove() && owner.ownServer.owner(auth));
  // A captured admin session still has scopes after revocation. Recheck the registry after every asynchronous read.
  return Boolean(eligible && owner.permitted(auth, bot) && owner.sessions.isLive(session.id));
}

export function createEmailRoutes(deps: {
  service: EmailService;
  addresses?: AddressDeps;
  sharedOwner?: SharedOwner;
  inventory?(auth: RequestAuth, id: string): boolean;
}): RouteHandler {
  const { service } = deps;
  const addressRoute = deps.addresses && botAddresses(service, deps.addresses, body.extend({ accept: z.literal(TEXTING_TERMS) }));
  return async ctx => {
    const { req, res, path, method, auth, json, readBody } = ctx;
    const addressBot = /^\/api\/email\/bot-address\/([\w-]{1,128})$/.exec(path);
    if (addressBot && addressRoute) return addressRoute(addressBot[1]!, ctx);
    if (path !== "/api/email" && !path.startsWith("/api/email/")) return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, userError("serverError.mailbox.adminOnly"));
    res.setHeader("Cache-Control", "no-store");
    const inventoryBot = /^\/api\/email\/bot-availability\/([\w-]{1,128})$/.exec(path)?.[1];
    if (inventoryBot) {
      if (auth.kind !== "loopback" || !auth.desktopOwner || auth.trust === "service" ||
          auth.companionDevice || !deps.inventory?.(auth, inventoryBot)) return json(res, 403, { error: "mail_access_unavailable" });
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const state = service.status().state;
      return json(res, 200, { state: state === "signed-out" && service.mounted(inventoryBot) ? "connected" : state });
    }
    const sharedBot = /^\/api\/email\/shared-access\/([\w-]{1,128})$/.exec(path)?.[1];
    if (sharedBot) {
      const owner = () => sharedMailOwner(deps.sharedOwner, auth, sharedBot) && service.mounted() && service.store.readable();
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
