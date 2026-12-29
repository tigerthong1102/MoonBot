import { createHash } from "node:crypto";
import { z } from "zod";
import { AGENTMAIL_CONSENT } from "../../shared/email.ts";
import type { EmailConnectRequest } from "../../shared/email.ts";
import { TEXTING_TERMS } from "../../shared/imessage.ts";
import { claimAgentMail, serverAgentMail, type AgentMailProvider } from "../email/agentmail.ts";
import { EmailError, nextInboxArrival, type InboxUidCursor } from "../email/client.ts";
import type { EmailService } from "../email/service.ts";
import { BOT_MAIL_DELIVERY_PREFIX, BOT_MAIL_HOUR_MS } from "../email/store.ts";
import type { WebhookManager, WebhookTrigger } from "../webhooks.ts";
import type { RouteContext } from "./pass.ts";

export interface AddressDeps {
  permitted(bot: string): boolean;
  instance(bot: string): object | null;
  claimRequest(): () => void;
  webhooks: Pick<WebhookManager, "list" | "currentSecret" | "receive">;
  nextArrival?: typeof nextInboxArrival;
  agentMail?: AgentMailProvider | null;
}

type Connect = EmailConnectRequest & { accept: typeof TEXTING_TERMS };
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const disconnectInput = z.strictObject({ assignment: fingerprint.optional() });
const watchInput = z.union([
  z.strictObject({ assignment: fingerprint, routine: z.string().min(1).max(128), revision: fingerprint }),
  z.strictObject({ assignment: fingerprint, routine: z.null() }),
  z.strictObject({ useShared: z.literal(true), disconnectedRevision: fingerprint }),
]);
const claimInput = z.strictObject({
  provider: z.literal("agentmail"), accept: z.literal(TEXTING_TERMS),
  consent: z.literal(AGENTMAIL_CONSENT), domain: z.string().min(1).max(253),
});

function revision(w: WebhookTrigger) {
  return createHash("sha256").update(JSON.stringify([w.id, w.botId, w.endpointId, w.name, w.prompt, w.runOn, w.delivery,
    w.groupId, w.enabled, w.eventTypes, w.payloadFilter, w.maxPendingRuns, w.sameConversation, w.preferredThreadId])).digest("hex");
}

function mailboxToken(bot: string, id: string | undefined) {
  return id && createHash("sha256").update(JSON.stringify([bot, id])).digest("hex");
}

export function disconnectedToken(service: EmailService, bot: string): string | undefined {
  if (!service.store.disconnected(bot)) return;
  return mailboxToken(bot, service.store.disconnectedRevision(bot));
}

