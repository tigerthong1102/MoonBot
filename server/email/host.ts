// Modified for StartupBot.
import { INTERNAL_DELIVERY_ONLY } from "../routine-delivery-access.ts";
// What server/index.ts needs from the Email connector, in one object so the host file gains next to nothing: the per-turn
// mount, the prompt part, the internal MCP handler (per-bot verdict, decision rows, what a read marks) and the Cloud health
// merge. The tools run here, in the server: the box gets a turn's capability, never the password or a way to a mail server.
import type { RoutineEmailDeliveries } from "../routine-email-deliveries.ts";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { EMAIL_MCP_SERVER, EMAIL_READ_TOOL_NAMES, EMAIL_SLUG, type EmailToolName } from "../../shared/email.ts";
import { connectorAccessDecision, describeConnectorScopes, type ConnectorScopes } from "../../shared/connector-scopes.ts";
import type { ConnectorToolGrant } from "../../shared/wire.ts";
import { connectorRefusalText, connectorScopeRefusalText, evaluateConnectorTools } from "../connector-verdict.ts";
import { appendDecision } from "../decision-log.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import { boxUploadsDir } from "../bot-box/plan.ts";
import { harnessMcpTokenEnv } from "../harness-mcp-token.ts";
import { AGENTS_NODE_FLAG, SPAWNED_PROXIES } from "../proxy-paths.ts";
import { EmailError, LASTING_SENDING_FAULTS, LIST_MAX, listMailboxes, MAX_FILE_ATTACHMENT_BYTES, listMessages, moveMessages, readMessage, saveDraft, searchMessages, sendMessage, SendingError, type FileAttachment } from "./client.ts";
import { EMAIL_CANT_SEND_PROMPT, EMAIL_CANT_SEND_TEXT, EMAIL_INSTRUCTIONS, EMAIL_NOT_CONNECTED_TEXT, EMAIL_NOT_SENT_TEXT, EMAIL_PROMPT, EMAIL_TO_CONNECT_PROMPT } from "./instructions.ts";
import { sendingProblem, type EmailService } from "./service.ts";
import { BOT_MAIL_DELIVERY_PREFIX, type EmailAccount } from "./store.ts";
import { EMAIL_TOOLS, emailError, emailText, emailToolCallProblem, isEmailToolName, type EmailTool, type EmailToolResult } from "./tools.ts";
import { serverTurnedOff } from "../drivers/agents-tool-groups.ts";

export const EMAIL_INTERNAL_MCP_PATH = "/api/internal/email/mcp";

export interface EmailBot {
  id: string;
  name: string;
  threadId?: string;
  color?: string;
  composio?: boolean;
  connectorTools?: Record<string, ConnectorToolGrant>;
  connectorScopes?: ConnectorScopes;
  toolsOff?: readonly string[];
}

export interface EmailHostDeps {
  service: EmailService;
  internalDelivery?(turn: { botId: string; threadId: string }): boolean;
  reportRun?(threadId: string): { id: string; deliveryId?: string; deliveries: RoutineEmailDeliveries } | null;
  dataDir: string;
  bot(id: string): EmailBot | undefined | null;
  inRoom(threadId: string): boolean;
  appendMessage(threadId: string, message: Record<string, unknown>): void;
  markOutside(threadId: string): void;
  /** An organisation's policy can keep this app off. */
  appAllowed?(): boolean;
  dedicatedAllowed?(): boolean;
  /** Calls back on what the store changes. */
  onChange?(listener: (change: { type: string; threadId?: string; botId?: string }) => void): unknown;
  /** Test seams. */
  run?: Partial<{ listMailboxes: typeof listMailboxes; listMessages: typeof listMessages; searchMessages: typeof searchMessages; readMessage: typeof readMessage; sendMessage: typeof sendMessage; saveDraft: typeof saveDraft; moveMessages: typeof moveMessages }>;
}

/** Reads one of the calling bot's own files for an attachment, by attach_file's rule (server/bot-attachment.ts readBotFile). */
export type EmailFileReader = (path: string) => Promise<{ name: string; mime: string; content: Buffer }>;

