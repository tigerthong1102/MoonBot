import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { installPaidPlanChat } from "./paid-plan-chat.mjs";

const STATUS = { ready: true, plan: "plus", email: "paid@example.test", remaining: 8, ends: 1900000000000, next: 1890000000000,
  models: ["openrouter/auto", "anthropic/claude-fixture", "openai/gpt-fixture"], defaultModel: "openrouter/auto" };
const waitFor = async (predicate) => {
  const end = Date.now() + 2000;
  while (Date.now() < end) { if (predicate()) return; await new Promise((resolve) => setTimeout(resolve, 5)); }
  assert.fail("timed out waiting for paid plan frame");
};
function setup({ fetchImpl, timeoutMs = 180_000, accountPollMs = 250 } = {}) {
  const handlers = new Map();
  let saved = { accountToken: "acct_fixture_token", sessionId:"session-a", userId: "user-a", email: STATUS.email, cleanupPending: false };
  installPaidPlanChat({ ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) }, guard: (_name, handler) => handler,
    account: () => saved, fetchImpl: fetchImpl ?? (async () => Response.json(STATUS)), timeoutMs, accountPollMs });
  return { handlers, setAccount: (value) => { saved = value; } };
}
function sender() {
  const frames = [];
  return { frames, isDestroyed: () => false, send: (_channel, frame) => frames.push(frame) };
}
function input(streamId = "3cd28945-386c-4b09-b5ed-3c394d08d772") {
  return { id: "9cfa2e4c-e929-4b6e-83ba-a95d3f7b6dd4", streamId, accountId: "user-a", threadId: "thread-a", model: "openrouter/auto", text: "Hi" };
}
async function setupStream({ fetchImpl, ...options }) {
  const fixture = setup({ ...options, fetchImpl: (url, init) =>
    url.endsWith("/status") ? Response.json(STATUS) : fetchImpl(url, init) });
  const { sessionScope, plan, ends } = await fixture.handlers.get("paid-plan:status")({});
  return { ...fixture, input: { ...input(), sessionScope, plan, ends } };
}

test("paid plan status uses the saved bearer, fixed HTTPS origin and no redirects or cookies", async () => {
  const calls = [];
  const fixture = setup({ fetchImpl: async (...args) => { calls.push(args); return Response.json(STATUS); } });
  const {sessionScope, ...status} = await fixture.handlers.get("paid-plan:status")({});
  assert.ok(sessionScope && sessionScope !== "session-a");
  assert.deepEqual(status, { ...STATUS, accountId: "user-a" });
  assert.equal(calls[0][0], "https://billing.startupbot.ai/v1/plan/status");
  assert.equal(calls[0][1].redirect, "error");
  assert.equal(calls[0][1].credentials, "omit");
  assert.equal(calls[0][1].headers.Authorization, "Bearer acct_fixture_token");
  assert.equal(calls[0][1].body, "{}");
});

test("temporary plan holds block sends but retain the verified session until rechecked", async () => {
  let value = STATUS;
  const { handlers } = setup({ fetchImpl: async () => Response.json(value) });
  const status = () => handlers.get("paid-plan:status")({});
  const { sessionScope, plan, ends } = await status();
  for (const flag of ["paid", "pending", "review"]) {
    value = { ready: false, [flag]: true };
    await assert.rejects(status(), /unavailable/);
    assert.throws(() => handlers.get("paid-plan:start")({ sender: sender() }, { ...input(), sessionScope, plan, ends }), /unavailable/);
    value = STATUS;
    assert.equal((await status()).sessionScope, sessionScope);
  }
  value = { ready: false };
  assert.deepEqual(await status(), { ready: false });
  value = STATUS;
  assert.notEqual((await status()).sessionScope, sessionScope);
});

