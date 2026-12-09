import { describe, expect, it, vi } from "vitest";
import { openAITextContract, openAITextFingerprint } from "../../apps/ai-pilot/mobile-openai-direct.mjs";

const model = "fixture-text-2026-01-01";
const config = {enabled:true,model,maxOutput:100,policyHash:"a".repeat(64)};
const turn = {owner:"alice",sessionProof:"b".repeat(64),keyHash:"c".repeat(64),thread:"thread",id:"send",
  provider:"openai-direct",payer:"personal",model};
const messages = [{role:"system",content:"Answer briefly"},{role:"user",content:"Xin chào 👋"}];
const proof = openAITextFingerprint(config,turn,messages);
const start = () => openAITextContract(config,turn,messages,proof);
const choice = (delta,finish_reason=null) => ({index:0,delta,finish_reason});
const chunk = (choices,extra={}) => JSON.stringify({object:"chat.completion.chunk",id:"chatcmpl-fixture",model,choices,...extra});
const first = chunk([choice({role:"assistant",content:"Xin "})],{usage:null});
const last = chunk([choice({content:"chào",refusal:null},"stop")]);
const counts = {prompt_tokens:12,completion_tokens:5,total_tokens:17,
  prompt_tokens_details:{cached_tokens:4,audio_tokens:0},
  completion_tokens_details:{reasoning_tokens:2,audio_tokens:0,accepted_prediction_tokens:0,rejected_prediction_tokens:0}};
const usage = chunk([],{usage:counts});

describe("offline OpenAI direct text contract", () => {
  it("is closed by default and rejects routing, billing and input overrides", () => {
    for (const settings of [undefined,{}, {...config,enabled:false},{...config,enabled:"true"},
      {...config,endpoint:"https://fixture.invalid"},{...config,maxOutput:0},{...config,policyHash:null}])
      expect(() => openAITextFingerprint(settings,turn,messages)).toThrow("openai_direct_unavailable");
    for (const change of [{provider:"openrouter"},{payer:"managed"},{model:"other"},{keyHash:""},{sessionProof:null},{token:"fixture"}])
      expect(() => openAITextFingerprint(config,{...turn,...change},messages)).toThrow();
    for (const input of [[],[...messages,messages[0],messages[1]],[{role:"user",content:[{type:"image"}]}],
      [{role:"user",content:"x",tools:[]}],[{role:"user",content:"🧾".repeat(8193)}],Array(19).fill(messages[1])])
      expect(() => openAITextFingerprint(config,turn,input)).toThrow();
  });

  it("requires the same server admission across accounts, sessions, key rotations, policies and retries", () => {
    for (const change of [{owner:"bob"},{sessionProof:"d".repeat(64)},{keyHash:"e".repeat(64)},{thread:"other"},{id:"other"}])
      expect(() => openAITextContract(config,{...turn,...change},messages,proof)).toThrow();
    for (const change of [{maxOutput:99},{policyHash:"f".repeat(64)}])
      expect(() => openAITextContract({...config,...change},turn,messages,proof)).toThrow();
    expect(() => openAITextContract(config,turn,[{role:"user",content:"other"}],proof)).toThrow();
    expect(() => openAITextContract(config,turn,messages)).toThrow();
    expect(start().request.fingerprint).toBe(proof);
  });

  it("constructs one fixed request without network, credentials or desktop tools", () => {
    const fetch = vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("unexpected network"));
    try {
      const {request} = start();
      expect(request.endpoint).toBe("https://api.openai.com/v1/chat/completions");
      expect(JSON.parse(request.body)).toEqual({model,messages,max_completion_tokens:100,stream:true,
        stream_options:{include_usage:true},service_tier:"default",store:false,safety_identifier:expect.stringMatching(/^[a-f0-9]{64}$/)});
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });

  it("requires the final usage event and DONE, keeps token subsets separate and never reports a price", () => {
    const {accept} = start();
    expect(accept(first)).toMatchObject({text:"Xin "});
    expect(accept(last)).toMatchObject({text:"chào"});
    expect(accept(usage)).toEqual({kind:"usage"});
    expect(accept("[DONE]")).toEqual({kind:"complete",generation:"chatcmpl-fixture",fingerprint:proof,finish:"stop",
      usage:{input:12,output:5,cached:4,reasoning:2},billing:"unverified"});
    expect(() => accept("[DONE]")).toThrow();
  });

  it("preserves length and missing breakdowns without guessing zero or trusting a cost field", () => {
    const {accept} = start();
    accept(chunk([choice({content:"partial"},"length")]));
    accept(chunk([],{usage:{prompt_tokens:1,completion_tokens:2,total_tokens:3,cost:0}}));
    expect(accept("[DONE]")).toMatchObject({finish:"length",usage:{cached:null,reasoning:null},billing:"unverified"});
  });

  it("rejects non-text or malformed breakdowns and numbers rounded by JSON parsing", () => {
    for (const fields of [{audio_tokens:1},{prompt_tokens_details:"invalid"},{completion_tokens_details:[]},
      {prompt_tokens_details:{audio_tokens:1}},{completion_tokens_details:{audio_tokens:1}},
      {completion_tokens_details:{audio_tokens:"0"}},{completion_tokens_details:{accepted_prediction_tokens:1}},
      {prompt_tokens_details:{unknown_tokens:1}}]) {
      const {accept} = start();
      accept(last);
      expect(() => accept(chunk([],{usage:{...counts,...fields}}))).toThrow("openai_direct_unavailable");
    }
    for (const literal of ["12.00000000000000001","12.0","12e0"]) {
      const {accept} = start();
      accept(last);
      expect(() => accept(usage.replace('"prompt_tokens":12','"prompt_tokens":'+literal))).toThrow("openai_direct_unavailable");
    }
  });

  it("permanently rejects incomplete, conflicting, oversized and non-text event sequences", () => {
    for (const events of [[first,"[DONE]"],[last,"[DONE]"],[usage],[last,usage,usage],[last,last],
      [first,chunk([choice({content:"other"})],{id:"different"})],[chunk([choice({})],{model:"other"})],
      [chunk([choice({tool_calls:[{}]})])],[chunk([choice({refusal:"declined"})])],
      [chunk([choice({},"content_filter")])],[chunk([choice({}),choice({})])],
      [chunk([choice({content:"x".repeat(131073)})])],["private fixture error"],
      ...[{total_tokens:18},{completion_tokens:-1},{prompt_tokens_details:{cached_tokens:13}},
        {completion_tokens_details:{reasoning_tokens:6}},{completion_tokens:101,total_tokens:113}]
        .map(change => [last,chunk([],{usage:{...counts,...change}})])]) {
      const {accept} = start();
      expect(() => events.forEach(accept)).toThrow("openai_direct_unavailable");
      expect(() => accept(first)).toThrow();
    }
  });
});
