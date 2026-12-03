import { expect, it, vi } from "vitest";
import { digest } from "../../apps/ai-pilot/ledger.mjs";
import { openAITextFingerprint } from "../../apps/ai-pilot/mobile-openai-direct.mjs";
import { sendOpenAIText } from "../../apps/ai-pilot/mobile-openai-transport.mjs";

const key = "synthetic-fixture-only";
const config = {enabled:true,model:"fixture-snapshot",maxOutput:32,policyHash:"a".repeat(64)};
const current = {owner:"alice",sessionProof:"b".repeat(64),keyHash:digest(key),thread:"thread",id:"send",
  provider:"openai-direct",payer:"personal",model:config.model};
const messages = [{role:"user",content:"private fixture prompt"}];
const admittedFingerprint = openAITextFingerprint(config,current,messages);
const headers = {"content-type":"text/event-stream; charset=UTF-8"};
const frame = fields => "data: "+JSON.stringify({id:"chatcmpl-test",model:config.model,object:"chat.completion.chunk",...fields})+"\r\n\r\n";
const text = frame({choices:[{index:0,delta:{content:"Xin chào 👋"},finish_reason:"stop"}]});
const usage = frame({choices:[],usage:{prompt_tokens:2,completion_tokens:3,total_tokens:5}});
const done = "data: [DONE]\n\n";
const valid = ": heartbeat\r\n\r\n"+text+usage+done;
const run = options => sendOpenAIText({config,current,messages,admittedFingerprint,key,
  signal:new AbortController().signal,onDelta:()=>{},...options});
const unknown = "openai_direct_outcome_unknown";

it("requires an injected transport, the admitted scope, an active signal and the matching key before dispatch",async () => {
  const http = vi.fn();
  for (const options of [{http:undefined},{config:{}},{key:"other"},{current:{...current,owner:"bob"}},
    {current:{...current,payer:"managed"}},{messages:[]},{signal:AbortSignal.abort()},{timeoutMs:90001}])
    await expect(run({http,...options})).rejects.toThrow("openai_direct_unavailable");
  expect(http).not.toHaveBeenCalled();
});

it("sends once to the fixed origin and decodes split UTF-8, CRLF, comments and multiline data with backpressure",async () => {
  const calls = [], cancelled = vi.fn();
  const bytes = Buffer.from(valid.replace(',"choices"',',\r\ndata: "choices"'));
  const http = vi.fn(async () => new Response(new ReadableStream({
    start(c) { for (const byte of bytes) c.enqueue(Uint8Array.of(byte)); },
    cancel:cancelled,
  }),{headers}));
  const result = await run({http,onDelta:async event => { await Promise.resolve(); calls.push(event); }});
  expect(http).toHaveBeenCalledTimes(1);
  const [url,init] = http.mock.calls[0];
  expect(url).toBe("https://api.openai.com/v1/chat/completions");
  expect(init).toMatchObject({method:"POST",redirect:"error",credentials:"omit",cache:"no-store",
    headers:{authorization:"Bearer "+key,accept:"text/event-stream"}});
  expect(JSON.parse(init.body)).toMatchObject({messages,store:false,stream:true});
  expect(calls).toEqual([{kind:"delta",generation:"chatcmpl-test",text:"Xin chào 👋"}]);
  expect(result).toMatchObject({kind:"complete",fingerprint:admittedFingerprint,billing:"unverified",usage:{input:2,output:3}});
  expect(cancelled).toHaveBeenCalledOnce();
});

it("does not retry or surface request content, transport details, partial results or provider error bodies",async () => {
  const secret = key + messages[0].content;
  for (const response of [
    () => { throw Error(secret); },
    () => Response.redirect("https://fixture.invalid"),
    ...[401,429,503].map(status => () => new Response(secret,{status,headers})),
    () => new Response(valid),
    () => new Response(valid,{headers:{...headers,"content-length":"2097153"}}),
    () => new Response(Uint8Array.of(255,10),{headers}),
    ...[text+usage,text+done,"event: error\n"+valid,":".repeat(196609)+valid,
      (":"+"x".repeat(4096)+"\n\n").repeat(513)+valid,secret+"\n\n"].map(body=>()=>new Response(body,{headers})),
  ]) {
    const http = vi.fn(response);
    await expect(run({http})).rejects.toMatchObject({message:unknown,status:503});
    expect(http).toHaveBeenCalledOnce();
  }
  await expect(run({http:()=>new Response(valid,{headers}),onDelta:()=>{throw Error(secret);}})).rejects.toThrow(unknown);
});

it("bounds a fetch that ignores cancellation and discards its late body",async () => {
  const waiting = Promise.withResolvers(), cancelled = vi.fn(), onDelta = vi.fn();
  const http = vi.fn(()=>waiting.promise);
  await expect(run({http,onDelta,timeoutMs:20})).rejects.toThrow(unknown);
  expect(http.mock.calls[0][1].signal.aborted).toBe(true);
  waiting.resolve(new Response(new ReadableStream({cancel:cancelled}),{headers}));
  await vi.waitFor(()=>expect(cancelled).toHaveBeenCalledOnce());
  expect(onDelta).not.toHaveBeenCalled();
});

it.each(["read","callback"])("aborts during a stalled %s without waiting for the supplier",async stage => {
  const stop = new AbortController(), entered = Promise.withResolvers(), stalled = Promise.withResolvers();
  const cancelled = vi.fn();
  const http = vi.fn(()=>new Response(new ReadableStream({
    start(c) { if (stage === "callback") c.enqueue(Buffer.from(valid)); },
    pull() { if (stage === "read") entered.resolve(); },
    cancel:cancelled,
  }),{headers}));
  const pending = run({http,signal:stop.signal,onDelta:()=>{entered.resolve();return stalled.promise;}});
  await entered.promise;
  const body = http.mock.results[0].value.body;
  expect(body.locked).toBe(true);
  stop.abort(Error(key));
  await expect(pending).rejects.toThrow(unknown);
  expect(body.locked).toBe(false);
  expect(cancelled).toHaveBeenCalledOnce();
  expect(http).toHaveBeenCalledOnce();
  stalled.resolve();
});

it("signals the internal timeout to a paused consumer before it can publish a late delta",async () => {
  vi.useFakeTimers();
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), finished = Promise.withResolvers();
  const writes = [];
  const http = vi.fn(()=>new Response(valid,{headers}));
  try {
    const pending = run({http,timeoutMs:100,onDelta:async (event,signal) => {
      entered.resolve(signal);
      try {
        await release.promise;
        signal.throwIfAborted();
        writes.push(event.text);
      } finally { finished.resolve(); }
    }});
    const signal = await entered.promise;
    expect(signal).toBe(http.mock.calls[0][1].signal);
    expect(signal.aborted).toBe(false);
    const rejected = expect(pending).rejects.toThrow(unknown);
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(http.mock.results[0].value.body.locked).toBe(false);
    release.resolve();
    await finished.promise;
    expect(writes).toEqual([]);
    expect(http).toHaveBeenCalledOnce();
  } finally {
    release.resolve();
    vi.useRealTimers();
  }
});