test("only a final, explicitly exhausted zero can arm a switch", async () => {
  let details = {remaining:0};
  const {handlers} = setup({fetchImpl:async()=>Response.json({...STATUS,...details})});
  const status = () => handlers.get("paid-plan:status")({});
  assert.equal((await status()).exhausted, undefined);
  for (const extra of [{remaining:0.01}, {exhausted:"yes"}, {pending:true}, {settling:true},
    {reconciling:true}, {reconciling:true,settling:false,receiptReview:false},
    {review:true}, {receiptReview:true}, {review:"unknown"}]) {
    details = {remaining:0, exhausted:true, ...extra};
    assert.equal((await status()).exhausted, undefined);
  }
  details = {remaining:0, exhausted:true};
  assert.equal((await status()).exhausted,true);
});

test("scoped monthly credit at zero authorizes one model send without forwarding amounts", async () => {
  const monthly = {...STATUS, remaining:0, creditAvailable:true, creditBalance:12345, chatScope:"a".repeat(64)};
  let value = monthly, drafts = 0;
  const {handlers} = setup({fetchImpl:async (url,init) => {
    if(url.endsWith("/status")) return Response.json(value);
    drafts++;
    assert.equal(JSON.parse(init.body).chatScope, monthly.chatScope);
    return new Response('{"text":"OK"}\n{"done":true}\n');
  }});
  const origin = sender();
  const refresh = () => handlers.get("paid-plan:status")({});
  const start = ({sessionScope,plan,ends}) => handlers.get("paid-plan:start")({sender:origin},{...input(),sessionScope,plan,ends});
  for(const extra of [{creditAvailable:"true"},{chatScope:undefined},{receiptReview:true},{settling:true},{exhausted:true},{reconciling:true}]){
    value={...monthly,...extra};
    const result = await refresh();
    assert.equal(result.creditAvailable,undefined);
    assert.throws(()=>start(result),/unavailable/);
  }
  value=monthly;
  const allowed=await refresh();
  assert.equal(allowed.creditAvailable,true);
  assert.equal(allowed.creditBalance,undefined);
  assert.equal(allowed.remaining,0);
  start(allowed);
  await waitFor(()=>origin.frames.some(frame=>frame.type==="done"));
  assert.equal(drafts,1);
});

test("a completed reply under reconciliation can be followed by one new paid turn", async () => {
  const balance = { reconciling:true, settling:false, receiptReview:false, remaining:91 };
  let status = balance, drafts = 0;
  const { handlers } = setup({ fetchImpl:async url => {
    if (url.endsWith("/status")) return Response.json({...STATUS, ...status});
    drafts++;
    return new Response('{"text":"OK"}\n{"done":true}\n');
  }});
  const refresh = () => handlers.get("paid-plan:status")({});
  const {sessionScope, plan, ends} = await refresh();
  const origin = sender();
  const start = () => handlers.get("paid-plan:start")({sender:origin}, {...input(),sessionScope,plan,ends});
  for (const extra of [{settling:true}, {settling:undefined}, {settling:"no"}, {pending:true}, {review:true},
    {receiptReview:true}, {receiptReview:"true"}, {receiptReview:null}, {receiptReview:undefined}, {reconciling:"unknown"}, {reconciling:null}, {remaining:0}]) {
    status = {...balance, ...extra};
    const held = await refresh();
    assert.equal(held.receiptReview, extra.receiptReview === true ? true : undefined);
    assert.equal(held.sessionScope, sessionScope);
    assert.throws(start, /unavailable/);
  }
  assert.equal(drafts, 0);
  status = balance;
  const clear = await refresh();
  assert.equal(clear.reconciling, true);
  assert.equal(clear.receiptReview, undefined);
  assert.ok(!clear.settling);
  start();
  await waitFor(() => origin.frames.some(frame => frame.type === "done"));
  assert.equal(drafts, 1);
});

