// Modified for StartupBot.
import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ProviderInstance } from "../contracts.ts";
import { selectDefaultModelSelection } from "../default-model-selection.ts";
import { recordEvents } from "../testing/events.ts";
import { OpenAICompatDriver } from "./openai-compat.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Serves `rows` as the model list, records what each chat asked for. */
function server(rows: unknown[], modelResponse?: () => Response) {
  const chats: Array<Record<string, unknown>> = [];
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/models") || path.endsWith("/models/user")) return modelResponse?.() ?? json({ data: rows });
    if (path.endsWith("/chat/completions")) {
      chats.push(JSON.parse(String(init!.body)) as Record<string, unknown>);
      return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Hi." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    }
    return json({ error: "not found" }, 404);
  }));
  return chats;
}

const create = async (config: Record<string, unknown>) => {
  const instance = await OpenAICompatDriver.create({
    instanceId: randomUUID(), displayName: undefined, enabled: true,
    config: OpenAICompatDriver.decodeConfig({ apiKeyEnv: "OMB_FIXTURE_KEY", ...config }), environment: { OMB_FIXTURE_KEY: "fixture-key" },
  });
  await instance.refreshModels?.();
  return instance;
};

async function turn(instance: ProviderInstance, model: string, variant?: string) {
  const recorder = recordEvents(instance.adapter);
  const threadId = randomUUID();
  await instance.adapter.sendTurn({ threadId, text: "hi", model, ...(variant ? { variant } : {}) });
  const completed = await recorder.until((event) => event.type === "turn.completed" && event.threadId === threadId);
  recorder.stop();
  return completed;
}

const variantsOf = (instance: ProviderInstance) => Object.fromEntries(instance.models.options.map((option) => [option.id, option.variants?.map((choice) => choice.id)]));

afterEach(() => vi.unstubAllGlobals());

