// Modified for StartupBot.
// The person's mailboxes with their passwords, sealed under a key of their own (a 0600 file beside the store), so they
// rest encrypted on a desktop and on a Cloud home alike. No route, card, bot or log ever gets a password back; the box
// hides the data folder, so no bot's shell can open these files.
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import { AGENTMAIL_CONSENT } from "../../shared/email.ts";
import { TEXTING_TERMS } from "../../shared/imessage.ts";
import { writeFileAtomic } from "../atomic.ts";
import { decryptBrowserState, encryptBrowserState } from "../browser-sites.ts";

export const EMAIL_FILE = "email.json.enc";
export const EMAIL_KEY_FILE = "email-key";
export const MAX_EMAIL_ACCOUNTS = 10;
export const BOT_MAIL_HOUR_MS = 3_600_000;
const BOT_MAIL_RUN_LIMIT = 20;

const serverSchema = z.object({ host: z.string().min(1).max(253), port: z.number().int().min(1).max(65_535), secure: z.boolean() });
const accountSchema = z.object({
  address: z.string().min(3).max(320),
  username: z.string().min(1).max(320),
  password: z.string().min(1).max(4_096),
  imap: serverSchema,
  smtp: serverSchema.optional(),
  /** The outgoing server's own sign-in, when it isn't the incoming one's. */
  smtpUsername: z.string().min(1).max(320).optional(),
  smtpPassword: z.string().min(1).max(4_096).optional(),
  connectedAt: z.number(),
  problem: z.string().max(400).optional(),
  /** Why sending doesn't work, from the last check or send; sends wait for the person while it is set. */
  sendingProblem: z.string().max(400).optional(),
  /** While sending doesn't work: the outgoing server that reason is about. */
  smtpTried: serverSchema.optional(),
});
const fileSchema = z.object({
  version: z.literal(1),
  accounts: z.array(accountSchema).max(MAX_EMAIL_ACCOUNTS),
  restoreId: z.uuid().optional(),
  disconnected: z.array(z.string().min(1)).optional(),
  disconnectRevisions: z.array(z.object({ botId: z.string().min(1), id: z.uuid() })).optional(),
  dedicated: z.array(z.object({ botId: z.string().min(1), id: z.uuid().optional(), acceptedTerms: z.string().max(100).optional(), account: accountSchema })).max(MAX_EMAIL_ACCOUNTS).optional(),
  mailRuns: z.array(z.object({ botId: z.string(), id: z.uuid(), at: z.number() })).optional(),
  agentMail: z.array(z.object({
    botId: z.string().min(1), id: z.uuid(), domain: z.string().max(253), address: z.string().max(254),
    accepted: z.string().max(100), acceptedTerms: z.string().max(100), acceptedAt: z.number(),
  })).max(MAX_EMAIL_ACCOUNTS).optional(),
});

export type EmailServer = z.infer<typeof serverSchema>;
/** One mailbox with its password. Server-only. */
export type EmailAccount = z.infer<typeof accountSchema>;
type StoreFile = z.infer<typeof fileSchema>;

const EMPTY: StoreFile = { version: 1, accounts: [] };
const restoredRoster = z.object({ id: z.uuid(), bots: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)) });

function disconnections(data: StoreFile, changed: readonly string[], disconnect: boolean) {
  const bots = new Set(data.disconnected);
  const ids = new Map(data.disconnectRevisions?.map(({ botId, id }) => [botId, id]));
  for (const botId of changed) {
    if (disconnect) bots.add(botId);
    else bots.delete(botId);
    ids.delete(botId);
  }
  const disconnected = [...bots];
  return { disconnected, disconnectRevisions: disconnected.map(botId => ({ botId, id: ids.get(botId) ?? randomUUID() })) };
}

// An imported bot ID does not prove ownership of any destination mailbox, even a dedicated one with the same ID.
function afterRestore(file: string, data: StoreFile): StoreFile {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return data;
  if (!stat.isFile()) throw new Error("Cannot verify mailbox permissions after restore.");
  const restored = restoredRoster.parse(JSON.parse(readFileSync(file, "utf8")));
  if (restored.id === data.restoreId) return data;
  return { ...data, restoreId: restored.id, ...disconnections(data, restored.bots, true) };
}