test("the latest native status gates each attachment kind and only decoded data reaches billing", async () => {
  const jpeg = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAIDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAVAQEBAAAAAAAAAAAAAAAAAAAECP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AD60CH//2Q==";
  const docs = ["memo.txt\nHello"];
  const tooWide = Buffer.from(jpeg.slice(23),"base64");
  tooWide.writeUInt16BE(1601, tooWide.indexOf(Buffer.from([0xff,0xc0]))+7);
  let permissions = {};
  const started = [];
  const fixture = setup({fetchImpl:async(url, options) => {
    if (url.endsWith("/status")) return Response.json({...STATUS,...permissions});
    started.push(JSON.parse(options.body));
    return new Response('{"text":"OK"}\n{"done":true}\n');
  }});
  const verify = () => fixture.handlers.get("paid-plan:status")({});
  const {sessionScope,plan,ends} = await verify();
  const origin = sender();
  const send = (documents, images) => fixture.handlers.get("paid-plan:start")({sender:origin},{
    ...input(), sessionScope,plan,ends, attachments:{documents,images,path:"/ignored/local/path"},
  });
  assert.throws(()=>send(docs,[]), /attachment/);
  permissions = {attachments:true,images:"yes"};
  assert.equal((await verify()).attachments,true);
  assert.throws(()=>send(docs,[jpeg]), /attachment/);
  permissions = {images:true};
  assert.equal((await verify()).images,true);
  assert.throws(()=>send(docs,[]), /attachment/);
  for (const imageModels of [[], ["anthropic/claude-fixture"], ["openrouter/auto",null], "all", null]) {
    permissions = {images:true,attachments:true,imageModels};
    await verify();
    assert.throws(()=>send(docs,[jpeg]), /attachment/);
  }
  permissions = {images:true,attachments:true,imageModels:["openrouter/auto"]};
  await verify();
  for (const text of ["\0","  ","/local/path","/local/path\nbytes","file\n \n","memo\n"+"ệ".repeat(3400)]) {
    assert.throws(()=>send([text],[]), /attachment/);
  }
  for (const image of ["file:///local/image", "data:image/jpeg;base64,/9j/AAAA",
    jpeg.slice(0,23)+tooWide.toString("base64"), jpeg+"a".repeat(850000)]) {
    assert.throws(()=>send([], [image]), /attachment/);
  }
  assert.throws(()=>send(Array(11).fill(docs[0]),[]), /attachment/);
  assert.throws(()=>send([],Array(11).fill(jpeg)), /attachment/);
  assert.equal(started.length,0);
  send(docs,[jpeg]);
  await waitFor(()=>origin.frames.at(-1)?.type==="done");
  assert.deepEqual(started,[{id:input().id,model:input().model,text:"Hi",stream:true,attachments:{documents:docs,images:[jpeg]}}]);
});

test("subscription scope stays in the main process and rotates even with identical plan and expiry", async () => {
  const first = "a".repeat(64), replacement = "b".repeat(64), bodies = [];
  let grant = {...STATUS,chatScope:first};
  const { handlers } = setup({fetchImpl:async (url, options) => {
    if (url.endsWith("/status")) return Response.json(grant);
    bodies.push(JSON.parse(options.body));
    return new Response('{"text":"OK"}\n{"done":true}\n');
  }});
  const refresh = () => handlers.get("paid-plan:status")({});
  const origin = sender();
  const send = ({sessionScope,plan,ends}) => handlers.get("paid-plan:start")({sender:origin},
    {...input(),sessionScope,plan,ends,chatScope:replacement});
  const displayed = await refresh();
  assert.ok(!("chatScope" in displayed));
  assert.equal(displayed.canPrepare, false);
  const prepare = handlers.get("paid-plan:prepare");
  for (let i = 0; i < 6; i++) {
    assert.deepEqual(await prepare({}, {model: input().model}), {prepared:false});
  }
  assert.deepEqual(bodies, []);
  assert.equal((await refresh()).sessionScope, displayed.sessionScope);
  send(displayed);
  await waitFor(() => origin.frames.some(frame => frame.type === "done"));
  assert.equal(bodies[0].chatScope, first);
  grant = {...STATUS,chatScope:replacement};
  const updated = await refresh();
  assert.notEqual(updated.sessionScope, displayed.sessionScope);
  assert.throws(() => send(displayed), /changed/);
  assert.equal(bodies.length, 1);
  for (const invalid of ["a".repeat(63), "A".repeat(64), null, 42]) {
    grant = {...STATUS,chatScope:invalid};
    await assert.rejects(refresh(), /invalid plan/);
    assert.throws(() => send(updated), /unavailable/);
  }
  grant = STATUS;
  const legacy = await refresh();
  assert.notEqual(legacy.sessionScope, updated.sessionScope);
  assert.throws(() => send(updated), /changed/);
  send(legacy);
  await waitFor(() => origin.frames.filter(frame => frame.type === "done").length === 2);
  assert.ok(!("chatScope" in bodies[1]));
});