describe("reasoning effort on an API key", () => {
  it("offers OpenAI's reasoning models the levels, and sends the one picked as reasoning_effort", async () => {
    const chats = server([{ id: "gpt-6.1-sol", created: 5 }, { id: "gpt-5.1-chat-latest", created: 4 }, { id: "gpt-5.2", created: 3 }, { id: "gpt-5-chat-latest", created: 2 }, { id: "gpt-4.1", created: 1 }, { id: "o1-mini", created: 0 }]);
    const instance = await create({ url: "https://llm.example.test/v1", catalog: "openai" });
    try {
      expect(instance.adapter.capabilities.modelVariants).toBe(true);
      expect(variantsOf(instance)).toEqual({
        "gpt-6.1-sol": ["low", "medium", "high"], "gpt-5.1-chat-latest": undefined,
        "gpt-5.2": ["low", "medium", "high"], "gpt-5-chat-latest": undefined, "gpt-4.1": undefined, "o1-mini": undefined,
      });
      await turn(instance, "gpt-5.2", "low");
      await turn(instance, "gpt-5.2");
      expect(await turn(instance, "gpt-4.1", "low"), "a level the model does not list is left out").toMatchObject({ ok: true });
      expect(await turn(instance, "gpt-5.2", "max")).toMatchObject({ ok: true });
      expect(chats.map((chat) => chat.reasoning_effort)).toEqual(["low", undefined, undefined, undefined]);
    } finally { await instance.dispose(); }
  });

  it("offers an OpenRouter model the levels only when it says it reasons, and sends OpenRouter's own field", async () => {
    const chats = server([{ id: "acme/thinker", supported_parameters: ["tools", "reasoning"], reasoning_efforts:["low","medium","high","xhigh","max"] }, { id: "acme/plain", supported_parameters: ["tools"] }, {id:"acme/unknown",supported_parameters:["tools","reasoning"]}]);
    const instance = await create({ url: "https://openrouter.ai/api/v1" });
    try {
      expect(instance.adapter.capabilities.modelVariants).toBe(true);
      expect(variantsOf(instance)).toMatchObject({ "acme/thinker": ["low", "medium", "high", "xhigh", "max"], "acme/plain": undefined, "acme/unknown":undefined });
      await turn(instance, "acme/thinker", "high");
      await turn(instance, "acme/thinker", "max");
      expect(await turn(instance, "acme/thinker", "ultra"), "a level the model does not list is left out").toMatchObject({ ok: true });
      expect(await turn(instance, "acme/plain", "high")).toMatchObject({ ok: true });
      expect(chats.map((chat) => chat.reasoning)).toEqual([{ effort: "high" }, { effort: "max" }, undefined, undefined]);
      expect(chats.every((chat) => chat.reasoning_effort === undefined)).toBe(true);
    } finally { await instance.dispose(); }
  });

  it("keeps invalid-timestamp catalog entries manual-only instead of undoing the empty automatic default", async () => {
    server([{ id: "gpt-6.3-astra", created: 0 }, { id: "gpt-6.2-sol", created: "invalid" }]);
    const p = await create({ url: "https://api.openai.com/v1", catalog: "openai" });
    try {
      expect(p.models.default).toBe("");
      expect(p.models.options.map(option => option.id)).toContain("gpt-6.3-astra");
      const available = { instanceId: "openai", driverKind: "openai-compat", access: "api" as const, snapshot: { state: "available" as const, authenticated: true }, models: p.models };
      expect(selectDefaultModelSelection([available])).toEqual({ instanceId: "", model: "" });
      expect(selectDefaultModelSelection([available], { instanceId: "openai", model: "gpt-6.3-astra" })).toEqual({ instanceId: "openai", model: "gpt-6.3-astra" });
    } finally { await p.dispose(); }
  });

  it.each([false, true])("quarantines ambiguous OpenRouter duplicate IDs regardless of row order (reversed=%s)", async reverse => {
    const low = { id:"acme/duplicate:free", supported_parameters:["tools"], pricing:{prompt:"0",completion:"0"} };
    const high = { id:low.id, supported_parameters:["tools","reasoning"], reasoning_efforts:["low","medium","high"], pricing:{prompt:"0.000009",completion:"0.000010"} };
    const other = { id:"acme/unique:free",supported_parameters:["tools"], pricing:{prompt:"0",completion:"0"} };
    const chats = server([...(reverse?[high,low]:[low,high]),other]);
    const p = await create({ url: "https://openrouter.ai/api/v1", model: low.id });
    try {
      expect(p.models.options.map(option=>option.id)).toEqual([other.id]);
      expect(p.models.default).toBe("");
      expect(p.models.otherModels?.map(option=>option.id)).toContain(low.id);
      expect(await turn(p, low.id, "medium")).toMatchObject({ ok:false });
      expect(chats).toHaveLength(0);
      expect(await turn(p, other.id)).toMatchObject({ ok:true });
    } finally { await p.dispose(); }
  });

  it("never picks an ambiguous-only free catalog, and confirms the single-row replacement without stale metadata", async () => {
    const id = "acme/ambiguous:free";
    const rows = [
      { id, supported_parameters:["tools","reasoning"], reasoning_efforts:["medium"], pricing:{prompt:"0",completion:"0"} },
      { id, supported_parameters:["reasoning"], reasoning_efforts:["high"], pricing:{prompt:"0.000008",completion:"0.000009"} },
    ];
    const chats = server(rows);
    const p = await create({ url: "https://openrouter.ai/api/v1" });
    const selectable = () => ({ instanceId:"router", driverKind:"openai-compat", access:"api" as const, snapshot:{state:"available" as const,authenticated:true}, models:p.models });
    try {
      expect(p.models.options).toEqual([]);
      expect(p.models.otherModels).toEqual([{id,label:id,custom:true}]);
      expect(selectDefaultModelSelection([selectable()])).toEqual({instanceId:"",model:""});
      // A fresh account catalog can confirm the model again, without retaining either conflicting row.
      rows.splice(0,rows.length,{ id,supported_parameters:["tools"],reasoning_efforts:[],pricing:{prompt:"0",completion:"0"} });
      await p.refreshModels?.();
      expect(selectDefaultModelSelection([selectable()])).toEqual({ instanceId:"router", model:id });
      expect(p.models.options[0].variants).toBeUndefined();
      expect(p.models.options[0].tokenRates).toMatchObject({inputUsdPerMillion:0,outputUsdPerMillion:0});
      expect(await turn(p,id,"high")).toMatchObject({ok:true});
      expect(chats[0].reasoning).toBeUndefined();
    } finally { await p.dispose(); }
  });

  it("retains duplicate-model quarantine for saved bots through failed and incomplete refreshes until a single compatible row confirms it", async () => {
    const id = "acme/thinker";
    const plain = { id, supported_parameters:["tools"], pricing:{prompt:"0.000001",completion:"0.000002"} };
    const conflicted = { ...plain, supported_parameters:["tools","reasoning"], reasoning_efforts:["low","high"], pricing:{prompt:"0.000009",completion:"0.000010"} };
    const sibling = { ...plain, id:"acme/other" };
    let response = () => json({data:[plain,conflicted]});
    const chats = server([], () => response());
    // A bot may have its own saved model, without a configured provider-level model pin.
    const p = await create({url:"https://openrouter.ai/api/v1"});
    try {
      expect(p.models.options).toEqual([]);
      const incomplete = [
        () => json({ error:"temporary" },503),
        () => json({}),
        () => json({data:[]}),
        () => json({data:[sibling]}),
        () => json({data:[sibling,{...plain,architecture:{output_modalities:["image"]}}]}),
      ];
      for (const next of incomplete) {
        response = next;
        await p.refreshModels?.();
        expect(p.models.otherModels?.map(o=>o.id)).toContain(id);
        expect(p.models.options.some(o=>o.id===id)).toBe(false);
        expect(await turn(p,id,"high")).toMatchObject({ok:false});
      }
      expect(chats).toHaveLength(0);
      // Do not globally deny an intentional custom ID never observed in a conflicting catalog.
      expect(await turn(p,"acme/manual-never-listed")).toMatchObject({ok:true});
      expect(chats).toHaveLength(1);
      response = () => json({data:[plain]});
      await p.refreshModels?.();
      expect(p.models.otherModels?.some(o=>o.id===id) ?? false).toBe(false);
      expect(p.models.options.find(o=>o.id===id)).toMatchObject({tokenRates:{inputUsdPerMillion:1,outputUsdPerMillion:2}});
      expect(await turn(p,id,"high")).toMatchObject({ok:true});
      expect(chats).toHaveLength(2);
      expect(chats.at(-1)?.reasoning).toBeUndefined();
    } finally { await p.dispose(); }
  });

  it("withholds the catalog price on a forced route and preserves required reasoning parameters", async () => {
    const chats = server([{ id: "acme/thinker", supported_parameters:["tools","reasoning"], reasoning_efforts:["low","medium","high"], pricing:{prompt:"0.000001",completion:"0.000002"} }]);
    const instance=await create({ url:"https://openrouter.ai/api/v1",provider:"forced-provider" });
    try {
      expect(instance.models.options.find(row=>row.id==="acme/thinker")?.tokenRates).toBeUndefined();
      await turn(instance,"acme/thinker","high");
      expect(chats[0].provider).toEqual({require_parameters:true,order:["forced-provider"],allow_fallbacks:false});
      await turn(instance,"acme/thinker");
      expect(chats[1].provider).toEqual({order:["forced-provider"],allow_fallbacks:false});
      expect(chats[1].reasoning).toBeUndefined();
    } finally { await instance.dispose(); }
  });

  it("offers a compatible server the advertised control and sends its nested field", async () => {
    const chats = server([{ id: "gpt-5.2", supported_parameters: ["reasoning"] }]);
    const instance = await create({ url: "https://llm.example.test/v1" });
    try {
      expect(instance.adapter.capabilities.modelVariants).toBe(true);
      await turn(instance, "gpt-5.2", "high");
      expect(chats[0]).not.toHaveProperty("reasoning_effort");
      expect(chats[0]).toHaveProperty("reasoning", { effort: "high" });
    } finally { await instance.dispose(); }
  });
});