/** A mailbox as this store keeps it, from anywhere else (one moved from the person's own computer); null if not. */
export function parseEmailAccount(value: unknown): EmailAccount | null {
  const parsed = accountSchema.safeParse(value);
  return parsed.success ? withoutReadOnlyProblem(parsed.data) : null;
}

/** "Reading works. …" as the problem of a mailbox with no outgoing server is a sending problem, which isn't kept there. */
function withoutReadOnlyProblem(account: EmailAccount): EmailAccount {
  if (account.smtp || !account.problem?.startsWith("Reading works.")) return account;
  const { problem: _problem, ...rest } = account;
  return rest;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function mailboxLogins(account: EmailAccount) {
  const logins = [{ host: account.imap.host, user: account.username }];
  const outgoing = account.smtp ?? account.smtpTried;
  if (outgoing) logins.push({ host: outgoing.host, user: account.smtpUsername ?? account.username });
  return logins;
}

// An alias and an alternate port can open the very same inbox or sending identity.
function overlaps(a: EmailAccount, other: EmailAccount | string): boolean {
  const logins = mailboxLogins(a);
  const addresses = [a.address, ...logins.map(login => login.user).filter(user => user.includes("@"))];
  if (typeof other === "string") return addresses.some(address => same(address, other));
  const incoming = mailboxLogins(other);
  return addresses.some(address => same(address, other.address) || incoming.some(login => same(address, login.user))) ||
    logins.some(one => incoming.some(two => {
      if (!same(one.host.replace(/\.$/, ""), two.host.replace(/\.$/, ""))) return false;
      if (one.user.includes("@") && two.user.includes("@")) return same(one.user, two.user);
      return same(one.user.split("@")[0]!, two.user.split("@")[0]!);
    }));
}

export const BOT_MAIL_DELIVERY_PREFIX = "bot-mail/";

export class EmailStore {
  private readonly file: string;
  private readonly keyFile: string;
  private readonly restoreFile: string;
  private cache: StoreFile | null = null;
  private maskRevision = 0;
  redactionRevision(): number { this.read(); return this.maskRevision; }
  private unreadableWarned = false;

  constructor(dataDir: string) {
    this.file = join(dataDir, EMAIL_FILE);
    this.keyFile = join(dataDir, EMAIL_KEY_FILE);
    this.restoreFile = join(dataDir, "email-restored.json");
  }

  private key(create: boolean): string | null {
    try {
      const existing = readFileSync(this.keyFile, "utf8").trim();
      if (/^[0-9a-f]{64}$/u.test(existing)) return existing;
    } catch {}
    if (!create) return null;
    const key = randomBytes(32).toString("hex");
    mkdirSync(join(this.keyFile, ".."), { recursive: true });
    writeFileAtomic(this.keyFile, `${key}\n`, { mode: 0o600 });
    return key;
  }

  private read(): StoreFile {
    if (this.cache) return this.cache;
    let data = EMPTY;
    try {
      const stat = lstatSync(this.file, { throwIfNoEntry: false });
      if (stat) {
        const key = this.key(false);
        if (!stat.isFile() || !key) throw new Error("unavailable");
        const parsed = fileSchema.parse(JSON.parse(decryptBrowserState(readFileSync(this.file), key)));
        data = { ...parsed, accounts: parsed.accounts.map(withoutReadOnlyProblem), ...disconnections(parsed, [], false) };
      }
      this.cache = afterRestore(this.restoreFile, data);
    } catch {
      // Reconnecting to a blank store would discard the saved bots' mailbox restrictions.
      console.warn("Email: restore the original mailbox store, key and permissions, then restart.");
      this.unreadableWarned = true;
      this.cache = EMPTY;
    }
    this.maskRevision++;
    return this.cache;
  }

  readable(): boolean { this.read(); return !this.unreadableWarned; }

  private write(changes: Partial<StoreFile>): void {
    if (!this.readable()) throw new Error("Mailbox permissions are unavailable.");
    const next = { ...this.read(), ...changes };
    const parsed = fileSchema.parse({ ...next, mailRuns: next.mailRuns?.filter(run => run.at > Date.now() - BOT_MAIL_HOUR_MS) });
    const key = this.key(!lstatSync(this.file, { throwIfNoEntry: false }));
    if (!key) throw new Error("Mailbox credentials are unavailable.");
    mkdirSync(join(this.file, ".."), { recursive: true });
    writeFileAtomic(this.file, encryptBrowserState(JSON.stringify(parsed), key), { mode: 0o600 });
    this.cache = parsed;
    this.maskRevision++;
  }

  list(): readonly EmailAccount[] {
    return this.read().accounts;
  }

  get(address: string): EmailAccount | null {
    return this.list().find((account) => same(account.address, address)) ?? null;
  }

  hasDedicated(): boolean { return Boolean(this.read().dedicated?.some(entry => !this.disconnected(entry.botId))); }

  private activeAssignment(botId: string) {
    if (this.disconnected(botId)) return;
    return this.read().dedicated?.find(item => item.botId === botId);
  }

  dedicated(botId: string): EmailAccount | undefined {
    return this.activeAssignment(botId)?.account;
  }

  assignmentId(botId: string): string | undefined {
    const entry = this.activeAssignment(botId);
    return entry && (entry.id ?? String(entry.account.connectedAt));
  }

  disconnected(botId: string): boolean { return !this.readable() || this.read().disconnected?.includes(botId) === true; }

  disconnectedRevision(botId: string): string | undefined {
    return this.read().disconnectRevisions?.find(entry => entry.botId === botId)?.id;
  }

  setupGuard(botId: string, current: () => boolean): () => boolean {
    const revision = this.disconnectedRevision(botId);
    return () => current() && this.readable() && this.disconnectedRevision(botId) === revision;
  }

  canUseShared(botId: string): boolean { return !this.disconnected(botId) && !this.dedicated(botId); }

  quarantine(botId: string): void {
    this.write(disconnections(this.read(), [botId], true));
  }

  private managedClaim(botId: string) { return this.read().agentMail?.find(entry => entry.botId === botId); }

  managed(botId: string) {
    const claim = this.managedClaim(botId);
    return claim && { id: claim.id, domain: claim.domain };
  }

  managedConnected(botId: string): boolean {
    const claim = this.managedClaim(botId);
    return Boolean(claim && this.dedicated(botId)?.address === claim.address);
  }

  private hasRoomFor(botId: string): boolean {
    const { dedicated, agentMail } = this.read();
    const bots = new Set([...(dedicated ?? []), ...(agentMail ?? [])].map(entry => entry.botId));
    return bots.has(botId) || bots.size < MAX_EMAIL_ACCOUNTS;
  }

  canClaimManaged(botId: string): boolean {
    return this.readable() && !this.dedicated(botId) && this.hasRoomFor(botId);
  }

  // Save the provider's idempotency identity before making the first remote request.
  reserveManaged(botId: string, domain: string, accept: typeof TEXTING_TERMS, consent: typeof AGENTMAIL_CONSENT) {
    const data = this.read();
    if (!this.canClaimManaged(botId) || accept !== TEXTING_TERMS || consent !== AGENTMAIL_CONSENT) return;
    const previous = this.managedClaim(botId);
    if (previous && previous.domain !== domain) return;
    const id = previous?.id ?? randomUUID();
    const address = previous?.address ?? "bot-" + id.replaceAll("-", "").slice(0, 20) + "@" + domain;
    if (this.list().some(account => overlaps(account, address)) || this.reserved(address, id, botId)) return;
    const claim = { botId, id, domain, address, accepted: consent, acceptedTerms: accept, acceptedAt: Date.now() };
    this.write({ agentMail: [...(data.agentMail ?? []).filter(entry => entry.botId !== botId), claim],
      ...disconnections(data, [botId], true) });
    return claim;
  }

  forBot(botId: string): readonly EmailAccount[] {
    const own = this.dedicated(botId);
    return own ? [own] : this.disconnected(botId) ? [] : this.list();
  }

  reserved(mailbox: string | EmailAccount, managedId?: string, reconnectingBot?: string): boolean {
    if (!this.readable()) return true;
    const { dedicated, agentMail } = this.read();
    // A quarantined account remains reserved until its owner explicitly reconnects or chooses shared mail.
    const reconnect = reconnectingBot && this.disconnected(reconnectingBot) ? reconnectingBot : undefined;
    return Boolean(dedicated?.some(entry => entry.botId !== reconnect && overlaps(entry.account, mailbox)) || agentMail?.some(entry =>
      entry.id !== managedId && (typeof mailbox === "string" ? same(mailbox, entry.address) : overlaps(mailbox, entry.address))));
  }

  assign(botId: string, account: EmailAccount, acceptedTerms: typeof TEXTING_TERMS, managedId?: string): boolean {
    const entries = this.read().dedicated ?? [];
    const managed = this.managedClaim(botId);
    if (managedId && (managed?.id !== managedId || managed.address !== account.address)) return false;
    if (acceptedTerms !== TEXTING_TERMS || this.list().some(shared => overlaps(shared, account)) || this.reserved(account, managedId, botId) || this.dedicated(botId) || !this.hasRoomFor(botId)) return false;
    this.write({ dedicated: [...entries.filter(entry => entry.botId !== botId), { botId, id: randomUUID(), acceptedTerms, account }],
      ...disconnections(this.read(), [botId], false) });
    return true;
  }

  forget(botId: string, action: "disconnect" | "shared" | "delete" = "delete"): void {
    if (!this.readable()) return;
    const data = this.read();
    if (action !== "disconnect" && !this.dedicated(botId) && !this.disconnected(botId) && !this.managed(botId) && !(action === "delete" && data.mailRuns?.some(run => run.botId === botId))) return;
    this.write({ dedicated: data.dedicated?.filter(entry => entry.botId !== botId), ...disconnections(data, [botId], action === "disconnect"),
      ...(action === "delete" && { mailRuns: data.mailRuns?.filter(run => run.botId !== botId), agentMail: data.agentMail?.filter(entry => entry.botId !== botId) }) });
  }

  canStartMailRun(botId: string): boolean {
    return this.readable() && (this.read().mailRuns ?? []).filter(run => run.botId === botId && run.at > Date.now() - BOT_MAIL_HOUR_MS).length < BOT_MAIL_RUN_LIMIT;
  }

  // Claim before enqueue: restarting, reconnecting, or losing the acknowledgment cannot reset this bot's hourly budget.
  claimMailRun(botId: string): string | undefined {
    if (!this.canStartMailRun(botId)) return;
    const id = randomUUID();
    this.write({ mailRuns: [...(this.read().mailRuns ?? []), { botId, id, at: Date.now() }] });
    return id;
  }

  releaseMailRun(id: string): void {
    if (!this.readable()) return;
    this.write({ mailRuns: this.read().mailRuns?.filter(run => run.id !== id) });
  }

  private updateStatus(account: EmailAccount) {
    if (this.get(account.address)) return this.put(account);
    this.write({ dedicated: this.read().dedicated?.map(entry =>
      same(entry.account.address, account.address) ? { ...entry, account } : entry) });
  }

  private current(address: string) {
    return this.get(address) ?? this.read().dedicated?.find(entry => same(entry.account.address, address))?.account;
  }

  /** Adds a mailbox, or replaces the one at that address. */
  put(account: EmailAccount): boolean {
    const kept = this.list().filter(other => !same(other.address, account.address));
    if (this.reserved(account) || kept.length >= MAX_EMAIL_ACCOUNTS) return false;
    this.write({ accounts: [...kept, account] });
    return true;
  }

  remove(address: string): boolean {
    const kept = this.list().filter((account) => !same(account.address, address));
    if (kept.length === this.list().length) return false;
    if (kept.length || this.read().restoreId || this.read().dedicated?.length || this.read().disconnected?.length || this.read().mailRuns?.length || this.read().agentMail?.length) this.write({ accounts: kept });
    else { this.cache = EMPTY; this.maskRevision++; rmSync(this.file, { force: true }); }
    return true;
  }

  /** Says the password stopped working, only while it is still the one that failed. */
  markProblem(account: EmailAccount, problem: string | undefined): void {
    const current = this.current(account.address);
    if (!current || !isDeepStrictEqual(current, account) || current.problem === problem) return;
    const { problem: _problem, ...rest } = current;
    this.updateStatus({ ...rest, ...(problem ? { problem } : {}) });
  }

  /** Says sending stopped working, only while the outgoing server and its password are still the ones that failed. */
  markSendingProblem(failed: EmailAccount, problem: string): void {
    const current = this.current(failed.address);
    if (!current || !isDeepStrictEqual(current, failed) || current.sendingProblem === problem) return;
    this.updateStatus({ ...current, sendingProblem: problem });
  }

  /** The passwords, for secret redaction. */
  secretValues(): string[] {
    return [...this.list(), ...(this.read().dedicated ?? []).map(entry => entry.account)].flatMap((account) => (account.smtpPassword ? [account.password, account.smtpPassword] : [account.password]));
  }
}