test("only the same verified session and billing period can continue a pending reply", async () => {
  let period = STATUS, offline = false, drafts = 0, signal;
  const fixture = setup({ accountPollMs: 10, fetchImpl: async (url, init) => {
    if (offline) throw new Error("offline");
    if (url.endsWith("/status")) return Response.json(period);
    drafts++;
    signal = init.signal;
    return new Response(new ReadableStream({}));
  } });
  const origin = sender();
  const status = () => fixture.handlers.get("paid-plan:status")({});
  const send = (fields) => fixture.handlers.get("paid-plan:start")({sender:origin}, {...input(), ...fields});
  assert.throws(() => send({}), /changed/);
  const { sessionScope, plan, ends } = await status();
  const previous = { sessionScope, plan, ends };
  send(previous);
  offline = true;
  await assert.rejects(status(), /offline/);
  offline = false;
  assert.equal((await status()).sessionScope, sessionScope);
  assert.equal(signal.aborted, false);
  period = { ...STATUS, plan:"max", ends:ends + 86400000 };
  assert.equal((await status()).sessionScope, sessionScope);
  await waitFor(() => origin.frames.some(frame => frame.type === "error"));
  assert.equal(origin.frames.at(-1).reason, "owner_changed");
  assert.equal(signal.aborted, true);
  assert.throws(() => send(previous), /changed/);
  fixture.setAccount({accountToken:"acct_fixture_token", sessionId:"session-new", userId:"user-a", email:STATUS.email});
  assert.notEqual((await status()).sessionScope, sessionScope);
  assert.throws(() => send({...previous, plan:period.plan, ends:period.ends}), /changed/);
  assert.equal(drafts, 1);
});

test("the sender receives partial NDJSON text before the response completes, then exactly one done frame", async () => {
  let streamController;
  const fetchCalls = [];
  const fixture = await setupStream({ fetchImpl: async (...args) => {
    fetchCalls.push(args);
    return new Response(new ReadableStream({ start(controller) { streamController = controller; } }), { headers: { "content-type": "application/x-ndjson" } });
  } });
  const origin = sender(), other = sender();
  const accepted = await fixture.handlers.get("paid-plan:start")({ sender: origin }, fixture.input);
  assert.equal(accepted.accountId, "user-a");
  await waitFor(() => Boolean(streamController));
  streamController.enqueue(new TextEncoder().encode('{"text":"first "}\n'));
  await waitFor(() => origin.frames.some((frame) => frame.type === "delta"));
  assert.deepEqual(origin.frames.map((frame) => [frame.type, frame.delta]), [["delta", "first "]]);
  assert.equal(other.frames.length, 0, "no frame reaches a different webContents");
  streamController.enqueue(new TextEncoder().encode('{"text":"answer"}\n{"done":true,"model":"anthropic/fixture"}\n'));
  streamController.close();
  await waitFor(() => origin.frames.some((frame) => frame.type === "done"));
  assert.deepEqual(origin.frames.map((frame) => frame.type), ["delta", "delta", "done"]);
  assert.equal(origin.frames[1].delta, "answer");
  assert.equal(origin.frames[2].model, "anthropic/fixture");
  assert.equal(fetchCalls[0][0], "https://billing.startupbot.ai/v1/plan/draft");
  assert.deepEqual(JSON.parse(fetchCalls[0][1].body), { id: input().id, model: "openrouter/auto", text: "Hi", stream: true });
  assert.equal(fetchCalls[0][1].signal.aborted, false);
});

