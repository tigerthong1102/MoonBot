import { randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import { isIMessagePhone, normalizeIMessageAddress, TEXTING_TERMS, isIMessageStop } from "../../shared/imessage.ts";
import { LINE_CONSENT, type LineState } from "../../shared/imessage-service.ts";
import { sameModelSelection } from "../../shared/thread-model.ts";
import { botMoveRefusal } from "../bot-moves.ts";
import type { ProviderInstance } from "../contracts.ts";
import { configuredLines, type LineService } from "../imessage/managed.ts";
import { belongsTo, lineSession, type VerifiedPeer } from "../imessage/line-session.ts";
import { LinqInventoryDenied } from "../imessage/linq-http.ts";
import { PhotonError } from "../imessage/photon-http.ts";
import type { PhotonLine } from "../imessage/photon.ts";
import type { KnowledgeAnswerDeps } from "./knowledge-answers.ts";
import { PASS, type RouteHandler } from "./pass.ts";

type Deps = Pick<KnowledgeAnswerDeps, "store" | "accessible" | "unavailable" | "writer" | "busy" | "refusal">;
const terms = { accept: z.literal(TEXTING_TERMS), provider: z.literal(LINE_CONSENT) };
const schema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("pair"), ...terms, peer: z.string().max(254),
    kind: z.enum(["shared", "dedicated"]), purchase: z.boolean(), fallback: z.boolean() }),
  z.strictObject({ action: z.literal("verify"), ...terms }),
  z.strictObject({ action: z.literal("review"), ...terms }),
  z.strictObject({ action: z.literal("start"), ...terms, token: z.uuid(), consent: z.literal(true) }),
  z.strictObject({ action: z.literal("stop") }),
  z.strictObject({ action: z.literal("unlink") }),
]);
type Writer = Exclude<ReturnType<Deps["writer"]>, null | { code: string }>;
type Choice = { writer: Writer; instance: ProviderInstance; provider: string };
type Slot = {
  thread: string; line?: PhotonLine;
  proof?: { peer: string; phrase: string; since: number; expires: number; fallback: boolean };
  verified?: VerifiedPeer & { since: number };
  offer?: { token: string; selected: Choice; expires: number };
  session?: ReturnType<typeof lineSession>;
  stopped?: LineState["stopped"];
  skipped?: boolean;
  lastReply?: LineState["lastReply"];
  pending?: AbortController;
  lastAttempt?: number;
};

// Production entry point. A bot-capable process must never read the personal
// Messages database or control Messages, even for an authenticated desktop owner.
export function createDesktopTexting(deps: Deps, personal: () => boolean,
    instance: (id: string) => ProviderInstance | null | undefined, refusal: Deps["refusal"]): RouteHandler {
  const hosted = createLineRoutes({ ...deps, refusal }, personal, instance, () => false);
  return async ctx => {
    if (!/^\/api\/bots\/[\w-]+\/imessage$/.test(ctx.path)) return hosted.route(ctx);
    ctx.res.setHeader("Cache-Control", "private, no-store");
    return ctx.json(ctx.res, 403, { error: "local_broker_required" });
  };
}