/** Whether this bot gets the Email tools at all: off with connected apps off, or with a scope or grant record that leaves it out. */
export function emailAllowedFor(bot: Pick<EmailBot, "composio" | "connectorScopes" | "connectorTools">): boolean {
  if (bot.composio === false) return false;
  if (bot.connectorScopes && !Object.hasOwn(bot.connectorScopes.apps, EMAIL_SLUG)) return false;
  if (bot.connectorTools !== undefined && !Object.hasOwn(bot.connectorTools, EMAIL_SLUG)) return false;
  return true;
}

const action = (name: string) => { const words = name.replace(/^EMAIL_/u, "").replace(/_+/gu, " ").toLowerCase(); return words ? words[0]!.toUpperCase() + words.slice(1) : name; };

type Verdict = { ok: true; rule: string } | { ok: false; text: string; rule: string };

export function emailAccess(bot: EmailBot, name: string): Verdict {
  if (!emailAllowedFor(bot)) return { ok: false, rule: `scope:${EMAIL_SLUG}:app`, text: connectorScopeRefusalText({ kind: "tools", invoked: name, names: [name] }, "app", bot.name, "Email", action(name)) };
  const verdict = evaluateConnectorTools([name], bot.connectorTools, [EMAIL_SLUG]);
  if (!verdict.allowed) return { ok: false, rule: `connectorTools.${EMAIL_SLUG}`, text: connectorRefusalText(verdict.denials) };
  const access = connectorAccessDecision(bot.connectorScopes, [{ slug: name }], [EMAIL_SLUG]);
  if (!access.ok) return { ok: false, rule: `scope:${EMAIL_SLUG}:${access.reason}`, text: connectorScopeRefusalText({ kind: "tools", invoked: name, names: [name] }, access.reason, bot.name, "Email", action(name)) };
  return { ok: true, rule: verdict.legacy ? `scope:${EMAIL_SLUG}` : verdict.rule };
}