test("NDJSON line limits are independent of how the response is chunked", async () => {
  const parts = ["x".repeat(32_768), "y".repeat(32_768)];
  const encode = text => JSON.stringify({ text }) + "\n";
  const done = '{"done":true}\n';
  const lines = parts.map(encode);
  const over = encode("x".repeat(64_000));
  for (const [chunks, valid] of [
    [[...lines, done], true],
    [[lines.join("") + done], true],
    [[lines[0] + lines[1].slice(0, -2), lines[1].slice(-2) + done], true],
    [[over + done], false],
    [[over.slice(0, 32_000), over.slice(32_000) + done], false],
    [[over.slice(0, -1)], false],
  ]) {
    let calls = 0;
    const fixture = await setupStream({ fetchImpl: async () => {
      calls++;
      return new Response(new ReadableStream({ start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      } }), { headers: { "content-type": "application/x-ndjson" } });
    } });
    const origin = sender();
    await fixture.handlers.get("paid-plan:start")({ sender: origin }, fixture.input);
    await waitFor(() => origin.frames.some(frame => frame.type !== "delta"));
    assert.equal(calls, 1);
    assert.deepEqual(origin.frames.map(frame => frame.type), valid ? ["delta", "delta", "done"] : ["error"]);
    if (valid) assert.deepEqual(origin.frames.slice(0, 2).map(frame => frame.delta), parts);
    else assert.equal(origin.frames[0].reason, "failed");
  }
});

test("account changes abort the stream, discard later frames, and never route events to a replacement account window", async () => {
  let streamController, cancelled = false;
  const fixture = await setupStream({ accountPollMs: 10, fetchImpl: async () => new Response(new ReadableStream({
    start(controller) { streamController = controller; }, cancel() { cancelled = true; },
  }), { headers: { "content-type": "application/x-ndjson" } }) });
  const origin = sender();
  await fixture.handlers.get("paid-plan:start")({ sender: origin }, fixture.input);
  await waitFor(() => Boolean(streamController));
  streamController.enqueue(new TextEncoder().encode('{"text":"partial "}\n'));
  await waitFor(() => origin.frames.some((frame) => frame.type === "delta"));
  fixture.setAccount({ accountToken: "acct-other", userId: "user-b", cleanupPending: false });
  await waitFor(() => origin.frames.some((frame) => frame.type === "error"));
  assert.equal(origin.frames.at(-1).reason, "owner_changed");
  assert.equal(cancelled, true);
  assert.equal(origin.frames.some((frame) => frame.type === "done"), false);
});

test("timeouts abort a stalled stream and identify the terminal frame", async () => {
  let cancelled = false;
  const fixture = await setupStream({ timeoutMs: 15, fetchImpl: async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }),
    { headers: { "content-type": "application/x-ndjson" } }) });
  const origin = sender();
  await fixture.handlers.get("paid-plan:start")({ sender: origin }, fixture.input);
  await waitFor(() => origin.frames.some((frame) => frame.type === "error"));
  assert.equal(origin.frames.at(-1).reason, "timeout");
  assert.equal(cancelled, true);
});

test("no account or pending account cleanup sends no billing request", async () => {
  let calls = 0;
  const fixture = setup({ fetchImpl: async () => { calls++; return Response.json(STATUS); } });
  fixture.setAccount({ accountToken: "acct_fixture_token", userId: "user-a", cleanupPending: true });
  assert.deepEqual(await fixture.handlers.get("paid-plan:status")({}), { ready: false });
  assert.throws(() => fixture.handlers.get("paid-plan:start")({ sender: sender() }, input()), /Sign in/);
  assert.equal(calls, 0);
});

