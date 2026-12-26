import { smsReceivers } from "../imessage/sms-session.ts";
import { desktopFirstMessage } from "../imessage/first-cli.ts";
import { createLineRoutes } from "./imessage-line.ts";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { TEXTING_TERMS, IMESSAGE_MINUTES, IMESSAGE_TURNS, type IMessagePreview, type IMessageReview } from "../../shared/imessage.ts";
import { sameModelSelection } from "../../shared/thread-model.ts";
import { messagesInbox, type Inbox, type Target } from "../imessage/inbox.ts";
import { createMessageLink } from "../imessage/link.ts";
import { appleMessages } from "../imessage/messages.ts";
import { createTexting, validText } from "../imessage/session.ts";
import type { ProviderInstance } from "../contracts.ts";
import type { KnowledgeAnswerDeps } from "./knowledge-answers.ts";
import { PASS, type RouteHandler } from "./pass.ts";

type Deps = Pick<KnowledgeAnswerDeps, "store" | "accessible" | "unavailable" | "writer" | "busy" | "refusal">;
type Scope = { bot: string; thread: string; expires: number; targets: Target[]; cursor: number };
function providerLabel(instance: ProviderInstance) {
  const name = instance.displayName || instance.instanceId;
  return instance.isolatedTextOrigin ? name + " (" + instance.isolatedTextOrigin + ")" : name;
}
const key = z.string().regex(/^[0-9a-f]{64}$/);
const smsPhone = z.string().regex(/^\+[1-9]\d{7,14}$/);
const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("sms-open"), destination: smsPhone, senders: z.array(smsPhone).min(1).max(12),
    consent: z.literal(true), accept: z.literal(TEXTING_TERMS) }),
  z.strictObject({ action: z.literal("sms-check") }),
  z.strictObject({ action: z.literal("sms-access") }),
  z.strictObject({ action: z.literal("sms-close") }),
  z.strictObject({ action: z.literal("link"), accept: z.literal(TEXTING_TERMS), sendCode: z.boolean(), address: z.string().max(254), destination: z.string().max(254) }),
  z.strictObject({ action: z.literal("verify"), id: z.uuid(), code: z.string().regex(/^SB-\d{9}$/).optional() }),
  z.strictObject({ action: z.literal("unlink") }),
  z.strictObject({ action: z.literal("review"), accept: z.literal(TEXTING_TERMS) }),
  z.strictObject({ action: z.literal("stop") }),
  z.strictObject({ action: z.literal("first"), accept: z.literal(TEXTING_TERMS), consent: z.literal(true),
    from: z.string(), to: z.string(), text: z.string().refine(validText) }),
  z.strictObject({ action: z.literal("history"), key }),
  z.strictObject({ action: z.literal("preview"), key, text: z.string().refine(validText) }),
  z.strictObject({ action: z.literal("send"), key, token: z.uuid(), text: z.string().refine(validText), consent: z.literal(true), accept: z.literal(TEXTING_TERMS) }),
  z.strictObject({ action: z.literal("start"), key, token: z.uuid(), consent: z.literal(true), groupConsent: z.literal(true).optional() }),
]);

