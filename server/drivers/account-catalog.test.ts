import { afterEach, expect, it, vi } from "vitest";
import { deferred } from "../testing/deferred.ts";
import { anthropicAccount, shareCatalogRefresh } from "./account-catalog.ts";
import { GrokDriver } from "./grok.ts";

const config = { cli: "claude", permissionMode: "acceptEdits", requireApiKey: true } as const;
const env = { ANTHROPIC_API_KEY: "fixture" };
const known = { default: "claude-known", options: [
  { id: "claude-known", label: "Known" }, { id: "not-listed", label: "Old" }, { id: "local", label: "Local", custom: true },
] };
afterEach(() => vi.unstubAllGlobals());

it("collects every Anthropic page and preserves supported default and local additions", async () => {
  const first = Array.from({ length: 512 }, (_, i) => ({ id: "claude-next-" + i }));
  const http = vi.fn(async (url: string) => Response.json(url.includes("after_id=")
    ? { data: [{ id: "claude-next-0" }, { id: "claude-known" }, { id: "claude-last", display_name: "Last", max_input_tokens: 1000000 }], has_more: false }
    : { data: first, has_more: true, last_id: "claude-next-511" }));
  vi.stubGlobal("fetch", http);
  const catalog = await anthropicAccount(config, env)!(known);
  expect(http).toHaveBeenCalledTimes(2);
  expect(http).toHaveBeenLastCalledWith("https://api.anthropic.com/v1/models?limit=1000&after_id=claude-next-511",
    expect.objectContaining({ redirect: "error", headers: { "x-api-key": "fixture", "anthropic-version": "2023-06-01" } }));
  expect(catalog.default).toBe(known.default);
  expect(catalog.options).toHaveLength(515);
  expect(catalog.options.slice(-2)).toEqual([{ id: "claude-last", label: "Last", contextWindow: 1000000 }, known.options[2]]);
});

it("shares overlapping loads and permits a fresh lookup after a failure", async () => {
  const first = deferred();
  const load = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined);
  const refresh = shareCatalogRefresh(load);
  const pending = refresh();
  expect(refresh()).toBe(pending);
  expect(load).toHaveBeenCalledTimes(1);
  first.reject(new Error("offline"));
  await expect(pending).rejects.toThrow("offline");
  await refresh();
  expect(load).toHaveBeenCalledTimes(2);
});

it("ignores late Anthropic results after a newer empty listing, including offline fallback", async () => {
  const late = deferred<Response>();
  const http = vi.fn().mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(Response.json({ data: [] })).mockRejectedValueOnce(new Error("offline"));
  vi.stubGlobal("fetch", http);
  const refresh = anthropicAccount(config, env)!;
  const old = refresh(known);
  const newest = await refresh(known);
  expect(newest.options.map(row => row.id)).toEqual(["local"]);
  late.resolve(Response.json({ data: [{ id: "claude-old" }] }));
  expect(await old).toEqual(newest);
  expect(await refresh(known)).toEqual(newest);
});

it("never probes a subscription, custom gateway, cloud deployment or managed Claude account", () => {
  expect(anthropicAccount({ ...config, requireApiKey: false }, env)).toBeUndefined();
  expect(anthropicAccount({ ...config, managed: true }, env)).toBeUndefined();
  expect(anthropicAccount({ ...config, managedModels: ["only"] }, env)).toBeUndefined();
  expect(anthropicAccount({ ...config, endpointModels: ["only"] }, env)).toBeUndefined();
  expect(anthropicAccount({ ...config, bedrock: true }, env)).toBeUndefined();
  expect(anthropicAccount(config, { ...env, ANTHROPIC_BASE_URL: "https://custom.example" })).toBeUndefined();
  expect(anthropicAccount(config, {})).toBeUndefined();
});

it("rejects a repeated cursor without publishing a partial catalog", async () => {
  const http = vi.fn(async () => Response.json({ data: [{ id: "claude-partial" }], has_more: true, last_id: "same" }));
  vi.stubGlobal("fetch", http);
  await expect(anthropicAccount(config, env)!(known)).resolves.toEqual(known);
  expect(http).toHaveBeenCalledTimes(2);
});

it("still publishes local choices when Anthropic times out and retains the last complete account on malformed refresh", async () => {
  const http = vi.fn().mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ data: [{ id: "claude-remote" }] }))
    .mockResolvedValueOnce(Response.json({ data: [{ id: null }] }));
  vi.stubGlobal("fetch", http);
  const refresh = anthropicAccount(config, env)!;
  expect(await refresh(known)).toEqual(known);
  expect((await refresh(known)).options.map(o => o.id)).toEqual(["claude-remote", "local"]);
  const updated = { ...known, options: [{ id: "local-next", label: "Local", custom: true }] };
  expect((await refresh(updated)).options.map(o => o.id)).toEqual(["claude-remote", "local-next"]);
});

it("refreshes all xAI rows and lists media outside chat", async () => {
  const data = [{ id: "grok-next" }, { id: "grok-imagine-video" }, { id: "grok-4.7" }];
  const http = vi.fn(async () => Response.json({ data }));
  vi.stubGlobal("fetch", http);
  const instance = await GrokDriver.create({
    instanceId: "xaiApi", displayName: "xAI", enabled: true, config: GrokDriver.decodeConfig({}), environment: { XAI_API_KEY: "fixture" },
  });
  try {
    await instance.startupModelRefresh;
    expect(http).toHaveBeenCalledWith("https://api.x.ai/v1/models", expect.objectContaining({ headers: { authorization: "Bearer fixture" }, redirect: "error" }));
    expect(instance.models.default).toBe("grok-4.7");
    expect(instance.models.options.map(row => row.id)).toEqual(["grok-next", "grok-4.7"]);
    expect(instance.models.otherModels?.map(row => row.id)).toEqual(["grok-imagine-video"]);
    data.splice(0, 3, { id: " " });
    await instance.refreshModels?.();
    expect(instance.models.default).toBe("grok-4.7");
    data.splice(0, 1, { id: "grok-new" });
    await instance.refreshModels?.();
    expect(instance.models.options.map(row => row.id)).toEqual(["grok-new"]);
    data.length = 0;
    await instance.refreshModels?.();
    expect(instance.models).toEqual({ default: "", options: [] });
  } finally { await instance.dispose(); }
});

it("preserves only long-context variants whose base is listed and keeps the selected mode", async () => {
  const selected = "claude-known[1m]";
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [{id:"claude-known"}] })));
  const catalog = await anthropicAccount(config, env)!({
    default: selected,
    options: [...known.options, {id:selected,label:"Long"}, {id:"not-listed[1m]",label:"Missing"}],
  });
  expect(catalog.default).toBe(selected);
  expect(catalog.options.map(row=>row.id)).toEqual(["claude-known","local",selected]);
});