test("a newer status fences stale composers even within the same billing period", async () => {
  let status = STATUS, drafts = 0;
  const fixture = setup({fetchImpl: async url => {
    if (url.endsWith("/status")) return Response.json(status);
    drafts++;
    return new Response('{"text":"OK"}\n{"done":true}\n');
  }});
  const refresh = fixture.handlers.get("paid-plan:status");
  const {sessionScope,plan,ends} = await refresh({});
  const send = () => fixture.handlers.get("paid-plan:start")({sender:sender()}, {...input(),sessionScope,plan,ends});
  for (const changed of [{remaining:0},{receiptReview:true},{pending:true},{settling:true},{models:["openai/gpt-fixture"]}]) {
    status = {...STATUS,...changed};
    await refresh({});
    assert.throws(send,/unavailable/);
  }
  assert.equal(drafts,0);
});

test("model preparation sends only model metadata and deduplicates repeated picks", async () => {
  const calls = [];
  const fixture = setup({ fetchImpl: async (...args) => { calls.push(args); return Response.json({ prepared: true, internal: "private" }); } });
  assert.deepEqual(await fixture.handlers.get("paid-plan:prepare")({}, { model: "openrouter/auto" }), { prepared: true });
  await fixture.handlers.get("paid-plan:prepare")({}, { model: "openrouter/auto" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "https://billing.startupbot.ai/v1/plan/draft");
  assert.deepEqual(JSON.parse(calls[0][1].body), { prepare: true, model: "openrouter/auto" });
  assert.equal(calls[0][1].headers.Authorization, "Bearer acct_fixture_token");
  assert.equal(calls[0][1].redirect, "error");
  assert.equal(calls[0][1].credentials, "omit");
});

test("failed model preparation can be retried", async () => {
  let calls = 0;
  const fixture = setup({ fetchImpl: async () => { calls++; return calls === 1 ? new Response("unavailable", { status: 503 }) : Response.json({ ready: true }); } });
  await assert.rejects(fixture.handlers.get("paid-plan:prepare")({}, { model: "openrouter/auto" }));
  await fixture.handlers.get("paid-plan:prepare")({}, { model: "openrouter/auto" });
  assert.equal(calls, 2);
});

test("only a complete standalone size rejection proves the request was not sent to a model", async () => {
  const rejected = '{"error":"too_large"}\n';
  const ndjson = "application/x-ndjson; charset=utf-8";
  for (const [body, type, expected] of [
    [rejected, ndjson, "too_large"],
    ['{"text":"partial"}\n' + rejected, ndjson, "failed"],
    [rejected + '{"text":"late"}\n', ndjson, "failed"],
    [rejected + rejected, ndjson, "failed"],
    ['{"error":"too_large","done":true}\n', ndjson, "failed"],
    [rejected.trim(), ndjson, "failed"],
    [rejected, "application/json", "failed"],
  ]) {
    const fixture = await setupStream({fetchImpl: async () => new Response(body, {headers:{"content-type":type}})});
    const origin = sender();
    await fixture.handlers.get("paid-plan:start")({sender:origin}, fixture.input);
    await waitFor(() => origin.frames.some(f => f.type === "error"));
    assert.deepEqual(origin.frames.filter(f => f.type !== "delta").map(f => f.reason), [expected]);
  }
});

test("an unfinished size rejection remains unconfirmed on timeout", async () => {
  const fixture = await setupStream({timeoutMs:60, fetchImpl:async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"error":"too_large"}\n')); }
  }), {headers:{"content-type":"application/x-ndjson"}})});
  const origin = sender();
  await fixture.handlers.get("paid-plan:start")({sender:origin}, fixture.input);
  await waitFor(() => origin.frames.some(f => f.type === "error"));
  assert.deepEqual(origin.frames.map(f => f.reason), ["timeout"]);
});

