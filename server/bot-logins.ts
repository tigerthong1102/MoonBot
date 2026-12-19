// Modified for StartupBot.
import { createHash } from "node:crypto";

import { browserMatesOf, loginPageCheck, loginPlace, loginSite, loginUsableBy, type LoginBots, type LoginPlace, type LoginSummary } from "../shared/logins.ts";
import type { LinkedSecret } from "../shared/vault.ts";
import type { FillCandidate } from "./login-fill.ts";
import { receiveLoginHandoff, type ConnectionHandoffAnswer, type ConnectionHandoffWhat, type LoginHandoffResult } from "./login-handoff.ts";
import type { VaultReader, VaultStore } from "./vault-store.ts";
import type { OnePasswordLogins } from "./onepassword.ts";
import type { LoginRouteDeps } from "./routes/logins.ts";
import { savedSecretsPrompt } from "./system-prompt.ts";
import { currentLinkedSecret, findLinkedSecret, linkedCandidates, linkedSecretNames, linkedSecrets, linkedSites, readLinkedSecret, type LinkedSecretUse, type VaultProvider } from "./vault/providers.ts";
import type { BitwardenLogins } from "./host/bitwarden-vault.ts";
import type { BitwardenSecrets } from "./host/bitwarden-secrets.ts";

const linkedItemId = (secretId: string, field: string | undefined) => `linked-${createHash("sha256").update(`${secretId}\0${field ?? ""}`).digest("hex").slice(0, 32)}`;

/** What the bot's browser shows while the person answers a sign-in card. */
export interface ObservedPage {
  host: string;
  /** The page's address without its query or fragment, which can carry tokens. */
  page?: string;
  /** It has a password box, shown or not yet, or a username or email box: a sign-in page, or its first step. */
  signIn: boolean;
}

const OBSERVE_PAGE = `JSON.stringify({ href: location.href, signIn: Boolean(document.querySelector('input[type="password"], input[type="email"], input[autocomplete~="username"], input[autocomplete~="email"]')) })`;

/** Null when nothing a login could be filled on is open. */
export async function observeSignInPage(engine: (args: string[]) => Promise<Record<string, unknown> | null>): Promise<ObservedPage | null> {
  let value: unknown;
  try { value = (await engine(["eval", OBSERVE_PAGE]))?.result; } catch { return null; }
  for (let depth = 0; depth < 2 && typeof value === "string"; depth++) {
    try { value = JSON.parse(value); } catch { return null; }
  }
  const page = value as { href?: unknown; signIn?: unknown } | null;
  if (typeof page?.href !== "string") return null;
  const check = loginPageCheck(page.href);
  if (!check.ok) return null;
  const address = new URL(page.href);
  return { host: check.pageHost, page: `${address.origin}${address.pathname}`, signIn: page.signIn === true };
}

/** A sign-in page on another site than the card's, which a login saved from the card fills only once the person, shown
 * that host on the card, confirms it: a page the bot chose must not receive a password saved for the site the card names. */
export function cardSignInElsewhere(cardHost: string, observed: ObservedPage | null): string | null {
  return observed?.signIn && loginSite(observed.host) !== loginSite(cardHost) ? observed.host : null;
}

/** Where a login saved from a sign-in card fills: the card's site, the sign-in page open on that site (else the card's
 * own host), and a sign-in page on another site when the person confirmed it. */
export function cardLoginPlace(cardHost: string, observed: ObservedPage | null, confirmedHost: unknown): LoginPlace {
  const onSite = observed?.signIn && loginSite(observed.host) === loginSite(cardHost) ? observed.host : cardHost;
  const elsewhere = cardSignInElsewhere(cardHost, observed);
  return loginPlace(cardHost, [onSite, ...(elsewhere && confirmedHost === elsewhere ? [elsewhere] : [])]);
}

