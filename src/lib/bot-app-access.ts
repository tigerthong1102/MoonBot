import type { ConnectorScope, ConnectorScopes } from "../../shared/connector-scopes";
import { EMAIL_READ_TOOL_NAMES, EMAIL_SLUG } from "../../shared/email";
import type { ConnectorToolGrant } from "../../shared/wire";
import { isConnectorToolsRecordShape } from "./connector-grants";

interface AccessBot {
  composio?: boolean;
  connectorScopes?: ConnectorScopes;
  connectorTools?: Record<string, ConnectorToolGrant>;
}

/** A tool list without the app gives the bot none of its tools, whatever its scope. */
function toolsLeaveOut(bot: AccessBot, slug: string): boolean {
  return isConnectorToolsRecordShape(bot.connectorTools) && !Object.hasOwn(bot.connectorTools, slug);
}

export function botAppScope(bot: AccessBot, slug: string): ConnectorScope | null {
  if (bot.composio === false || toolsLeaveOut(bot, slug)) return null;
  const scope = bot.connectorScopes ? bot.connectorScopes.apps[slug] ?? null : "write";
  const tools = bot.connectorTools?.[slug]?.tools;
  if (scope === "write" && slug === EMAIL_SLUG && Array.isArray(tools) && tools.length &&
      tools.every(tool => EMAIL_READ_TOOL_NAMES.some(read => read === tool))) return "read";
  return scope;
}

export function withBotApp(
  scopes: ConnectorScopes | undefined,
  connected: readonly string[],
  slug: string,
  on: boolean,
): ConnectorScopes | undefined {
  if (!scopes) {
    if (on) return undefined;
    const apps: Record<string, ConnectorScope> = {};
    for (const other of connected) if (other !== slug) apps[other] = "write";
    return { apps };
  }
  const apps = { ...scopes.apps };
  if (on) {
    if (apps[slug]) return undefined;
    apps[slug] = slug === EMAIL_SLUG ? "read" : "write";
  } else {
    if (!apps[slug]) return undefined;
    delete apps[slug];
  }
  const accounts = { ...scopes.accounts };
  if (!on) delete accounts[slug];
  return Object.keys(accounts).length ? { apps, accounts } : { apps };
}

/** The first app switched on while the bot's apps are off turns them on with only that app granted. */
export function appSwitchPatch(
  bot: AccessBot,
  connected: readonly string[],
  slug: string,
  on: boolean,
): AccessBot {
  const enabling = on && bot.composio === false;
  const accounts = bot.connectorScopes?.accounts?.[slug];
  const addTools = on && toolsLeaveOut(bot, slug);
  // A simple toggle never approves sending mail. Write access has its own scope control.
  const scope: ConnectorScope = slug === EMAIL_SLUG ? "read" : bot.connectorScopes?.apps[slug] ?? "write";
  const connectorScopes = enabling
    ? { apps: { [slug]: scope },
      ...(accounts && { accounts: { [slug]: accounts } }) }
    : withBotApp(bot.connectorScopes, connected, slug, on);
  return {
    ...(enabling ? { composio: true } : {}),
    ...(connectorScopes ? { connectorScopes } : {}),
    ...(addTools ? { connectorTools: { ...bot.connectorTools,
      [slug]: { tools: slug === EMAIL_SLUG ? [...EMAIL_READ_TOOL_NAMES] : "*" as const } } } : {}),
  };
}
