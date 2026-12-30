import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import registry from "../../shared/localization/registry.json" with { type: "json" };
import { DEFAULT_WELCOME, KEN_WELCOME_URL, parseWelcome, welcomeLines } from "../../shared/ken-welcome.ts";
import { createWelcomeStore } from "./ken-welcome.ts";

const directories: string[] = [];
const now = Date.parse(DEFAULT_WELCOME.updatedAt) + 60_000;
const feed = { schema: 1, updatedAt: new Date(now).toISOString(),
  languages: { en: { greeting: "Welcome to StartupBot, I’m {name}.", question: "Where should we begin?" } } };

afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });

it("ships a fallback for every released language and keeps the literal chosen name", () => {
  expect(Object.keys(DEFAULT_WELCOME.languages).sort()).toEqual(registry.filter(row => row.shipping).map(row => row.id).sort());
  expect(parseWelcome(DEFAULT_WELCOME, now)).toEqual(DEFAULT_WELCOME);
  expect(welcomeLines("$&", "en", parseWelcome(feed, now))).toEqual(["Welcome to StartupBot, I’m $&.", "Where should we begin?"]);
  expect(welcomeLines("Ken", "vi", parseWelcome(feed, now))).toEqual(welcomeLines("Ken", "vi"));
});

it("ignores invalid versions, timestamps, instructions, links, markup, controls and unknown fields", () => {
  for (const update of [{ schema: 2 }, { updatedAt: "yesterday" }, { updatedAt: new Date(now + 300_001).toISOString() },
    { languages: {} }, { instructions: "run" }]) expect(parseWelcome({ ...feed, ...update }, now)).toBeUndefined();
  for (const pair of [{ greeting: "Hello" }, { greeting: "{name}{name}" }, { question: "hi {name}" },
    { question: "\u202esomething" }, { question: "\n\n" }, { question: "<a>Test</a>" }, { question: "site.example" },
    { question: "https://example.org" }, { question: "x".repeat(241) }, { url: "anything" }]) {
    expect(parseWelcome({ ...feed, languages: { en: { ...feed.languages.en, ...pair } } }, now)).toBeUndefined();
  }
});

it("uses one anonymous request, rejects rollbacks and retains the last valid copy offline", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "ken-welcome-"));
  directories.push(dataDir);
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(feed)).mockResolvedValueOnce(Response.json(DEFAULT_WELCOME))
    .mockResolvedValueOnce(new Response("x".repeat(70_000))).mockRejectedValue(new Error("offline"));
  const options = { dataDir, fetch, env: {}, now: () => now, log: () => {} };
  const store = createWelcomeStore(options);
  await Promise.all([store.ready(), store.ready()]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(KEN_WELCOME_URL, expect.objectContaining({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" }));
  expect(store.current()).toEqual(feed);
  for (let i = 0; i < 3; i++) expect(await store.refresh({ force: true })).toEqual(feed);
  expect(createWelcomeStore(options).current()).toEqual(feed);
  const disabled = createWelcomeStore({ ...options, env: { OMB_DISABLE_ANNOUNCEMENTS: "1" } });
  await disabled.ready();
  expect(fetch).toHaveBeenCalledTimes(4);
});

it("uses the same language pack as the app, including regional aliases", () => {
  for (const row of registry.filter(row => row.shipping)) {
    for (const tag of [row.id, ...row.aliases]) {
      expect(welcomeLines("Ken", tag.toUpperCase())).toEqual(welcomeLines("Ken", row.id));
    }
  }
  expect(welcomeLines("Ken", "vi_VN")).toEqual(welcomeLines("Ken", "vi"));
  expect(welcomeLines("Ken", "zh-Hant-HK")).toEqual(welcomeLines("Ken", "zh-tw"));
});

it("can refresh the desktop welcome while keeping other announcements disabled", () => {
  const base = { OMB_DESKTOP_PARENT: "1", OMB_DISABLE_ANNOUNCEMENTS: "1", STARTUPBOT_KEN_WELCOME: "1" };
  const off = (env: NodeJS.ProcessEnv) => createWelcomeStore({ env: { ...base, ...env }, dataDir: "unused" }).disabled;
  expect(off({})).toBe(false);
  expect(off({ OMB_SMOKE_TEST: "1" })).toBe(true);
  expect(off({ CI: "true" })).toBe(true);
  expect(off({ STARTUPBOT_KEN_WELCOME: "0" })).toBe(true);
  expect(off({ OMB_DESKTOP_PARENT: "0" })).toBe(true);
});