/** Saved logins and secrets, and a linked password manager's, as each bot may use them. A login kept to some bots is
 * filled only where every bot sharing that browser may use it: a sign-in stays in the browser, so a bot sharing it
 * would be signed in as well. */
export class BotLogins {
  readonly store: VaultStore;
  readonly onePassword: OnePasswordLogins;
  readonly bitwarden: BitwardenLogins | null;
  readonly bitwardenSecrets: BitwardenSecrets | null;
  readonly providers: readonly VaultProvider[];
  private readonly bots: () => ReadonlyArray<{ id: string; browserProfile?: string | null }>;
  /** Masks a linked value in the text of the bots the item is kept to. */
  private readonly hold: (value: string, bots: LoginBots) => void;
  private grantVersion = 0;
  /** Reference-only fields need their original provider reference for subsequent membership checks. */
  private readonly referenced = new Map<string, LinkedSecretUse>();

  constructor(store: VaultStore, onePassword: OnePasswordLogins, bots: () => ReadonlyArray<{ id: string; browserProfile?: string | null }> = () => [],
    hold: (value: string, bots: LoginBots) => void = () => {}, bitwarden: BitwardenLogins | null = null, bitwardenSecrets: BitwardenSecrets | null = null, extra: readonly VaultProvider[] = []) {
    this.store = store;
    this.onePassword = onePassword;
    this.bitwarden = bitwarden;
    this.bitwardenSecrets = bitwardenSecrets;
    this.providers = [onePassword, ...(bitwarden ? [bitwarden] : []), ...(bitwardenSecrets ? [bitwardenSecrets] : []), ...extra];
    this.bots = bots;
    this.hold = hold;
  }

  /** The bot and every other bot that signs in through its browser: who a login saved from its sign-in card is kept
   * to, since a sign-in there reaches all of them. */
  cardBots(botId: string): string[] {
    return [botId, ...browserMatesOf(this.bots(), botId)];
  }

  /** The desktop main process's private ask for one login, for Send to My Cloud, or for a connection a move carries. */
  receiveHandoff(message: unknown, post: (reply: LoginHandoffResult) => boolean, connections?: (what: ConnectionHandoffWhat) => Promise<ConnectionHandoffAnswer>): boolean {
    return receiveLoginHandoff(message, this.store, post, () => this.onePassword.status().error, connections);
  }

  /** Where each login the bot may use fills, with its username. */
  sitesFor(botId: string): Array<LoginPlace & { username: string }> {
    const bots = this.cardBots(botId);
    return [...this.store.sitesFor(bots), ...this.providers.flatMap((provider) => linkedSites(provider, bots))];
  }

  /** Saved logins that can be filled, including ones with no Settings site row. */
  hasAutofillLogins(botId: string): boolean {
    if (this.sitesFor(botId).length > 0) return true;
    return this.providers.some((provider) => provider.hasAutofillLogins?.() === true);
  }

  /** Reads each linked manager's list again if it is older than the manager allows. */
  async fresh(): Promise<void> {
    await Promise.all(this.providers.map((provider) => provider.fresh()));
  }

  /** Secrets are read only when one is filled. */
  async candidates(botId: string, pageHost: string, pageUrl?: string): Promise<FillCandidate[]> {
    await this.fresh();
    const bots = this.cardBots(botId);
    return [
      ...this.store.usableFor(pageHost, bots).map((login): FillCandidate => ({
        id: login.id, site: login.site, hosts: login.hosts, exactHost: login.exactHost, username: login.username, source: login.source,
        bots: login.bots, botId,
        secrets: async () => ({ password: login.password, totp: login.totp ?? null }),
      })),
      ...this.providers.flatMap((provider) => linkedCandidates(provider, pageHost, bots, pageUrl).map((candidate) => ({ ...candidate, botId }))),
    ];
  }

  markUsed(id: string): void {
    this.store.markUsed(id);
    for (const provider of this.providers) provider.markUsed(id);
  }

  linkedSecrets(): LinkedSecret[] {
    return this.providers.flatMap((provider) => linkedSecrets(provider));
  }

