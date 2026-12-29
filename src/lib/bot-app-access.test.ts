import { describe, expect, it } from "vitest";
import { connectorAccessDecision } from "../../shared/connector-scopes";
import { EMAIL_READ_TOOL_NAMES } from "../../shared/email";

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

  it("turns the bot's apps on with only that app when they were off", () => {
    expect(appSwitchPatch({ composio: false }, connected, "youtube", true)).toEqual({
      composio: true,
      connectorScopes: { apps: { youtube: "write" } },
    });
  });
});

it("preserves unrelated account restrictions when switching Email on and off", () => {
  const limits = { gmail: ["ca_work"] };
  const original = { apps: { gmail: "write" as const, email: "read" as const }, accounts: { ...limits, email: ["ca_bot"] } };
  const disabled = withBotApp(original, ["gmail", "email"], "email", false);
  expect(disabled).toEqual({ apps: { gmail: "write" }, accounts: limits });
  expect(withBotApp(disabled, ["gmail", "email"], "email", true)?.accounts).toEqual(limits);
  expect(original.accounts.email).toEqual(["ca_bot"]);
});

it("never wakes another app while restoring one disabled app with saved account limits", () => {
  const bot = { composio: false, connectorScopes: { apps: { gmail: "read" as const }, accounts: { gmail: ["ca_work"] } } };
  const selected = appSwitchPatch(bot, ["gmail", "email"], "email", true);
  expect(selected).toEqual({ composio: true, connectorScopes: { apps: { email: "read" } } });
  expect(botAppScope({ ...bot, ...selected }, "gmail")).toBeNull();
  expect(appSwitchPatch(bot, ["gmail"], "gmail", true)).toEqual({ ...bot, composio: true });
});

it("keeps Email read-only after a simple off/on round trip without a tool allowlist", () => {
  const bot = { connectorScopes: { apps: { email: "read" as const } } };
  const off = appSwitchPatch(bot, ["email"], "email", false);
  expect(botAppScope(off, "email")).toBeNull();
  const on = appSwitchPatch(off, ["email"], "email", true);
  expect(connectorAccessDecision(on.connectorScopes, [{ slug: "EMAIL_READ_MESSAGE" }])).toEqual({ ok: true });
  expect(connectorAccessDecision(on.connectorScopes, [{ slug: "EMAIL_SEND_MESSAGE" }])).toMatchObject({ ok: false, reason: "write" });
});

it("adds only email read tools when Simple Apps restores an omitted mailbox", () => {
  const bot = { connectorTools: { gmail: { tools: ["GMAIL_LIST_MESSAGES"] } } };
  const on = appSwitchPatch(bot, ["gmail", "email"], "email", true);
  expect(on.connectorTools).toEqual({ ...bot.connectorTools, email: { tools: [...EMAIL_READ_TOOL_NAMES] } });
  expect(botAppScope(on, "email")).toBe("read");
  expect(botAppScope({ ...on, connectorScopes: { apps: {} } }, "email")).toBeNull();
});
