import { describe, expect, it } from "vitest";

import { connectorAccessDecision, normalizeConnectorScopes } from "../../shared/connector-scopes";
import { appSwitchPatch, botAppScope, withBotApp } from "./bot-app-access";

describe("what one bot may do with a connected app", () => {
  it("is everything while nobody has scoped the bot", () => {
    expect(botAppScope({}, "gmail")).toBe("write");
    expect(botAppScope({ composio: true }, "slack")).toBe("write");
  });

  it("is off for every app while the bot's connected apps are off", () => {
    expect(botAppScope({ composio: false }, "gmail")).toBeNull();
    expect(botAppScope({ composio: false, connectorScopes: { apps: { gmail: "write" } } }, "gmail")).toBeNull();
  });

  it("reads a scoped bot's list: listed apps keep their scope, the rest are off", () => {
    const bot = { connectorScopes: { apps: { gmail: "read" as const, slack: "write" as const } } };
    expect(botAppScope(bot, "gmail")).toBe("read");
    expect(botAppScope(bot, "slack")).toBe("write");
    expect(botAppScope(bot, "github")).toBeNull();
  });

  it("is off for an app the bot's tool list leaves out, so the switch says what the bot can call", () => {
    const listed = { connectorTools: { gmail: { tools: "*" as const } } };
    expect(botAppScope(listed, "gmail")).toBe("write");
    expect(botAppScope(listed, "youtube")).toBeNull();
  });
});

describe("switching one app on or off for a bot", () => {
  const connected = ["gmail", "slack", "github"];

  it("turns every-app into a list of the others when the first app goes off", () => {
    expect(withBotApp(undefined, connected, "github", false)).toEqual({ apps: { gmail: "write", slack: "write" } });
  });

  it("changes nothing when the switch already says so", () => {
    expect(withBotApp(undefined, connected, "gmail", true)).toBeUndefined();
    expect(withBotApp({ apps: { gmail: "write" } }, connected, "gmail", true)).toBeUndefined();
    expect(withBotApp({ apps: { gmail: "write" } }, connected, "slack", false)).toBeUndefined();
  });

  it("adds and removes one app on a scoped bot without touching the others", () => {
    const scoped = { apps: { gmail: "read" as const } };
    expect(withBotApp(scoped, connected, "slack", true)).toEqual({ apps: { gmail: "read", slack: "write" } });
    expect(withBotApp({ apps: { gmail: "read", slack: "write" } }, connected, "slack", false)).toEqual({ apps: { gmail: "read" } });
    expect(scoped).toEqual({ apps: { gmail: "read" } });
  });

  it("keeps account restrictions for every remaining app across additions and removals", () => {
    const scoped = { apps: { slack: "read" as const }, accounts: { slack: ["work"] } };
    const added = withBotApp(scoped, connected, "gmail", true);
    expect(added).toEqual({ apps: { slack: "read", gmail: "write" }, accounts: { slack: ["work"] } });
    const saved = normalizeConnectorScopes(added);
    expect(saved).not.toBeNull();
    const check = (account: string) => connectorAccessDecision(saved!, [{ slug: "SLACK_GET_CHANNELS", account }]).ok;
    expect(check("home")).toBe(false);
    expect(check("work")).toBe(true);
    expect(withBotApp(added, connected, "gmail", false)).toEqual(scoped);
    expect(withBotApp(added, connected, "slack", false)).toEqual({ apps: { gmail: "write" } });
    expect(added?.accounts).toEqual({ slack: ["work"] });
  });

  it("keeps a list a list: the last app off leaves an empty list, not every app", () => {
    expect(withBotApp({ apps: { gmail: "write" } }, connected, "gmail", false)).toEqual({ apps: {} });
  });

  it("keeps a read-only app read-only when it is already on", () => {
    expect(withBotApp({ apps: { gmail: "read" } }, connected, "gmail", true)).toBeUndefined();
  });
});

describe("the patch one app switch saves", () => {
  const connected = ["gmail", "youtube"];

  it("gives the app every tool when the bot's tool list leaves it out", () => {
    const bot = { connectorTools: { gmail: { tools: ["GMAIL_SEND_EMAIL"] } } };
    expect(appSwitchPatch(bot, connected, "youtube", true)).toEqual({
      connectorTools: { gmail: { tools: ["GMAIL_SEND_EMAIL"] }, youtube: { tools: "*" } },
    });
  });

  it("keeps the tools already chosen for the app", () => {
    const bot = { connectorScopes: { apps: {} }, connectorTools: { youtube: { tools: ["YOUTUBE_UPLOAD_VIDEO"] } } };
    expect(appSwitchPatch(bot, connected, "youtube", true)).toEqual({ connectorScopes: { apps: { youtube: "write" } } });
  });

  it("leaves the tool list alone when the switch goes off", () => {
    const bot = { connectorTools: { youtube: { tools: "*" as const } } };
    expect(appSwitchPatch(bot, connected, "youtube", false)).toEqual({ connectorScopes: { apps: { gmail: "write" } } });
  });

  it("restores only the requested app with its previous account, read and tool limits", () => {
    const bot = {
      composio: false,
      connectorScopes: {
        apps: { gmail: "read" as const, youtube: "write" as const },
        accounts: { gmail: ["work"], youtube: ["private"] },
      },
      connectorTools: { gmail: { tools: ["GMAIL_LIST_MESSAGES"] } },
    };
    const next = { ...bot, ...appSwitchPatch(bot, connected, "gmail", true) };
    expect(next.composio).toBe(true);
    expect(next.connectorScopes).toEqual({ apps: { gmail: "read" }, accounts: { gmail: ["work"] } });
    expect(next.connectorTools).toEqual(bot.connectorTools);
    expect(botAppScope(next, "youtube")).toBeNull();
  });

  it("turns the bot's apps on with only that app when they were off", () => {
    expect(appSwitchPatch({ composio: false }, connected, "youtube", true)).toEqual({
      composio: true,
      connectorScopes: { apps: { youtube: "write" } },
    });
  });
});