test("empty, duplicate or malformed final frames fail once without replay", async () => {
  for (const parts of [[{done:true}], [{text:"   "},{done:true}], [{text:"Hi"},{done:true},{done:true}], [{text:"Hi"},{done:true},{text:"late"}], [{text:"Hi",done:true}], [{text:"Hi"}]]) {
    let count = 0;
    const fixture = await setupStream({fetchImpl: async () => {
      count++;
      return new Response(parts.map(f => JSON.stringify(f)).join("\n") + "\n");
    }});
    const origin = sender();
    await fixture.handlers.get("paid-plan:start")({sender:origin}, fixture.input);
    await waitFor(() => origin.frames.some(f => f.type === "error"));
    assert.equal(count, 1);
    assert.deepEqual(origin.frames.filter(f => f.type !== "delta").map(f => f.type), ["error"]);
    assert.ok(!origin.frames.some(f => f.delta === "late"));
  }
});

test("a missing EOF after done always unlocks the composer on timeout", async () => {
  const fixture = await setupStream({timeoutMs: 60,fetchImpl: async () => new Response(new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode('{"text":"Hi"}\n{"done":true}\n')); }
  }))});
  const origin = sender();
  await fixture.handlers.get("paid-plan:start")({sender:origin}, fixture.input);
  await waitFor(() => origin.frames.some(f => f.type === "error"));
  assert.equal(origin.frames.at(-1).reason, "timeout");
  assert.deepEqual(origin.frames.map(f=>f.type), ["delta","error"]);
});

test("a legacy sign-in or a different billing email never produces a paid snapshot", async () => {
  const fixture = setup();
  for (const saved of [{ requiresSignIn: true }, { userId: "user-a", email: "other@example.test", accountToken: "synthetic" }]) {
    fixture.setAccount(saved);
    assert.deepEqual(await fixture.handlers.get("paid-plan:status")({}), { ready: false, requiresSignIn: true });
  }
  for (const status of [401, 403]) {
    const expired = setup({ fetchImpl: async () => Response.json({ ready: false }, { status }) });
    assert.deepEqual(await expired.handlers.get("paid-plan:status")({}),
      status === 401 ? { ready: false, requiresSignIn: true } : { ready: false });
  }
});

test("serialized JSON stays within the native endpoint limit, dropping oldest complete pairs first", async () => {
  for (const character of ["A", "漢", "ệ", "\u0001"]) {
    const calls = [];
    const fixture = await setupStream({ fetchImpl: async (_url, options) => {
      calls.push(options.body);
      return new Response('{"text":"OK"}\n{"done":true}\n');
    } });
    const origin = sender();
    const history = Array.from({length: 42}, (_, i) => ({ question: String(i) + character.repeat(450), answer: character.repeat(850) }));
    const text = character.repeat(1000);
    await fixture.handlers.get("paid-plan:start")({ sender: origin }, { ...fixture.input, text, history });
    await waitFor(() => origin.frames.at(-1)?.type === "done");
    assert.equal(calls.length, 1);
    assert.ok(Buffer.byteLength(calls[0]) <= 65536);
    const body = JSON.parse(calls[0]);
    assert.equal(body.text, text);
    assert.ok(body.history.length > 3);
    assert.deepEqual(body.history, history.slice(-body.history.length));
    if (body.history.length < history.length) {
      assert.equal(origin.frames.at(-1).historyTruncated, true);
      assert.ok(Buffer.byteLength(JSON.stringify({...body, history: history.slice(-body.history.length - 1)})) > 65536);
    }
  }
});

test("rejects locally before accepting a draft that cannot be submitted", async () => {
  let calls = 0;
  const fixture = await setupStream({ fetchImpl: async () => { calls++; return Response.json({}); } });
  const origin = sender();
  for (const fields of [{ text: "x".repeat(1001) }, { text: " " }, { model: "invalid" }, { id: "bad" },
    { history: [{ question: "q", answer: "a".repeat(100001) }] }, { history: Array.from({ length: 4 }) }]) {
    assert.throws(() => fixture.handlers.get("paid-plan:start")({ sender: origin }, { ...fixture.input, ...fields }));
  }
  assert.equal(calls, 0);
  assert.deepEqual(origin.frames, []);
});

