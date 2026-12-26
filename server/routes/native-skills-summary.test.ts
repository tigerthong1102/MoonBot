// Modified for StartupBot.
import { expect, it, vi } from "vitest";
import { installedSkillsSummary, INSTALLED_SKILLS_LIMIT, createNativeSkillsSummaryRoutes, type NativeSkillsSummaryDeps } from "./native-skills-summary.ts";
import type { RouteContext } from "./table.ts";
import type { BotRecord } from "../store.ts";
import type { RequestAuth } from "../request-auth.ts";
const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"], companionDevice: "fixture" };
const bot = { id: "bot-a" } as BotRecord;
function invoke(deps: NativeSkillsSummaryDeps, auth: RequestAuth = owner, path = "/api/bots/bot-a/skills-summary", query = "", method = "GET") {
  const json = vi.fn(), setHeader = vi.fn();
  return createNativeSkillsSummaryRoutes(deps)({ auth, path, method, url: new URL("http://127.0.0.1" + path + query), json,
    res: { setHeader } } as unknown as RouteContext).then(() => ({ reply: json.mock.calls[0]?.slice(1), setHeader }));
}
it("projects only canonical names and booleans, retains precedence, caps and sorts", () => {
  const list = [
    { name: "z-enabled", enabled: true, description: "SECRET_FAKE_PRIVATE", source: "/home/fixture/path", files: ["SKILL.md"] },
    { name: "a-disabled", enabled: false, warnings: ["FAKE_WARNING"], sha256: "FAKE_HASH" },
    { name: "a-disabled", enabled: true }, { name: "../../secret", enabled: true },
    { name: "bad\nname", enabled: true }, { name: "x".repeat(65), enabled: true },
    { name: "invalid-type", enabled: "true" },
  ];
  expect(installedSkillsSummary("bot-a", list as never)).toEqual({ botId: "bot-a", skills: [{ name: "a-disabled", enabled: false }, { name: "z-enabled", enabled: true }], truncated: false });
  const overflow = installedSkillsSummary("bot-a", Array.from({ length: INSTALLED_SKILLS_LIMIT + 1 }, (_, i) => ({ name: "skill-" + String(i).padStart(4, "0"), enabled: true })));
  expect(overflow.skills).toHaveLength(INSTALLED_SKILLS_LIMIT);
  expect(overflow.truncated).toBe(true);
});
it("rejects non-owner/hosted/invisible/hidden/moved bots and arbitrary query/method before listing", async () => {
  const list = vi.fn(() => [{ name: "actual-skill", enabled: false }]);
  const deps: NativeSkillsSummaryDeps = { localAvailable: true, store: { bot: () => bot }, visibleBot: () => true, listInstalledBotSkills: list };
  expect((await invoke(deps, { kind: "loopback", scopes: ["admin", "client"] })).reply?.[0]).toBe(403);
  expect((await invoke(deps, { kind: "loopback", scopes: ["client"], trust: "service", companionDevice: "forged" })).reply?.[0]).toBe(403);
  expect((await invoke(deps, { kind: "loopback", scopes: ["client"], companionDevice: "client-only" })).reply?.[0]).toBe(403);
  const account: RequestAuth = {
    kind: "session", scopes: ["admin", "client"], via: "bearer",
    session: {
      id: "fixture-session", label: "Signed-in owner", tokenHash: "0".repeat(64),
      scopes: ["admin", "client"], createdAt: 1, lastSeenAt: 2, expiresAt: Number.MAX_SAFE_INTEGER,
    },
  };
  expect((await invoke(deps, account)).reply?.[0]).toBe(403);
  expect((await invoke({ ...deps, localAvailable: false })).reply?.[0]).toBe(403);
  expect((await invoke({ ...deps, visibleBot: () => false })).reply?.[0]).toBe(404);
  expect((await invoke({ ...deps, store: { bot: () => ({ ...bot, hidden: true }) } })).reply?.[0]).toBe(404);
  expect((await invoke({ ...deps, store: { bot: () => ({ ...bot, movedTo: {} as never }) } })).reply?.[0]).toBe(404);
  expect((await invoke(deps, owner, "/api/bots/bot-a/skills-summary", "?threadId=other")).reply?.[0]).toBe(400);
  expect((await invoke(deps, owner, "/api/bots/bot-a/skills-summary", "", "POST")).reply?.[0]).toBe(405);
  expect(list).not.toHaveBeenCalled();
  const result = await invoke(deps);
  expect(result.reply).toEqual([200, { botId: "bot-a", skills: [{ name: "actual-skill", enabled: false }], truncated: false }]);
  expect(result.setHeader).toHaveBeenCalledWith("cache-control", "private, no-store");
  expect(list).toHaveBeenCalledOnce();
  expect((await invoke({ ...deps, listInstalledBotSkills: () => { throw new Error("/private/fixture/secret.env"); } })).reply)
    .toEqual([503, { error: "Installed skills are unavailable" }]);
});