  /** The names of the secrets the bot may use in a turn `reader` names, for its prompt: never a value. */
  secretNamesFor(botId: string, reader: VaultReader): Array<{ name: string; refOnly?: true }> {
    const linked = this.providers.flatMap((provider) => linkedSecrets(provider, botId).flatMap((secret) => linkedSecretNames(secret).map(({ name }) => ({ name }))));
    return [...this.store.secretNamesFor(botId, reader), ...linked];
  }

  /** The Vault's sentence in the bot's prompt: the names it may ask for, and that 1Password references work while it may use any. */
  secretsPrompt(botId: string, reader: VaultReader): string {
    const references = this.providers.filter((provider) => provider.resolve && provider.items().some((item) => loginUsableBy(item, botId))).map((provider) => provider.id);
    return savedSecretsPrompt(this.secretNamesFor(botId, reader), references);
  }

  /** A secret a linked manager holds for the bot by this name, read from it now; its id is safe as a file name. */
  async linkedSecret(name: string, botId: string): Promise<{ id: string; name: string; value: string } | null> {
    await this.fresh();
    const use = findLinkedSecret(this.providers, name, botId);
    if (!use) return null;
    const grants = this.grantVersion;
    const currentGrant = () => use.provider !== this.onePassword || grants === this.grantVersion;
    const value = await readLinkedSecret(use, botId, currentGrant);
    const current = currentLinkedSecret(use);
    if (!current || !loginUsableBy(current, botId) || !currentGrant()) return null;
    this.hold(value, current.bots);
    const id = linkedItemId(use.secret.id, use.field);
    this.referenced.set(id, use);
    return { id, name: use.field ? `${use.secret.name} ${use.field}` : use.secret.name, value };
  }

  /** The linked secret `linkedSecret` gave this id: who may use it, and its value read from the manager when asked. */
  linkedById(id: string): { bots: LoginBots; version?: string; read(botId?: string): Promise<string> } | null {
    let use = this.referenced.get(id);
    let current = use ? currentLinkedSecret(use) : null;
    if (!current) {
      use = undefined;
      for (const provider of this.providers) {
        if (provider.catalogVersion === null) continue;
        for (const secret of linkedSecrets(provider)) {
          const named = linkedSecretNames(secret).find(({ field }) => linkedItemId(secret.id, field) === id);
          if (named) { use = { provider, secret, field: named.field, version: provider.connectionVersion }; current = secret; break; }
        }
        if (use) break;
      }
    }
    if (!use || !current) return null;
    const selected = { ...use, botId: undefined };
    const scope = current.bots === "all" ? "all" : [...current.bots];
    const grantVersion = selected.provider === this.onePassword ? this.grantVersion : 0;
    const catalog = selected.provider.catalogVersion;
    const sameGrant = (secret: LinkedSecret) => scope === "all" ? secret.bots === "all" :
      secret.bots !== "all" && secret.bots.length === scope.length && scope.every(bot => loginUsableBy(secret, bot));
    return { bots: current.bots, version: `${selected.version ?? 0}/${catalog ?? 0}/${grantVersion}`, read: async botId => {
      const currentGrant = (live: LinkedSecret) => catalog === selected.provider.catalogVersion &&
        (selected.provider !== this.onePassword || this.grantVersion === grantVersion) && (botId !== undefined || sameGrant(live));
      const value = await readLinkedSecret(selected, botId, currentGrant);
      const latest = currentLinkedSecret(selected);
      if (!latest || !currentGrant(latest) || (botId !== undefined && !loginUsableBy(latest, botId))) throw new Error("Linked secret access changed.");
      this.hold(value, latest.bots);
      return value;
    } };
  }

  /** The settings, plus whether a 1Password token is held: what a credential card's "configured" check reads. */
  credentialConfig<T extends object>(config: T): T & { onePassword: { connected: boolean } } {
    return { ...config, onePassword: { connected: Boolean(this.store.onePasswordToken()) } };
  }