export function createIMessageRoutes(deps: Deps, desktop: boolean | (() => boolean), instance: (id: string) => ProviderInstance | undefined | null,
    inbox: Inbox = messagesInbox(), messages = appleMessages, managedDesktop?: () => boolean, sms = smsReceivers(), first = desktopFirstMessage): RouteHandler {
  const texting = createTexting(inbox, messages);
  const links = createMessageLink(inbox);
  // Consent can be withdrawn from another task while the original request is still arriving.
  const smsRevoked = new Map<string, symbol>();
  const linkRevoked = new Map<string, symbol>();
  const personal = () => typeof desktop === "function" ? desktop() : desktop;
  deps.store.onChange(change => {
    if (change.type !== "bot.deleted") return;
    smsRevoked.delete(change.botId);
    linkRevoked.delete(change.botId);
    sms.close(change.botId);
    links.unlink(change.botId);
    if (pending?.bot === change.botId) pending.abort.abort();
    if (scope?.bot === change.botId) scope = offer = preview = undefined;
    if (texting.state().session?.bot === change.botId) texting.stop("changed");
  });
  type Destination = { instance: ProviderInstance; writer: Exclude<ReturnType<Deps["writer"]>, null | { code: string }> };
  let scope: Scope | undefined;
  let offer: { token: string; instance: ProviderInstance; provider: string; selection: Destination["writer"]["selection"] } | undefined;
  let preview: (IMessagePreview & { expires: number }) | undefined;
  let pending: { bot: string; abort: AbortController } | undefined;
  const hosted = createLineRoutes(deps, managedDesktop ?? personal, instance, () => Boolean(pending) || texting.occupied());
  const sends: number[] = [];
  return async ctx => {
    const { path, url, req, res, auth, method, readBody, json } = ctx;
    if (path.endsWith("/imessage-line")) return hosted.route(ctx);
    const match = /^\/api\/bots\/([\w-]+)\/imessage$/.exec(path);
    if (!match) return PASS;
    res.setHeader("Cache-Control", "private, no-store");
    const fail = (status: number, error: string) => json(res, status, { error });
    if (desktop === false || auth.kind !== "loopback" || !auth.desktopOwner || auth.companionDevice || auth.trust === "service")
      return fail(403, "desktop_owner_required");
    const bot = match[1]!, thread = url.searchParams.get("thread") ?? "";
    const task = deps.store.taskByThread(bot, thread);
    const readable = () => Boolean(task && deps.store.taskByThread(bot, thread) === task && deps.accessible(auth, bot, thread));
    const allowed = () => personal() && readable() && !deps.unavailable(bot);
    const state = () => ({ ...texting.state(bot), links: links.list(bot) });
    if (method === "GET") return personal() && readable() ? json(res, 200, state()) : fail(403, "unavailable");
    if (method !== "POST") return fail(405, "method_not_allowed");
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) return fail(415, "json_required");
    const smsGeneration = smsRevoked.get(bot), linkGeneration = linkRevoked.get(bot);
    const body = await readBody(req, 16_384);
    const parsed = request.safeParse(body);
    if (body && typeof body === "object") for (const field of Object.keys(body)) delete body[field];
    if (!parsed.success) return fail(400, "invalid_request");
    const input = parsed.data;
    if (input.action === "sms-access") {
      if (!allowed()) return fail(403, "unavailable");
      return json(res, 200, { access: sms.access() });
    }
    if (input.action === "sms-close") {
      if (!readable()) return fail(403, "unavailable");
      smsRevoked.set(bot, Symbol());
      sms.close(bot);
      return json(res, 200, { sms: null });
    }
    if (input.action === "sms-open" || input.action === "sms-check") {
      if (!allowed()) return fail(403, "unavailable");
      try {
        if (smsGeneration !== smsRevoked.get(bot)) return fail(409, "sms_unavailable");
        const snapshot = input.action === "sms-open" ? sms.open(bot, input.destination, input.senders, allowed) : sms.check(bot);
        return json(res, 200, { sms: snapshot });
      } catch { return fail(409, "sms_unavailable"); }
    }
    if (input.action === "stop" || input.action === "unlink") {
      if (deps.store.bot(bot)) linkRevoked.set(bot, Symbol());
      if (pending?.bot === bot) pending.abort.abort();
      if (texting.state(bot).session) texting.stop();
      links.cancel(bot);
      if (input.action === "unlink") links.unlink(bot);
      if (scope?.bot === bot) scope = offer = preview = undefined;
      return json(res, 200, personal() && readable() ? state() : {});
    }
    if (!allowed()) return fail(403, "unavailable");
    if (linkGeneration !== linkRevoked.get(bot)) return fail(409, "review_again");
    if (pending) return fail(409, "approval_pending");
    function destination(): Destination | undefined {
      const record = deps.store.bot(bot);
      if (!record || !allowed() || deps.busy(bot, thread) || deps.refusal(bot, thread)) return;
      const writer = deps.writer(auth, record, thread);
      if (!writer || "code" in writer) return;
      const selected = instance(writer.selection.instanceId);
      if (selected) return { instance: selected, writer };
    }
    let phase = "messages_access";
    const abort = new AbortController();
    const cancel = () => abort.abort();
    const vi = /^vi(?:[-,;]|$)/i.test(req.headers["accept-language"] ?? "");
    try {
      if (input.action === "link" || input.action === "verify") {
        if (texting.occupied() || hosted.occupied()) return fail(409, "already_active");
        scope = offer = preview = undefined;
        if (input.action === "link") {
          if (input.sendCode) {
            while (sends.length && sends[0]! <= Date.now() - 3_600_000) sends.shift();
            const last = sends.at(-1);
            if ((last !== undefined && Date.now() - last < 60_000) || sends.length >= 5) return fail(429, "wait");
          }
          const challenge = links.begin(bot, thread, input.address, input.destination, input.sendCode);
          if (!challenge) return fail(400, "invalid_link");
          if (!input.sendCode) return json(res, 200, challenge);
          const item = links.outbound(challenge);
          if (!item) { links.cancel(bot); return fail(409, "first_contact"); }
          if (res.destroyed) { links.cancel(bot); return; }
          pending = { bot, abort };
          res.once("close", cancel);
          phase = "automation";
          const confirm = vi
            ? "Gửi một mã xác minh StartupBot đến địa chỉ iMessage của bạn ở trên? Có thể phát sinh cước tin nhắn và dữ liệu."
            : "Send one StartupBot verification code to your own iMessage address shown above? Message and data rates may apply.";
          const account = await messages.authorize(item, confirm, vi ? "Gửi mã" : "Send code", abort.signal);
          if (!account || abort.signal.aborted || !allowed() || challenge.expires <= Date.now()) {
            links.cancel(bot);
            return fail(409, "cancelled");
          }
          if (!links.dispatch(challenge, account)) { links.cancel(bot); return fail(409, "first_contact"); }
          phase = "uncertain";
          sends.push(Date.now());
          try {
            const reminder = vi ? "5 phút. Vui lòng giữ kín mã này." : "5 min. Do not share this code.";
            await messages.send(item, account, "StartupBot · " + challenge.code + " · " + reminder, abort.signal);
          } catch {
            links.cancel(bot);
            return fail(502, "uncertain");
          }
          const { id, address, destination, expires } = challenge;
          return json(res, 200, { id, address, destination, expires });
        }
        const key = links.verify(bot, thread, input.id, input.code);
        return key ? json(res, 200, { ...state(), key }) : fail(409, "not_linked");
      }
      if (input.action === "first") {
        if (res.destroyed || texting.occupied() || hosted.occupied()) return fail(409, "already_active");
        pending = { bot, abort };
        scope = offer = preview = undefined;
        res.once("close", cancel);
        phase = "automation";
        const { from, to, text } = input;
        const result = await first({ from, to, text }, vi, abort.signal, allowed);
        if (result === "cancelled" || result === "submitted") return json(res, 200, { result });
        return fail(502, "uncertain");
      }
      if (input.action === "review") {
        scope = offer = preview = undefined;
        const cursor = inbox.watermark();
        const targets = inbox.recent();
        scope = { targets, bot, thread, expires: Date.now() + 300_000, cursor };
        const dest = destination();
        const review: IMessageReview = { chats: targets.map(t => t.chat) };
        if (dest) {
          offer = { token: randomUUID(), instance: dest.instance, provider: providerLabel(dest.instance), selection: { ...dest.writer.selection } };
          review.offer = { token: offer.token, provider: offer.provider, model: offer.selection.model };
        }
        return json(res, 200, review);
      }
      const current = scope;
      const item = current?.targets.find(t => t.chat.key === input.key);
      const valid = () => allowed() && !abort.signal.aborted && current === scope && current && current.expires > Date.now();
      if (!item || current?.bot !== bot || current.thread !== thread || !valid()) return fail(409, "review_again");
      phase = "review_again";
      if (input.action === "history") return json(res, 200, { lines: inbox.history(item) });
      if (texting.occupied() || hosted.occupied()) return fail(409, "already_active");
      const target = inbox.verify(item);
      if (input.action === "preview") {
        const result: IMessagePreview = { token: randomUUID(), chat: target.chat, text: input.text };
        preview = { ...result, expires: Date.now() + 120_000 };
        return json(res, 200, result);
      }
      if (res.destroyed) return;
      pending = { bot, abort };
      res.once("close", cancel);
      if (input.action === "send") {
        const prior = preview;
        preview = undefined;
        if (!prior || prior.token !== input.token || prior.chat.key !== input.key || prior.text !== input.text || prior.expires <= Date.now())
          return fail(409, "review_again");
        phase = "automation";
        const account = await messages.authorize(target, prior.text, vi ? "Gửi" : "Send", abort.signal);
        if (!account) return json(res, 200, { result: "cancelled" });
        if (!valid() || prior.expires <= Date.now()) return fail(409, "review_again");
        inbox.verify(target);
        phase = "uncertain";
        await messages.send(target, account, prior.text, abort.signal);
        return json(res, 200, { result: "submitted" });
      }
      const link = links.binding(bot, target);
      if (!link) return fail(409, "not_linked");
      if (target.chat.group && !input.groupConsent) return fail(400, "group_consent_required");
      const selected = offer;
      offer = preview = undefined;
      if (!selected || selected.token !== input.token) return fail(409, "review_again");
      const { selection, provider } = selected;
      const get = () => {
        const latest = destination();
        if (latest && latest.instance === selected.instance && providerLabel(latest.instance) === provider &&
            sameModelSelection(latest.writer.selection, selection)) return latest.writer;
      };
      if (!get()) return fail(409, "review_again");
      const audience = target.chat.group ? "New messages starting with @StartupBot from any listed member" : "New incoming texts";
      const prompt = vi ? (target.chat.group ? "Tin nhắn mới mở đầu bằng @StartupBot từ người trong nhóm" : "Tin nhắn mới từ người gửi") +
        " và tối đa ba lượt trao đổi gần nhất sẽ được gửi đến " + provider + " / " + selection.model +
        ". Mọi người trong cuộc trò chuyện đều thấy câu trả lời. Có thể phát sinh phí AI. Giới hạn " + IMESSAGE_TURNS +
        " lượt hoặc " + IMESSAGE_MINUTES + " phút. Nhắn STOP để dừng. Chỉ dùng tài khoản dành riêng cho bot." :
        audience + " and up to three recent exchanges will go to " + provider + " / " + selection.model +
        ". Automatic replies will be visible to everyone listed above. Model charges may apply. Limit " +
        IMESSAGE_TURNS + " replies or " + IMESSAGE_MINUTES + " min. Text STOP to end replies. Only enable on a dedicated bot account.";
      phase = "automation";
      const account = await messages.authorize({ ...target, account: link.account }, prompt, vi ? "Cho phép trả lời" : "Allow replies", abort.signal);
      if (!account) return json(res, 200, { result: "cancelled" });
      if (!valid() || (link.account && link.account !== account)) return fail(409, "review_again");
      phase = "review_again";
      texting.start(target, account, {
        bot, destination: link.destination, model: selection.model, provider, valid: () => links.binding(bot, target) === link && Boolean(get()),
        async reply(prompt, signal, guard) {
          const writer = get();
          if (!writer) throw new Error("changed");
          return writer.generateText(prompt, { signal, timeoutMs: 65_000, started: guard, beforeRequest: guard });
        },
      }, current.cursor);
      return json(res, 200, state());
    } catch (error) {
      if (input.action === "first" && error instanceof Error && error.message === "mac_route_existing") phase = "existing";
      if (input.action === "link") links.cancel(bot);
      if (!res.destroyed) return fail(phase === "review_again" ? 409 : 502, phase);
    } finally {
      res.off("close", cancel);
      if (pending?.abort === abort) pending = undefined;
    }
  };
}