export function botAddresses(service: EmailService, deps: AddressDeps, schema: z.ZodType<Connect>) {
  type Watch = { id: string; until: number; ready: boolean; valid(): boolean; stop(): void };
  const watches = new Map<string, Watch>();
  const interruptions = new Map<string, { assignment: string; lastCheck: number; until: number; checkAccess: boolean }>();
  const pauses = new Map<string, symbol>();
  const connecting = new Map<string, AbortController>();
  const provider = deps.agentMail === undefined ? serverAgentMail : deps.agentMail;
  const nextArrival = deps.nextArrival ?? nextInboxArrival;
  const eligible = (bot: string) => deps.webhooks.list().filter(w => w.botId === bot && w.enabled &&
    !w.groupId && w.delivery !== "post" && w.runOn === "maus" && w.eventTypes?.includes("email.received"));
  const assignmentToken = (bot: string) => mailboxToken(bot, service.store.assignmentId(bot));
  function active(bot: string) {
    const watch = watches.get(bot);
    if (watch?.valid()) return watch;
    watch?.stop();
  }
  async function start(bot: string, routine: WebhookTrigger, approved: string, alive: () => boolean) {
    const account = service.store.dedicated(bot);
    const assignment = service.store.assignmentId(bot);
    const current = deps.webhooks.currentSecret(routine.id, false);
    if (!account || !assignment || !current?.secret || revision(current.webhook) !== approved) return false;
    const previous = active(bot);
    if (previous) return previous.id === routine.id && previous.ready;
    if (!service.store.canStartMailRun(bot)) return false;
    const secret = current.secret;
    const until = Date.now() + BOT_MAIL_HOUR_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cursor: InboxUidCursor;
    let failures = 0;
    let lastCheck = Date.now();
    function stop() {
      clearTimeout(timer);
      if (watches.get(bot) === watch) watches.delete(bot);
    }
    function valid(): boolean {
      if (watches.get(bot) !== watch || Date.now() >= until || !deps.instance(bot) ||
          !deps.permitted(bot) || service.store.assignmentId(bot) !== assignment) return false;
      const live = deps.webhooks.currentSecret(routine.id, false);
      return live?.secret === secret && revision(live.webhook) === approved;
    }
    function schedule() {
      timer = setTimeout(() => void poll(), Math.min(60_000, Math.max(0, until - Date.now())));
      timer.unref();
    }
    async function poll() {
      let claim: string | undefined;
      let release: (() => void) | undefined;
      try {
        if (!valid() || !service.store.canStartMailRun(bot)) return stop();
        let arrival: Awaited<ReturnType<typeof nextArrival>>;
        try {
          arrival = await nextArrival(account!, service.guard, cursor);
          failures = 0;
          lastCheck = Date.now();
        } catch (error) {
          // Retry only the read, from the unchanged cursor, within the original approval.
          if (valid()) {
            const network = error instanceof EmailError && error.code === "network";
            if (network && ++failures <= 2) return schedule();
            interruptions.set(bot, { assignment: assignment!, lastCheck, until, checkAccess: !network });
          }
          return stop();
        }
        if (!valid()) return stop();
        // A backup or move can start during IMAP. Keep this UID pending until it is safe to persist the run.
        try { release = deps.claimRequest(); }
        catch { schedule(); return; }
        if (arrival.uid !== undefined) {
          claim = service.store.claimMailRun(bot);
          if (!claim) return stop();
          // Only server-assigned identifiers enter the routine. Its delivery also binds future tool calls to this assignment.
          const result = await deps.webhooks.receive(routine.endpointId, secret, {
            eventName: "email.received", deliveryId: BOT_MAIL_DELIVERY_PREFIX + assignment + "/" + arrival.cursor.validity + "/" + arrival.uid,
            payload: { mailbox: "INBOX", uid: arrival.uid, uidValidity: arrival.cursor.validity },
          });
          if (result.duplicate || result.ignored || result.captured) service.store.releaseMailRun(claim);
        }
        cursor = arrival.cursor;
        if (valid() && service.store.canStartMailRun(bot)) schedule();
        else stop();
      } catch (error) {
        // A queue refusal precedes enqueue. An uncertain outcome ends this watch.
        if (claim && (error as { status?: number } | null)?.status === 429) {
          service.store.releaseMailRun(claim);
          if (valid()) { schedule(); return; }
        }
        stop();
      } finally { release?.(); }
    }
    const watch = { id: routine.id, until, ready: false, valid, stop };
    watches.set(bot, watch);
    try {
      cursor = (await nextArrival(account, service.guard)).cursor;
      if (!valid() || !alive()) { stop(); return false; }
      interruptions.delete(bot);
      lastCheck = Date.now();
      watch.ready = true;
      schedule();
      return true;
    } catch { stop(); return false; }
  }

  return async (bot: string, { req, res, auth, method, json, readBody }: RouteContext) => {
    res.setHeader("Cache-Control", "private, no-store");
    const fail = (status: number, error = "bot_address_unavailable") => json(res, status, { error });
    if (auth.kind !== "loopback" || !auth.desktopOwner || !auth.scopes.includes("admin") ||
        auth.companionDevice || auth.trust === "service") return fail(403);
    const instance = deps.instance(bot);
    if (!instance) return fail(403);
    const sameBot = () => deps.instance(bot) === instance;
    const status = () => {
      const mailbox = service.store.dedicated(bot);
      const watch = active(bot);
      const allowed = deps.permitted(bot);
      const interrupted = interruptions.get(bot);
      if (interrupted && (!allowed || !mailbox || Date.now() >= interrupted.until ||
          service.store.assignmentId(bot) !== interrupted.assignment)) interruptions.delete(bot);
      return {
        address: mailbox?.address, assignment: assignmentToken(bot),
        disconnected: service.store.disconnected(bot), disconnectedRevision: disconnectedToken(service, bot),
        sending: Boolean(mailbox?.smtp && !mailbox.sendingProblem),
        interruptedAt: interruptions.get(bot)?.lastCheck,
        checkAccess: interruptions.get(bot)?.checkAccess,
        allowed, ...(watch?.ready && { active: watch.id, until: watch.until }),
        managed: { available: Boolean(provider && allowed), connected: service.store.managedConnected(bot),
          known: Boolean(service.store.managed(bot)), domain: service.store.managed(bot)?.domain ?? provider?.domain },
        routines: allowed && mailbox ? eligible(bot).map(w => ({ id: w.id, name: w.name, revision: revision(w) })) : [],
      };
    };
    if (method === "GET") return json(res, 200, status());
    if (method !== "POST" && method !== "PUT" && method !== "DELETE") return fail(405);
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) return fail(415);
    if (method === "DELETE") {
      const operation = connecting.get(bot);
      const input = disconnectInput.safeParse(await readBody(req, 1024));
      if (!input.success) return fail(400);
      if (!sameBot() || input.data.assignment !== assignmentToken(bot)) return fail(409);
      // An unassigned request can only cancel the same pending connection, never detach a mailbox.
      if (!input.data.assignment && (!operation || connecting.get(bot) !== operation)) return fail(409);
      operation?.abort();
      pauses.delete(bot);
      watches.get(bot)?.stop();
      service.store.forget(bot, "disconnect");
      return json(res, 200, status());
    }
    if (method === "POST") {
      if (!deps.permitted(bot)) return fail(403, "bot_email_permission_required");
      if (connecting.has(bot)) return fail(409);
      const operation = new AbortController();
      connecting.set(bot, operation);
      const valid = () => !operation.signal.aborted && !res.destroyed && sameBot() && deps.permitted(bot);
      try {
        const approved = service.store.setupGuard(bot, valid);
        const raw = await readBody(req, 20_480);
        const parsed = z.union([claimInput, schema]).safeParse(raw);
        if (raw && typeof raw === "object") for (const key of Object.keys(raw)) delete raw[key];
        if (!parsed.success) return fail(400);
        if (!approved()) return fail(409);
        const input = parsed.data;
        if ("provider" in input) {
          if (!provider) return fail(503);
          const ok = await claimAgentMail(service, provider, bot, input.domain, input.accept, input.consent, valid);
          return ok ? json(res, 200, { ok: true, value: status() }) : fail(409);
        }
        const result = await service.connect(input, undefined, { botId: bot, acceptedTerms: input.accept, valid });
        if (result.ok) return json(res, 200, { ok: true, value: status() });
        // Gmail OAuth grants shared connector access. Dedicated mailboxes use app passwords.
        const hint = result.signIn;
        const signIn = hint?.appPasswordUrl ? { provider: hint.provider, appPasswordUrl: hint.appPasswordUrl } : hint;
        return json(res, 200, { ok: false, needsServer: result.needsServer, signIn });
      } catch (error) {
        const code = (error as { status?: unknown } | null)?.status;
        return fail(code === 400 || code === 413 ? code : valid() ? 502 : 409);
      }
      finally { connecting.delete(bot); }
    }
    const lastPause = pauses.get(bot);
    const raw = await readBody(req, 20_480);
    const data = watchInput.safeParse(raw);
    if (raw && typeof raw === "object") for (const key of Object.keys(raw)) delete raw[key];
    if (!data.success) return fail(400);
    if (!sameBot()) return fail(409);
    const input = data.data;
    if ("routine" in input) {
      if (input.assignment !== assignmentToken(bot)) return fail(409);
      if (input.routine === null) {
        pauses.set(bot, Symbol());
        interruptions.delete(bot);
        watches.get(bot)?.stop();
      } else {
        if (lastPause !== pauses.get(bot)) return fail(409);
        const routine = eligible(bot).find(w => w.id === input.routine);
        if (!deps.permitted(bot) || !routine || !await start(bot, routine, input.revision, () => !res.destroyed)) return fail(409);
      }
      return json(res, 200, status());
    }
    if (!deps.permitted(bot)) return fail(403, "bot_email_permission_required");
    if (connecting.has(bot)) return fail(409);
    if (input.disconnectedRevision !== disconnectedToken(service, bot)) return fail(409);
    service.store.forget(bot, "shared");
    return json(res, 200, status());
  };
}