  routes(botExists: (id: string) => boolean): LoginRouteDeps {
    return {
      list: () => [...this.store.list(), ...this.providers.filter(provider => provider !== this.onePassword && provider !== this.bitwarden && provider !== this.bitwardenSecrets).flatMap(provider => provider.items().flatMap(item => item.kind === "login" ? [item] : []))],
      create: (input) => this.store.create(input),
      update: (id, patch) => this.store.update(id, patch),
      remove: (id) => this.store.remove(id),
      botExists,
      onePassword: {
        status: () => this.onePassword.status(),
        list: () => { void this.onePassword.fresh(); return this.onePassword.list(); },
        connect: (token) => this.onePassword.refresh(token, () => this.store.setOnePasswordToken(token)),
        reach: (token) => this.onePassword.reach(token),
        refresh: () => this.onePassword.refresh(),
        disconnect: () => {
          this.store.setOnePasswordToken(null);
          this.onePassword.clear();
          return this.onePassword.status();
        },
        grant: (vaultId, bots) => {
          if (!this.onePassword.hasVault(vaultId)) return null;
          this.store.setOnePasswordGrant(vaultId, bots);
          this.grantVersion++;
          return this.onePassword.status();
        },
        grantItem: async (item, bots) => {
          // Handing an item back to its vault's choice is kept even while 1Password cannot be read.
          const version = this.onePassword.connectionVersion, grants = this.grantVersion;
          if (bots !== null) {
            const read = await this.onePassword.readsItem(item);
            if (version !== this.onePassword.connectionVersion || grants !== this.grantVersion) return false;
            if (read !== true) return read;
          }
          this.store.setOnePasswordItemGrant(item, bots);
          this.grantVersion++;
          return true;
        },
        // Kept whole, even for an item not loaded here yet: it then opens no wider than the computer that chose it.
        setItemGrants: (grants, keep) => {
          this.store.setOnePasswordItemGrants(keep ? { ...this.store.onePasswordItemGrants(), ...grants } : grants);
          this.grantVersion++;
        },
      },
      bitwarden: this.bitwarden ? bitwardenRoutes(this.store, this.bitwarden) : undefined,
      bitwardenSecrets: this.bitwardenSecrets ? bitwardenSecretsRoutes(this.store, this.bitwardenSecrets) : undefined,
    };
  }
}

/** Connecting checks the credentials first and keeps them only once Bitwarden accepted them. */
function bitwardenRoutes(store: VaultStore, bitwarden: BitwardenLogins): NonNullable<LoginRouteDeps["bitwarden"]> {
  return {
    status: () => bitwarden.status(),
    list: () => { void bitwarden.fresh(); return bitwarden.items().flatMap(({ kind, ...item }) => (kind === "login" ? [item as LoginSummary] : [])); },
    connect: (credentials) => bitwarden.refresh(credentials, () => store.setBitwardenCredentials(credentials)),
    refresh: () => bitwarden.refresh(),
    disconnect: async () => {
      store.setBitwardenCredentials(null);
      await bitwarden.disconnect();
      return bitwarden.status();
    },
  };
}

/** Connecting checks the token first and keeps it only once Bitwarden accepted it. */
function bitwardenSecretsRoutes(store: VaultStore, secrets: BitwardenSecrets): NonNullable<LoginRouteDeps["bitwardenSecrets"]> {
  return {
    status: () => secrets.status(),
    list: () => { void secrets.fresh(); return secrets.items().flatMap(({ kind, ...item }) => (kind === "login" ? [item as LoginSummary] : [])); },
    connect: (credentials) => secrets.connect(credentials, () => store.setBitwardenSecretsCredentials(credentials)),
    refresh: () => secrets.refresh(),
    disconnect: () => {
      store.setBitwardenSecretsCredentials(null);
      secrets.clear();
      return secrets.status();
    },
  };
}