test("accepts approved route identifiers including aliases, variants and plus signs", async () => {
  const models = ["~test/model-latest", "test/m+v:tee", "test/" + "a".repeat(251)];
  const fixture = setup({ fetchImpl: async () => Response.json({ ...STATUS, models }) });
  assert.deepEqual((await fixture.handlers.get("paid-plan:status")({})).models, models);
});

test("navigation to another page cancels pending output before it can reach the next renderer", async () => {
  const origin = Object.assign(new EventEmitter(), sender());
  let signal;
  const fixture = await setupStream({ fetchImpl: async (_url, options) => {
    signal = options.signal;
    return new Response(new ReadableStream({}));
  } });
  await fixture.handlers.get("paid-plan:start")({ sender: origin }, fixture.input);
  origin.emit("did-start-navigation", {}, { isMainFrame: false, isSameDocument: false });
  origin.emit("did-start-navigation", {}, { isMainFrame: true, isSameDocument: true });
  assert.equal(signal.aborted, false);
  origin.emit("did-start-navigation", {}, { isMainFrame: true, isSameDocument: false });
  assert.equal(signal.aborted, true);
  await waitFor(() => origin.listenerCount("destroyed") === 0);
  assert.equal(origin.listenerCount("did-start-navigation"), 0);
  assert.deepEqual(origin.frames, []);
});


test("Smart Auto is preferred across all six verified plans, never invented for a missing route", async () => {
  for (const plan of ["starter","plus","pro","super","max","ultra"]) {
    const status = {...STATUS, plan, defaultModel: "anthropic/claude-fixture"};
    const fixture = setup({fetchImpl: async () => Response.json(status)});
    const response = await fixture.handlers.get("paid-plan:status")({});
    assert.equal(response.plan, plan);
    assert.equal(response.defaultModel, "openrouter/auto");
    status.models = ["anthropic/claude-fixture"];
    assert.equal((await fixture.handlers.get("paid-plan:status")({})).defaultModel, status.models[0]);
  }
});

test("an explicit length outcome with no visible text terminates once, without a retry", async () => {
  let calls = 0;
  const fixture = await setupStream({fetchImpl:async()=>{calls++;return new Response('{"done":true,"truncated":true}\n')}});
  const origin = sender();
  await fixture.handlers.get("paid-plan:start")({sender:origin}, fixture.input);
  await waitFor(()=>origin.frames.length > 0);
  assert.equal(origin.frames[0].type, "done");
  assert.equal(origin.frames[0].truncated, true);
  assert.equal(calls, 1);
});

test("a failed refresh fences previously approved windows until the next verified status", async () => {
  for (const failure of [() => new Response(null,{status:503}), () => new Response("{")]) {
    let offline = false, drafts = 0;
    const fixture = setup({fetchImpl: async url => {
      if (url.endsWith("/status")) return offline ? failure() : Response.json(STATUS);
      drafts++;
      return new Response('{"text":"OK"}\n{"done":true}\n');
    }});
    const status = fixture.handlers.get("paid-plan:status");
    const {sessionScope,plan,ends} = await status({});
    const send = () => fixture.handlers.get("paid-plan:start")({sender:sender()}, {...input(),sessionScope,plan,ends});
    offline = true;
    await assert.rejects(status({}));
    assert.throws(send,/unavailable/);
    assert.equal(drafts,0);
    offline = false;
    assert.equal((await status({})).sessionScope,sessionScope);
    await send();
    await waitFor(() => drafts === 1);
  }
});

test("desktop preserves explicit renewal on every tier without assuming that Plus is prepaid", async () => {
  for (const autoRenew of [true, false, null, undefined, "false"]) {
    const { handlers } = setup({ fetchImpl: async () => Response.json({ ...STATUS, autoRenew }) });
    const result = await handlers.get("paid-plan:status")({});
    assert.equal(result.autoRenew, typeof autoRenew === "boolean" ? autoRenew : undefined);
  }
});