export function createEmailHost(deps: EmailHostDeps) {
  const { service } = deps;
  // A message's saved attachments go with the conversation, or the bot, that asked for them.
  deps.onChange?.((change) => {
    const root = join(deps.dataDir, "box-uploads");
    const gone = (path: string) => { try { rmSync(path, { recursive: true, force: true }); } catch (error) { console.warn("Email: a saved attachment could not be removed:", error); } };
    const id = (value: string | undefined): value is string => typeof value === "string" && /^[\w-]{1,128}$/u.test(value);
    if (change.type === "bot.deleted" && id(change.botId)) { service.store.forget(change.botId); gone(join(root, change.botId)); }
    if (change.type === "thread.deleted" && id(change.threadId)) {
      let bots: string[] = [];
      try { bots = readdirSync(root); } catch {}
      for (const bot of bots) gone(join(root, bot, change.threadId));
    }
  });
  const run = { listMailboxes, listMessages, readMessage, searchMessages, sendMessage, saveDraft, moveMessages, ...deps.run };
  const allowedHere = () => deps.appAllowed?.() ?? true;
  const dedicatedAllowed = () => deps.dedicatedAllowed?.() === true;
  const visible = (botId: string) => !service.store.disconnected(botId) && (!service.store.dedicated(botId) || dedicatedAllowed());
  const shown = (bot: EmailBot) => emailAllowedFor(bot) && !serverTurnedOff(bot.toolsOff, "email");
  function sameAssignment(botId: string, origin?: string) {
    if (!origin?.startsWith(BOT_MAIL_DELIVERY_PREFIX)) return true;
    const assignment = service.store.assignmentId(botId);
    return Boolean(assignment && origin.startsWith(BOT_MAIL_DELIVERY_PREFIX + assignment + "/"));
  }
  const canUseShared = (bot: EmailBot) => allowedHere() && service.status().state !== "unavailable" && shown(bot) && emailAccess(bot, "EMAIL_READ_MESSAGE").ok;
  const originFor = (threadId?: string) => threadId ? deps.reportRun?.(threadId)?.deliveryId : undefined;
  const mounts = (bot: EmailBot, threadId = bot.threadId) => allowedHere() && visible(bot.id) && service.mounted(bot.id) &&
    shown(bot) && sameAssignment(bot.id, originFor(threadId));
  const repairAddress = (account: EmailAccount) => `Ask the person to reconnect ${account.address} under Settings → Your account, then Texting → Email.`;

  function account(botId: string, address: unknown): EmailAccount | EmailToolResult {
    const accounts = service.store.forBot(botId);
    if (!accounts.length) return emailError(EMAIL_NOT_CONNECTED_TEXT);
    if (typeof address === "string" && address) return accounts.find(item => item.address.toLowerCase() === address.toLowerCase()) ?? emailError(`No mailbox ${address} is connected. Connected: ${accounts.map((one) => one.address).join(", ")}.`);
    if (accounts.length > 1) return emailError(`Say which mailbox with account: ${accounts.map((one) => one.address).join(", ")}.`);
    return accounts[0]!;
  }

  async function files(paths: unknown, openFile: EmailFileReader | undefined): Promise<{ files?: FileAttachment[] }> {
    if (!Array.isArray(paths) || !paths.length) return {};
    if (!openFile) throw new EmailError("refused", "Files can't be attached from here.");
    const files: FileAttachment[] = [];
    let total = 0;
    for (const path of paths as string[]) {
      let file: Awaited<ReturnType<EmailFileReader>>;
      try { file = await openFile(path); }
      catch (error) { throw new EmailError("not-found", `${path} could not be attached: ${(error as Error).message}. Attach only files from your working folder or this chat, as with attach_file.`); }
      // Stops reading at the cap rather than holding every file first.
      total += file.content.length;
      if (total > MAX_FILE_ATTACHMENT_BYTES) throw new EmailError("too-big", `The files come to more than ${MAX_FILE_ATTACHMENT_BYTES / 1024 ** 2} MB together, so nothing was attached.`);
      files.push({ filename: file.name, contentType: file.mime, content: file.content });
    }
    return { files };
  }

  async function call(name: EmailToolName, args: Record<string, any>, mailbox: EmailAccount, capability: { botId: string; threadId: string }, assertActive: () => void, openFile?: EmailFileReader, arrivalValidity?: string): Promise<{ result: EmailToolResult; activity?: string }> {
    const guard: typeof service.guard = async server => {
      assertActive();
      const address = await service.guard(server);
      assertActive();
      return address;
    };
    const box = typeof args.mailbox === "string" && args.mailbox ? args.mailbox : "INBOX";
    const inbox = box.toUpperCase() === "INBOX" && arrivalValidity ? { inboxValidity: arrivalValidity } : {};
    const limit = Math.min(args.limit ?? 20, LIST_MAX);
    const from = mailbox.address;
    switch (name) {
      case "EMAIL_LIST_MAILBOXES": return { result: emailText({ account: from, mailboxes: await run.listMailboxes(mailbox, guard) }) };
      case "EMAIL_LIST_MESSAGES": return { result: emailText({ account: from, mailbox: box, ...await run.listMessages(mailbox, guard, { mailbox: box, limit, ...(args.before_uid ? { beforeUid: args.before_uid } : {}) }) }) };
      case "EMAIL_SEARCH_MESSAGES": return { result: emailText({ account: from, mailbox: box, ...await run.searchMessages(mailbox, guard, { mailbox: box, limit, ...pick(args, ["text", "from", "to", "subject", "since", "before", "unread"]) }) }) };
      case "EMAIL_READ_MESSAGE": return { result: emailText({ account: from, mailbox: box, ...await run.readMessage(mailbox, guard, { mailbox: box, uid: args.uid, ...inbox, ...(args.save_attachments === true ? { saveTo: boxUploadsDir(deps.dataDir, capability.botId, capability.threadId) } : {}) }, assertActive) }) };
      case "EMAIL_SEND_MESSAGE": {
        const report = args.report_delivery ? deps.reportRun?.(capability.threadId) : null;
        if (args.report_delivery && !report) return { result: emailError("A report receipt requires an active automation run.") };
        let threading = {};
        if (args.reply_to_uid) {
          const original = await run.readMessage(mailbox, guard, { mailbox: box, uid: args.reply_to_uid, ...inbox }, assertActive);
          // RFC 5322 section 3.6.4: keep the parent's ancestors, then append its own ID.
          const ancestors = original.references ?? (original.inReplyTo && /^<[^<>\s]+>$/u.test(original.inReplyTo) ? [original.inReplyTo] : []);
          const references = [...ancestors, ...(original.messageId ? [original.messageId] : [])];
          threading = { ...(original.messageId ? { inReplyTo: original.messageId } : {}), ...(references.length ? { references: references.join(" ") } : {}) };
        }
        assertActive();
        const attached = await files(args.attachments, openFile);
        assertActive();
        const send = () => run.sendMessage(mailbox, guard, { to: args.to, subject: args.subject, text: args.text, ...pick(args, ["cc", "bcc", "html", "inline_images"]), ...attached, ...threading }, assertActive);
        if (!report) return { result: emailText({ account: from, ...await send() }) };
        let lastingFailure: SendingError | undefined;
        const result = await report.deliveries.send(report.id, capability, args.to[0], async () => {
          try { return await send(); }
          catch (error) {
            if (error instanceof SendingError) {
              if (LASTING_SENDING_FAULTS.has(error.fault)) lastingFailure = error;
              if (lastingFailure || error.fault === "rejected") return { messageId: "", accepted: [], rejected: [args.to[0]] };
            }
            throw error;
          }
        });
        if (lastingFailure) throw lastingFailure;
        if (result.receipt.state !== "accepted") return { result: emailError(JSON.stringify({ ...result, instruction: "Reconcile this receipt against the outgoing mailbox before sending anything else." })) };
        return { result: { ...emailText(result), structuredContent: result } };
      }
      case "EMAIL_MOVE_MESSAGES": {
        const moved = await run.moveMessages(mailbox, guard, { mailbox: box, uids: args.uids, ...inbox, ...(args.to ? { to: args.to } : {}), ...(args.role ? { role: args.role } : {}) }, assertActive);
        return {
          result: emailText({ account: from, mailbox: box, ...moved }),
          ...(moved.moved.length ? { activity: serverLine(conversationLanguage(capability.threadId), "server.email.moved", { address: from, count: moved.moved.length, mailbox: moved.to }) } : {}),
        };
      }
      case "EMAIL_SAVE_DRAFT": {
        const attached = await files(args.attachments, openFile);
        assertActive();
        return { result: emailText({ account: from, ...await run.saveDraft(mailbox, guard, { subject: args.subject, text: args.text, ...pick(args, ["to", "cc", "bcc", "html", "inline_images", "mailbox"]), ...attached, ...(args.replace_uid ? { replaceUid: args.replace_uid } : {}) }, assertActive) }) };
      }
    }
  }

  return {
    mounts,
    canUseShared,
    canUse: (bot: EmailBot) => dedicatedAllowed() && canUseShared(bot),
    /** A mailbox is connected here, so a bot can be given the Email tools. */
    available: () => allowedHere() && service.status().state !== "unavailable" && (service.mounted() || (dedicatedAllowed() && service.store.hasDedicated())),
    integration(bot: EmailBot, mint: () => string, harnessUrl: string, threadId = bot.threadId): { command: string; args: string[]; env: Record<string, string> } | null {
      if (!mounts(bot, threadId)) return null;
      return { command: process.execPath, args: [SPAWNED_PROXIES.harnessMcp, EMAIL_MCP_SERVER], env: { ...AGENTS_NODE_FLAG, [harnessMcpTokenEnv("email")]: mint(), OMB_HARNESS_URL: harnessUrl } };
    },
    prompt(bot: EmailBot, threadId = bot.threadId): string {
      if (!allowedHere() || service.status().state === "unavailable" || !shown(bot)) return "";
      if (!visible(bot.id) || !sameAssignment(bot.id, originFor(threadId))) return "";
      if (!service.mounted(bot.id)) return EMAIL_TO_CONNECT_PROMPT;
      const scopes = bot.connectorScopes ? { apps: { [EMAIL_SLUG]: bot.connectorScopes.apps[EMAIL_SLUG]! } } : undefined;
      const grant = bot.connectorTools?.[EMAIL_SLUG];
      const granted = grant && grant.tools !== "*" ? ` Of the email tools, this bot was granted only: ${grant.tools.join(", ")}.` : "";
      const cantSend = service.store.forBot(bot.id).map(one => {
        const problem = sendingProblem(one);
        if (!problem) return "";
        return service.store.dedicated(bot.id) ? ` Sending is unavailable. ${repairAddress(one)}` : EMAIL_CANT_SEND_PROMPT(one.address, problem);
      }).join("");
      return EMAIL_PROMPT(service.store.forBot(bot.id).map((one) => one.address)) + cantSend + granted + describeConnectorScopes(scopes);
    },
    toolListing: () => (service.status().state === "unavailable" ? null : { email: EMAIL_TOOLS.map(({ name, description }) => ({ name, description })) }),

    /** The JSON-RPC entry the harness proxy reaches: tools/list (what this bot may run) and tools/call (validate, verdict, run). */
    /** `readOnly`: only the reading tools, and what any other answers (work from the person's other place, server/bot-link/far-side.ts). */
    /** `openFile`: reads the bot's own files for `attachments`; without it no file can be attached. */
    async handle(body: unknown, capability: { botId: string; threadId: string }, assertActive: () => void, readOnly?: string, openFile?: EmailFileReader): Promise<{ tools: EmailTool[]; instructions: string } | EmailToolResult> {
      const request = (body ?? {}) as { method?: unknown; params?: unknown };
      const origin = originFor(capability.threadId);
      // Re-read the live bot on every call, so a permission change wins over a request authenticated under the old one.
      const verdict = (name: string): Verdict => {
        if (readOnly !== undefined && !(EMAIL_READ_TOOL_NAMES as readonly string[]).includes(name)) return { ok: false, text: readOnly, rule: "read-only" };
        if (name === "EMAIL_SEND_MESSAGE" && deps.internalDelivery?.(capability)) return { ok: false, text: INTERNAL_DELIVERY_ONLY, rule: "routine-internal-delivery" };
        const bot = deps.bot(capability.botId);
        if (!bot) return { ok: false, text: "This bot no longer exists.", rule: "bot" };
        if (!allowedHere() || service.status().state === "unavailable" || !visible(bot.id) || serverTurnedOff(bot.toolsOff, "email")) return { ok: false, text: "Email is disabled for this bot.", rule: "bot" };
        if (!sameAssignment(bot.id, origin)) return { ok: false, text: "The mailbox that started this routine is no longer connected.", rule: "dedicated-mailbox" };
        if (name === "EMAIL_SAVE_DRAFT" && service.store.managedConnected(bot.id)) return { ok: false, text: "AgentMail does not support saving drafts over IMAP.", rule: "mail-provider" };
        return emailAccess(bot, name);
      };
      if (request.method === "tools/list") {
        assertActive();
        return { tools: EMAIL_TOOLS.filter((tool) => verdict(tool.name).ok), instructions: EMAIL_INSTRUCTIONS };
      }
      if (request.method !== "tools/call") throw Object.assign(new Error("unsupported email method"), { status: 400 });
      const params = (request.params && typeof request.params === "object" ? request.params : {}) as { name?: unknown; arguments?: unknown };
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const problem = emailToolCallProblem(params.name, args);
      if (problem || !isEmailToolName(params.name)) return emailError(problem ?? "Unknown Email tool.");
      const name = params.name;
      assertActive();
      const allowed = verdict(name);
      const bot = deps.bot(capability.botId);
      appendDecision(deps.dataDir, { threadId: capability.threadId, botId: capability.botId, ...(bot ? { botName: bot.name } : {}), tool: name, decision: allowed.ok ? "auto-approved" : "auto-denied", source: "connector-scope", rule: allowed.rule });
      if (!allowed.ok) return emailError(allowed.text);
      const mailbox = account(capability.botId, args.account);
      if ("content" in mailbox) return mailbox;
      const assignment = service.store.assignmentId(capability.botId);
      const accessProblem = () => {
        const current = verdict(name);
        if (!current.ok) return current.text;
        if (assignment !== service.store.assignmentId(capability.botId) ||
            !isDeepStrictEqual(service.store.forBot(capability.botId).find(item => item.address === mailbox.address), mailbox))
          return "The connected mailbox changed during this request.";
      };
      const cantSend = name === "EMAIL_SEND_MESSAGE" ? sendingProblem(mailbox) : undefined;
      const sendingFailure = (problem: string) => assignment
        ? `Sending is unavailable. ${problem} ${repairAddress(mailbox)}` : EMAIL_CANT_SEND_TEXT(mailbox.address, problem);
      if (cantSend) return emailError(sendingFailure(cantSend));
      if ((EMAIL_READ_TOOL_NAMES as readonly string[]).includes(name)) deps.markOutside(capability.threadId);
      let outcome: { result: EmailToolResult; activity?: string };
      try {
        const assertAccess = () => {
          assertActive();
          const denial = accessProblem();
          if (denial) throw new EmailError("refused", denial);
        };
        const validity = origin?.startsWith(BOT_MAIL_DELIVERY_PREFIX) ? origin.split("/")[2] : undefined;
        outcome = await call(name, args, mailbox, capability, assertAccess, openFile, validity);
        if ((EMAIL_READ_TOOL_NAMES as readonly string[]).includes(name)) assertAccess();
      } catch (error) {
        const denial = accessProblem();
        if (denial) return emailError(denial);
        if (error instanceof SendingError) {
          if (!LASTING_SENDING_FAULTS.has(error.fault)) return emailError(EMAIL_NOT_SENT_TEXT(error.message));
          service.store.markSendingProblem(mailbox, error.message);
          return emailError(sendingFailure(error.message));
        }
        const failed = error instanceof EmailError ? error : new EmailError("server", "The mail server did not finish this call.");
        if (failed.code !== "password") return emailError(failed.message);
        service.store.markProblem(mailbox, "The mail server stopped accepting this password. Connect it again.");
        return emailError(assignment ? repairAddress(mailbox) : `The mail server stopped accepting the password for ${mailbox.address}. Ask the person to connect it again with request_credential, credential_id email, then end this turn.`);
      }
      const result = outcome.result;
      assertActive();
      if (mailbox.problem && !result.isError) service.store.markProblem(mailbox, undefined);
      const summary = name === "EMAIL_SEND_MESSAGE" && !result.isError && !result.structuredContent?.repeated
        ? serverLine(conversationLanguage(capability.threadId), "server.email.sent", { address: mailbox.address, count: (args.to as string[]).length })
        : outcome.activity;
      if (summary) {
        deps.appendMessage(capability.threadId, {
          role: "bot", kind: "activity", tool: { name: `mcp__${EMAIL_MCP_SERVER}__${name}`, ok: true, summary },
          ...(bot && deps.inRoom(capability.threadId) ? { from: { botId: bot.id, name: bot.name, color: bot.color } } : {}),
        });
      }
      return result;
    },

    /** Merges {email:{connected}} into the Cloud health connectors report, only while a mailbox is saved. */
    health(base: Promise<Record<string, { connected: boolean; pending?: boolean }>> | null) {
      if (!service.mounted()) return base;
      const email = { connected: service.store.list().some((one) => !one.problem) };
      return (base ?? Promise.resolve({})).then((connectors) => ({ ...connectors, email }), () => ({ email }));
    },
  };
}

export type EmailHost = ReturnType<typeof createEmailHost>;

function pick<T extends Record<string, unknown>>(source: T, names: readonly string[]): Record<string, any> {
  return Object.fromEntries(names.filter((name) => source[name] !== undefined).map((name) => [name, source[name]]));
}