export function createLineRoutes(deps: Deps, personal: () => boolean, instance: (id: string) => ProviderInstance | null | undefined,
    localBusy: () => boolean, configure: () => LineService | undefined = configuredLines) {
  const slots = new Map<string, Slot>();
  const revocations = new Map<string, symbol>();
  const occupied = () => [...slots.values()].some(s => s.session);
  function clear(bot: string) {
    const slot = slots.get(bot);
    slot?.pending?.abort();
    slot?.session?.stop();
    if (slot) slot.verified = slot.offer = slot.proof = slot.line = undefined;
    slots.delete(bot);
  }
  deps.store.onChange(event => {
    if (event.type === "bot.deleted") {
      revocations.delete(event.botId);
      clear(event.botId);
    }
  });
  const route: RouteHandler = async ({ auth, path, req, res, method, url, readBody, json }) => {
    const match = /^\/api\/bots\/([\w-]+)\/imessage-line$/.exec(path);
    if (!match) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    const fail = (code: number, error = "unavailable") => json(res, code, { error });
    if (auth.kind !== "loopback" || !auth.desktopOwner || auth.companionDevice || auth.trust === "service") return fail(403);
    const bot = match[1]!, thread = url.searchParams.get("thread") ?? "";
    const task = deps.store.taskByThread(bot, thread), record = deps.store.bot(bot);
    function allowed() {
      return Boolean(record && deps.store.bot(bot) === record && !botMoveRefusal(record) &&
        task && deps.store.taskByThread(bot, thread) === task && personal() &&
        deps.accessible(auth, bot, thread) && !deps.unavailable(bot));
    }
    let service: LineService | undefined;
    if (allowed()) {
      try { service = configure(); } catch { return fail(503); }
    }
    const current = slots.get(bot);
    const slot: Slot = current ?? { thread };
    const priorLine = service?.registry.get(bot);
    // A lost response may conceal a recurring charge. Never substitute an inventory
    // line for that order, even if the operator changed the mapping during restart.
    const inventory = priorLine?.purchase ? undefined : service?.inventory.get(bot);
    const pool = !inventory && !priorLine?.purchase && (!priorLine || (priorLine.kind === "dedicated" && priorLine.status === "ready")) ? service?.pool : undefined;
    const canOrder = Boolean(service && service.orderFor === bot && !inventory && !pool && !priorLine?.binding);
    function state(): LineState {
      if (!service) return { configured: false };
      const row = service.registry.get(bot);
      // A second task can revoke an active grant but must not inherit its identity or history.
      if (slot.thread !== thread && (slot.line || slot.session || slot.verified || slot.proof || slot.offer)) {
        return { configured: true, busy: true };
      }
      const proof = slot.thread === thread ? slot.proof : undefined;
      const offer = slot.thread === thread ? slot.offer : undefined;
      return { configured: true, canOrder: canOrder && !row?.operation, kind: row?.kind ?? (inventory || pool ? "dedicated" : undefined),
        number: slot.line?.number, order: row?.status === "ready" ? undefined : row?.status,
        pairing: proof && proof.expires > Date.now() ? { peer: proof.peer, phrase: proof.phrase, expires: proof.expires } : undefined,
        linked: slot.verified?.peer, stopped: slot.thread === thread ? slot.stopped : undefined, session: slot.session?.status, lastReply: slot.lastReply,
        skipped: slot.thread === thread ? slot.skipped : undefined,
        offer: offer && offer.expires > Date.now() ? { token: offer.token, provider: offer.selected.provider,
          model: offer.selected.writer.selection.model } : undefined };
    }
    if (method === "GET") return allowed() ? json(res, 200, state()) : fail(403);
    if (method !== "POST") return fail(405);
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) return fail(415);
    // A slow request body must never resurrect a revoked session or a stale order.
    if (!task || !deps.accessible(auth, bot, thread)) return fail(403);
    const generation = revocations.get(bot);
    const raw = await readBody(req, 4096);
    const parsed = schema.safeParse(raw);
    if (raw && typeof raw === "object") for (const name of Object.keys(raw)) delete raw[name];
    if (!parsed.success) return fail(400, "invalid");
    if (deps.store.taskByThread(bot, thread) !== task || !deps.accessible(auth, bot, thread)) return fail(403);
    const data = parsed.data;
    if (data.action === "stop" || data.action === "unlink") {
      revocations.set(bot, Symbol());
      const live = slots.get(bot);
      if (data.action === "unlink") {
        clear(bot);
        // Keep no address, proof, line or content. Only the originating task gets the warning.
        if (live?.stopped === "uncertain" || live?.lastReply === "accepted") slots.set(bot, { thread: live.thread, stopped: "uncertain" });
      } else if (live) { live.pending?.abort(); live.session?.stop(); live.proof = live.offer = undefined; }
      return json(res, 200, { configured: Boolean(service) });
    }
    if (current !== slots.get(bot) || generation !== revocations.get(bot)) return fail(409, "changed");
    if (!service || !allowed()) return fail(403);
    const { client, registry } = service;
    if (slot.pending || slot.session) return fail(409, "busy");
    if (current && slot.thread !== thread) {
      if (data.action !== "pair" || slot.verified || slot.line || slot.proof || slot.offer) return fail(409, "busy");
    }
    slots.set(bot, slot);
    const ctrl = new AbortController();
    const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(55_000)]);
    const alive = () => allowed() && slots.get(bot) === slot;
    function guard() {
      signal.throwIfAborted();
      if (!alive() || res.destroyed) throw new Error("revoked");
    }
    function choice(allowBusy = false): Choice | undefined {
      const record = deps.store.bot(bot);
      if (!record || !alive() || (!allowBusy && deps.busy(bot, thread)) || deps.refusal(bot, thread)) return;
      const writer = deps.writer(auth, record, thread);
      if (!writer || "code" in writer) return;
      const selected = instance(writer.selection.instanceId);
      if (!selected) return;
      const origin = selected.isolatedTextOrigin;
      return { writer, instance: selected, provider: (selected.displayName || selected.instanceId) + (origin ? " (" + origin + ")" : "") };
    }
    const cancel = () => ctrl.abort();
    slot.pending = ctrl;
    res.once("close", cancel);
    try {
      guard();
      if (data.action === "pair") {
        if (service.source === "linq" && (!pool || data.kind !== "dedicated" || data.purchase)) return fail(400, "invalid");
        const peer = normalizeIMessageAddress(data.peer);
        if (!peer || slot.verified || ((inventory || pool) && data.kind !== "dedicated")) return fail(400, "invalid");
        const fallback = data.kind === "dedicated" && isIMessagePhone(peer);
        if (data.fallback !== fallback) return fail(400, "invalid");
        const row = registry.get(bot);
        const order = data.kind === "dedicated" && !inventory && !pool && !row?.operation;
        if (data.purchase !== order || (order && !canOrder)) return fail(403, "billing");
        if (slot.lastAttempt && Date.now() - slot.lastAttempt < 10_000) return fail(429, "wait");
        slot.lastAttempt = Date.now();
        slot.proof = slot.offer = slot.line = undefined;
        if (!row && data.kind === "shared") {
          if (!client.settings) return fail(409, "changed");
          const settings = await client.settings(signal);
          guard();
          if (settings.mode !== "shared") return fail(409, "changed");
        }
        const saved = pool ? undefined : registry.reserve(bot, data.kind, peer, order || Boolean(row?.operation));
        let line: PhotonLine | undefined;
        if (data.kind === "shared") {
          if (!client.assignShared) return fail(409, "changed");
          try { line = await client.assignShared(peer, signal); }
          catch (error) {
            // The project can change mode between preflight and assignment. Retain older or ambiguous reservations.
            if (!row && saved && error instanceof PhotonError && ["IMESSAGE_MODE_DEDICATED", "SHARED_LINE_CAP_EXCEEDED"].includes(error.code) &&
                error.status >= 400 && error.status < 500 && error.status !== 408) registry.releaseRefusedShared(saved);
            throw error;
          }
        } else if (pool) {
          const available = (await client.listLines(signal)).filter(l => l.kind === "dedicated" && l.number !== peer && pool.has(l.number))
            .sort((a, b) => a.number.localeCompare(b.number));
          guard();
          try { line = registry.allocate(bot, available); } catch { return fail(409, "inventory"); }
        } else if (inventory && !saved?.operation) {
          line = (await client.listLines(signal)).find(l => l.kind === "dedicated" && l.number === inventory);
        } else {
          if (!client.getOperation || !client.provisionDedicated) return fail(409, "changed");
          const result = saved?.operation ? await client.getOperation(saved.operation, signal)
            : await client.provisionDedicated(registry.key(bot), signal);
          registry.record(bot, result);
          guard();
          if (result.state !== "succeeded") return json(res, 200, state());
          line = result.line;
        }
        guard();
        if (!line || line.number === peer || !await client.isAssigned(line, signal)) return fail(409, "changed");
        guard();
        registry.bind(bot, line);
        slot.thread = thread;
        slot.skipped = undefined;
        slot.line = line;
        const since = Date.now();
        slot.proof = { peer, since, expires: since + 300_000, fallback,
          phrase: "SB-" + randomInt(100_000_000, 1_000_000_000) + (fallback ? " ALLOW SMS" : "") };
        slot.stopped = undefined;
        slot.lastReply = undefined;
      } else if (data.action === "verify") {
        const { proof, line } = slot;
        if (!line || !proof || Date.now() >= proof.expires) return fail(409, "changed");
        const items = (await client.incoming(line, proof.since, signal, { peer: proof.peer })).filter(m => belongsTo(m, proof.peer, proof.since));
        guard();
        if (items.some(m => isIMessageStop(m.text))) { slot.proof = undefined; return fail(409, "changed"); }
        const message = items.find(m => m.text.trim() === proof.phrase);
        if (!message || !message.spaceId || proof.expires <= Date.now()) return fail(409, "not_linked");
        slot.verified = { line, since: proof.since, peer: proof.peer, space: message.spaceId, fallback: proof.fallback };
        slot.proof = undefined;
      } else {
        const binding = slot.verified;
        if (!binding || occupied() || localBusy()) return fail(409, "busy");
        const selected = choice();
        if (!selected) return fail(409, "model");
        if (data.action === "review") {
          slot.offer = { selected: { ...selected, writer: { ...selected.writer, selection: { ...selected.writer.selection } } },
            expires: Date.now() + 120_000, token: randomUUID() };
        } else {
          const offer = slot.offer;
          if (!offer || offer.token !== data.token || offer.expires <= Date.now()) return fail(409, "changed");
          slot.offer = undefined;
          const prior = offer.selected;
          function activeWriter() {
            const now = choice(true);
            if (now && now.instance === prior.instance && now.provider === prior.provider &&
                sameModelSelection(now.writer.selection, prior.writer.selection)) return now.writer;
          }
          const pending = await client.incoming(binding.line, binding.since, signal, { peer: binding.peer, spaceId: binding.space });
          guard();
          if (pending.some(m => m.spaceId === binding.space && belongsTo(m, binding.peer, binding.since) && isIMessageStop(m.text))) {
            slot.verified = undefined;
            return fail(409, "changed");
          }
          if (occupied() || localBusy() || deps.busy(bot, thread) || !activeWriter() || Date.now() >= offer.expires) return fail(409, "changed");
          slot.stopped = undefined;
          slot.session = lineSession(client, binding, prior.writer.selection.model, prior.provider,
            () => Boolean(activeWriter() && slot.verified === binding), async (prompt, abort, check) => {
              const writer = activeWriter();
              if (!writer) throw new Error("changed");
              return writer.generateText(prompt, { signal: abort, timeoutMs: 65_000, started: check, beforeRequest: check });
            }, reason => {
              slot.skipped = slot.session?.status.skipped;
              slot.lastReply = reason === "uncertain" ? undefined : slot.session?.status.lastReply;
              slot.session = undefined; slot.stopped = reason; slot.verified = undefined;
            }, pending.map(item => item.id), () => deps.busy(bot, thread));
        }
      }
      return json(res, 200, state());
    } catch (err) {
      if (res.destroyed) return;
      if (!allowed()) return fail(403);
      if (ctrl.signal.aborted || slots.get(bot) !== slot) return fail(409, "changed");
      if (err instanceof PhotonError && data.action === "verify" && err.code === "photon_opt_in_required" &&
          slot.line?.kind === "shared" && slot.proof && slot.proof.expires > Date.now()) {
        return fail(409, "awaiting_first_message");
      }
      if (err instanceof PhotonError && err.code === "photon_line_changed") return fail(409, "changed");
      if (err instanceof LinqInventoryDenied) return fail(502, "line_inventory_denied");
      return fail(502, "provider");
    } finally {
      res.off("close", cancel);
      slot.pending = undefined;
    }
  };
  return { route, occupied };
}
