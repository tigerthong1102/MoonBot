import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeMcpServer } from "../../server/mcp-probe.ts";
import { describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { batchProvider } from "../../skills/ken-operations/batch-provider.mjs";
import { batchService } from "../../skills/ken-operations/batch-policy.mjs";

const hour = 3600000;
const now = Date.UTC(2026, 0, 1);
const iso = n => new Date(now + n * hour).toISOString().replace(".000Z", "Z");
const policy = { workspace: "test", bot: "ken", provider:"openai", model:"chosen", key:"fixture",
  expires: now+72*hour, reviewHours:2, mode:"auto", dailyLimit:1, maxOutput:4096 };
const task = { job:"period-1", model:"chosen", preference:"auto", deadline:iso(28), usefulUntil:iso(30),
  urgent:false, independent:true, needsTools:false, interactive:false };
const request = { ...task, inputs:["one","two"] };

function setup(t, provider = { submit: vi.fn(async () => "batch-1") }) {
  const db = new DatabaseSync(":memory:");
  t.onTestFinished(() => db.close());
  let at = now;
  return { client: (settings={}) => batchService(db,{...policy,...settings},provider,()=>at),
    change: n => { at = now + n*hour; }, provider, db };
}
describe("Ken's deferred work", () => {
  it("uses only the approved model, latency, owner preference, and freshness window",async t=>{
    const {client,provider} = setup(t);
    expect(await client()("assess_batch",task)).toMatchObject({state:"eligible",standardTokenDiscountPercent:50});
    for (const change of [{preference:"now"},{deadline:iso(25)},{usefulUntil:iso(25)},{interactive:true},
      {urgent:true},{independent:false},{model:"faster"},{needsTools:true},{usefulUntil:"tomorrow"},{urgent:0}]) {
      expect(await client()("submit_batch",{...request,...change})).toMatchObject({state:"not_submitted"});
    }
    for(const config of [{mode:"off"},{mode:"manual"},{key:""},{expires:now+hour}])
      expect(await client(config)("submit_batch",request)).toMatchObject({state:"not_submitted"});
    expect(provider.submit).not.toHaveBeenCalled();
    expect(await client({mode:"manual"})("submit_batch",{...request,preference:"batch"})).toMatchObject({state:"not_submitted"});
    expect(await client({mode:"manual",approvedJob:task.job})("submit_batch",{...request,preference:"batch"})).toMatchObject({state:"not_submitted"});
    expect(provider.submit).not.toHaveBeenCalled();
    await expect(client()("submit_batch",{...request,invalid:"extra"})).rejects.toThrow();
    await expect(client()("submit_batch",{...request,inputs:[""]})).rejects.toThrow();
  });
  it("requires a local preview and binds manual consent to the exact work, bot, budget and delivery window", async t => {
    const { client, provider, change, db } = setup(t);
    const model = "gpt-6.3-astra";
    const manual = { mode:"manual", model, storedBackground:true };
    const work = { ...request, preference:"batch", model, inputs:["Sổ kho 1", "Sổ kho 2"] };
    const preview = await client(manual)("assess_batch", work);
    expect(preview).toMatchObject({ state:"not_submitted", charged:false, reason:"owner_approval_required",
      route:"batch", windowHours:24, approval:expect.stringMatching(/^v1:[a-f0-9]{64}$/) });
    expect(JSON.stringify(preview)).not.toMatch(/Sổ kho|fixture/);
    const approved = { ...manual, approvedJob:preview.approval };
    expect(await client(approved)("assess_batch", { ...task, preference:"batch", model })).toMatchObject({ state:"not_submitted" });
    await expect(client(manual)("assess_batch", { ...work, inputs:[""] })).rejects.toThrow();
    for (const patch of [{ job:"next" }, { inputs:["Sổ kho 1 ", "Sổ kho 2"] }, { inputs:work.inputs.toReversed() },
      { deadline:iso(29) }, { usefulUntil:iso(31) }, { preference:"auto" }, { urgent:true }, { interactive:true }]) {
      expect(await client(approved)("submit_batch", { ...work, ...patch })).toMatchObject({ state:"not_submitted" });
    }
    for (const patch of [{ provider:"anthropic" }, { workspace:"another" }, { bot:"assistant" }, { maxOutput:8192 },
      { reviewHours:3 }, { dailyLimit:2 }, { expires:now+80*hour }, { storedBackground:false }, { model:"chosen" }]) {
      const config = { ...approved, ...patch };
      expect(await client(config)("submit_batch", { ...work, model:config.model })).toMatchObject({ state:"not_submitted" });
    }
    const one = { ...work, inputs:["First"] };
    const earlier = await client(manual)("assess_batch", one);
    change(3);
    expect(await client({ ...manual, approvedJob:earlier.approval })("submit_batch", one)).toMatchObject({ state:"not_submitted" });
    expect(db.prepare("SELECT count(*) n FROM ken_batches").get().n).toBe(0);
    expect(provider.submit).not.toHaveBeenCalled();
    change(0);
    expect(await client(approved)("assess_batch", work)).toMatchObject({ state:"eligible" });
    const result = await client(approved)("submit_batch", work);
    expect(result.state).toBe("pending");
    expect(await client(approved)("submit_batch", work)).toEqual(result);
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(provider.submit.mock.calls[0][0].map(it => it.text)).toEqual(work.inputs);
    expect(JSON.stringify(db.prepare("SELECT * FROM ken_batches").all())).not.toMatch(/Sổ kho|fixture/);
  });

  it("survives restart, isolates company and bot, and never repeats a paid submission on a lost response",async t=>{
    const {client,provider,db}=setup(t);
    provider.submit.mockRejectedValueOnce(Error("lost"));
    const results=await Promise.all([client()("submit_batch",request),client()("submit_batch",request)]);
    expect(results.map(x=>x.state)).toEqual(["unknown","unknown"]);
    expect(await client()("submit_batch",request)).toMatchObject({state:"unknown"});
    expect(await client()("submit_batch",{...request,inputs:["changed"]})).toEqual({state:"conflict"});
    expect(await client()("submit_batch",{...request,job:"next"})).toMatchObject({reason:"daily_limit"});
    expect(await client()("pending_batches",{})).toMatchObject({jobs:[{job:task.job}]});
    for(const config of [{workspace:"different"},{bot:"different"},{provider:"anthropic"}])
      expect(await client(config)("check_batch",{job:task.job})).toEqual({state:"missing"});
    expect(provider.submit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(db.prepare("SELECT * FROM ken_batches").all())).not.toMatch(/"one"|"two"|fixture/);
  });
  it("keeps an uncertain charge discoverable after cutoff, including previously marked stale jobs",async t=>{
    const {client,provider,change,db}=setup(t);
    provider.submit.mockRejectedValueOnce(Error("lost receipt"));
    expect(await client()("submit_batch",request)).toMatchObject({state:"unknown"});
    change(29);
    const stale={state:"stale",job:task.job,reconcile:true};
    for(const saved of ["unknown","stale"]) {
      db.prepare("UPDATE ken_batches SET state=?").run(saved);
      expect(await client()("pending_batches",{})).toMatchObject({jobs:[stale]});
      expect(await client()("check_batch",{job:task.job})).toMatchObject(stale);
      expect(await client()("pending_batches",{})).toMatchObject({jobs:[stale]});
      expect(await client({bot:"other"})("pending_batches",{})).toEqual({jobs:[]});
      expect(await client()("submit_batch",request)).toMatchObject(stale);
      expect(db.prepare("SELECT state FROM ken_batches").get().state).toBe(saved);
    }
    expect(provider.submit).toHaveBeenCalledTimes(1);
  });
  it("never reports unpaid work for an uncertain or accepted job when access is withdrawn",async t=>{
    const {client,provider}=setup(t);
    provider.submit.mockRejectedValueOnce(Error("no confirmation"));
    for(const bot of ["uncertain","accepted"]){
      const outcome=await client({bot})("submit_batch",request);
      expect(outcome.state).toBe(bot==="uncertain"?"unknown":"pending");
      for(const revoked of [{key:""},{expires:now}]){
        for(const name of ["assess_batch","submit_batch"]) {
          expect(await client({bot,...revoked})(name,name==="assess_batch"?task:request)).toEqual({state:"renew_access"});
        }
      }
      expect(await client({bot})("submit_batch",request)).toEqual(outcome);
    }
    expect(provider.submit).toHaveBeenCalledTimes(2);
  });
  it("checks again after provider delay and never uses stale content",async t=>{
    const provider={submit:vi.fn(async()=>"job"),read:vi.fn(async()=>({state:"completed",text:"old"}))};
    const {client,change}=setup(t,provider);
    const run=client();
    expect((await run("submit_batch",request)).note).toMatch(/Batch AI.*24 h.*50%/);
    expect(await client({expires:now})("check_batch",{job:task.job})).toEqual({state:"renew_access"});
    change(29);
    expect(await run("check_batch",{job:task.job})).toMatchObject({state:"stale"});
    expect(provider.read).not.toHaveBeenCalled();
  });
  it("uploads only to OpenAI, does not stream and matches out-of-order results to each input",async t=>{
    const paths=[];
    let items;
    const provider=batchProvider(policy,async(url,opts)=>{
      expect(opts.redirect).toBe("error");
      paths.push(url.replace("https://api.openai.com/v1/",""));
      if(url.endsWith("/files")) {
        items=(await opts.body.get("file").text()).trim().split("\n").map(line=>JSON.parse(line));
        expect(items.map(i=>i.body.input)).toEqual(request.inputs);
        expect(items[0].body).toEqual({model:"chosen",input:"one",store:false,max_output_tokens:4096});
        return Response.json({id:"file-1"});
      }
      if(url.endsWith("/batches")) {
        const body=JSON.parse(opts.body);
        expect(body.completion_window).toBe("24h");
        return Response.json({...body,id:"batch-1"});
      }
      if(url.endsWith("/batch-1")) return Response.json({id:"batch-1",status:"completed",output_file_id:"out-1"});
      return new Response(items.slice().reverse().map(i=>JSON.stringify({custom_id:i.custom_id,response:{
        status_code:200,body:{status:"completed",model:"chosen",output:[{role:"assistant",type:"message",
          content:[{type:"output_text",text:i.body.input+"!"}]}]}}})).join("\n"));
    });
    const {client}=setup(t,provider);
    const receipt=await client()("submit_batch",request);
    expect(await client()("submit_batch",request)).toEqual(receipt);
    expect(await client()("check_batch",{job:task.job})).toMatchObject({state:"completed",results:[{text:"one!"},{text:"two!"}]});
    expect(paths).toEqual(["files","batches","batches/batch-1","files/out-1/content"]);
    expect(await client()("pending_batches",{})).toEqual({jobs:[]});
  });
  it("keeps Claude work on Claude, distinguishes a pending job and refuses incomplete results",async()=>{
    const send=vi.fn().mockResolvedValueOnce(Response.json({id:"claude_1"}))
      .mockResolvedValueOnce(Response.json({id:"claude_1",processing_status:"in_progress"}))
      .mockResolvedValueOnce(Response.json({id:"claude_1",processing_status:"ended",results_url:"https://invalid.example/"}))
      .mockResolvedValueOnce(Response.json({custom_id:"b",result:{type:"succeeded",message:{
        model:"chosen",stop_reason:"max_tokens",content:[{type:"text",text:"cut off"}]}}}));
    const batch=batchProvider({...policy,provider:"anthropic"},send);
    const id=await batch.submit([{id:"a",text:"one"},{id:"b",text:"two"}]);
    expect(await batch.read(id,["a","b"])).toEqual({state:"pending"});
    expect(await batch.read(id,["a","b"])).toEqual({state:"incomplete",results:[{state:"incomplete"},{state:"incomplete"}]});
    expect(send.mock.calls.at(-1)[0]).toBe("https://api.anthropic.com/v1/messages/batches/claude_1/results");
    const body=JSON.parse(send.mock.calls[0][1].body);
    expect(body.requests[0].params.model).toBe("chosen");
  });
  it("rejects unrelated and duplicate result IDs",async()=>{
    for (const rows of [["other"],["a","a"]]) {
      const send=vi.fn().mockResolvedValueOnce(Response.json({id:"job",status:"completed",output_file_id:"out"}))
        .mockResolvedValueOnce(new Response(rows.map(custom_id=>JSON.stringify({custom_id})).join("\n")));
      await expect(batchProvider(policy,send).read("job",["a"])).rejects.toThrow();
    }
  });
});

describe("provider policies and delayed delivery", () => {
  it("probes StartupBot's MCP connection, keeps off disabled and survives reopening the journal", async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "ken-batch-")));
    t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const args = [join(process.cwd(), "skills", "ken-operations", "batch.mjs"), join(dir, "jobs.sqlite"),
      "company", "ken", "openai", "chosen", "off", String(Date.now()+72*hour), "1", "4096", "3"];
    const probe = await probeMcpServer({ command: process.execPath, args, env: {}, enabled: false }, 8000);
    expect(probe.ok).toBe(true);
    expect(probe.tools.map(tool => tool.name).sort())
      .toEqual(["assess_batch", "batch_settings", "check_batch", "pending_batches", "submit_batch"]);
    const call = (name, fields, approvedJob = "") => {
      const input = JSON.stringify({ jsonrpc:"2.0", method:"tools/call", id:1, params:{ name, arguments:fields } })+"\n";
      const res = spawnSync(process.execPath, args, { input, encoding:"utf8", timeout:5000, env:{...process.env,KEN_BATCH_API_KEY:args[6] === "manual" ? "fixture" : "",KEN_BATCH_APPROVED_JOB:approvedJob} });
      expect(res.status).toBe(0);
      expect(res.stdout).not.toContain(dir);
      return JSON.parse(JSON.parse(res.stdout).result.content[0].text);
    };
    expect(call("submit_batch", request)).toMatchObject({ state:"not_submitted", reason:"owner_prefers_immediate" });
    expect(call("batch_settings", {})).toMatchObject({ mode:"off", active:false, model:"chosen" });
    args[6] = "manual";
    const end = new Date(Date.now()+48*hour).toISOString().slice(0, 19) + "Z";
    const work = { ...request, preference:"batch", deadline:end, usefulUntil:end };
    const preview = call("assess_batch", work);
    expect(preview.reason).toBe("owner_approval_required");
    expect(call("assess_batch", work, work.job)).toEqual(preview);
    expect(call("assess_batch", work, preview.approval)).toMatchObject({ state:"eligible" });
    expect(call("assess_batch", { ...work, inputs:["Revised"] }, preview.approval)).toMatchObject({
      state:"not_submitted", charged:false, reason:"owner_approval_required",
    });
    const db = new DatabaseSync(args[1]);
    const adapter = { submit:vi.fn(async () => "existing") };
    try {
      await batchService(db, policy, adapter, () => now)("submit_batch",request);
    } finally { db.close(); }
    const fresh = new DatabaseSync(args[1]);
    try {
      expect(await batchService(fresh, policy, adapter, () => now+hour)("submit_batch", request))
        .toMatchObject({state:"pending", receipt:"existing"});
      expect(adapter.submit).toHaveBeenCalledTimes(1);
    } finally { fresh.close(); }
  }, 25000);

  it("withholds expired history and a reply arriving after its deadline", async t => {
    const provider = { submit:async () => "job", read:async () => {
      change(28);
      return { state:"completed", text:"too late" };
    } };
    const {client,change} = setup(t,provider);
    await client()("submit_batch",request);
    expect(await client({expires:now})("pending_batches",{})).toEqual({state:"renew_access"});
    expect(await client({model:"other"})("check_batch",{job:task.job})).toEqual({state:"original_model_required"});
    expect(await client()("check_batch",{job:task.job})).toEqual({state:"stale",job:task.job});
    expect(await client()("pending_batches",{})).toEqual({jobs:[]});
  });

  it("uses Gemini inline metadata and rejects a cut-off result", async () => {
    const send = vi.fn().mockResolvedValueOnce(Response.json({ name:"batches/gtest" }))
      .mockResolvedValueOnce(Response.json({ name:"batches/gtest", done:false }))
      .mockResolvedValueOnce(Response.json({ name:"batches/gtest", done:true, response:{ inlinedResponses:{
        inlinedResponses:["b","a"].map(key=>({ metadata:{key}, response:{ modelVersion:"chosen",
          candidates:[{finishReason:key==="a"?"STOP":"MAX_TOKENS",content:{parts:[{text:"internal",thought:true},{text:key}]}}] } })),
      } } }));
    const batch = batchProvider({...policy,provider:"gemini"}, send);
    const id = await batch.submit([{id:"a",text:"one"},{id:"b",text:"two"}]);
    const [url,opts] = send.mock.calls[0];
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/chosen:batchGenerateContent");
    expect(JSON.parse(opts.body).batch.input_config.requests.requests[0].metadata.key).toBe("a");
    expect(await batch.read(id,["a","b"])).toEqual({state:"pending"});
    expect(await batch.read(id,["a","b"])).toMatchObject({state:"incomplete",results:[{text:"a"},{state:"incomplete"}]});
  });

  it("discounts only listed Grok models, waits for requests and reads all pages", async t => {
    const {client} = setup(t);
    const model = "grok-4.7";
    expect(await client({provider:"grok"})("submit_batch",request)).toMatchObject({reason:"discount_unknown"});
    expect(await client({provider:"grok",model})("assess_batch",{...task,model})).toMatchObject({standardTokenDiscountPercent:20});
    const page = (id,token) => Response.json({pagination_token:token,results:[{batch_request_id:id,batch_result:{
      response:{chat_get_completion:{model,choices:[{message:{content:id},finish_reason:"stop"}]}}}}]});
    const send = vi.fn().mockResolvedValueOnce(Response.json({batch_id:"job"}))
      .mockImplementationOnce(async (url,options) => {
        expect(url).toBe("https://api.x.ai/v1/batches/job/requests");
        expect(options.method).toBe("POST");
        expect(JSON.parse(options.body)).toEqual({ batch_requests: ["a","b"].map((id,index)=>({
          batch_request_id:id, batch_request:{chat_get_completion:{
            model, messages:[{role:"user",content:request.inputs[index]}], max_completion_tokens:4096,
          }},
        })) });
        return new Response(null, {status:200});
      })
      .mockResolvedValueOnce(Response.json({batch_id:"job",state:{num_requests:0,num_pending:0}}))
      .mockResolvedValueOnce(Response.json({batch_id:"job",state:{num_requests:2,num_pending:0}}))
      .mockResolvedValueOnce(page("b","next")).mockResolvedValueOnce(page("a"));
    const batch = batchProvider({...policy,provider:"grok",model}, send);
    const id = await batch.submit([{id:"a",text:"one"},{id:"b",text:"two"}]);
    expect(await batch.read(id,["a","b"])).toEqual({state:"pending"});
    expect(await batch.read(id,["a","b"])).toMatchObject({state:"completed",results:[{text:"a"},{text:"b"}]});
    expect(send.mock.calls.at(-1)[0]).toContain("pagination_token=next");
  });

  it("reports a cancelled Grok job without reading results or adding more work", async () => {
    const send = vi.fn().mockResolvedValueOnce(Response.json({
      batch_id:"job", cancel_time:"2026-01-01T02:00:00Z", state:{num_requests:1,num_pending:0},
    }));
    expect(await batchProvider({...policy,provider:"grok",model:"grok-4.7"},send).read("job",["a"]))
      .toEqual({state:"cancelled"});
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("uses only Qwen's configured region and its own chat endpoint",async t => {
    const {client} = setup(t);
    const model = "qwen4-max";
    expect(await client({provider:"qwen-sg",model})("submit_batch",{...request,model})).toMatchObject({reason:"discount_unknown"});
    expect(await client({provider:"qwen-cn",model})("assess_batch",{...task,model})).toMatchObject({standardTokenDiscountPercent:50});
    for (const [provider,host] of [["qwen-sg","dashscope-intl"],["qwen-cn","dashscope"]]) {
      const send = vi.fn().mockResolvedValueOnce(Response.json({id:"file-batch-1"}))
        .mockResolvedValueOnce(Response.json({id:"job",input_file_id:"file-batch-1"}))
        .mockResolvedValueOnce(Response.json({id:"job",status:"completed",output_file_id:"output"}))
        .mockResolvedValueOnce(Response.json({custom_id:"a",response:{status_code:200,
          body:{model:"qwen-plus",choices:[{finish_reason:"stop",message:{content:"answer"}}]}}}));
      const api = batchProvider({...policy,provider,model:"qwen-plus"},send);
      const id = await api.submit([{id:"a",text:"one"}]);
      expect(JSON.parse(await send.mock.calls[0][1].body.get("file").text()).url).toBe("/v1/chat/completions");
      expect(await api.read(id,["a"])).toMatchObject({state:"completed",results:[{text:"answer"}]});
      for (const [url] of send.mock.calls) expect(url.startsWith("https://"+host+".aliyuncs.com/compatible-mode/v1/")).toBe(true);
    }
  });

  it("suggests DeepSeek off-peak only with room for review and never submits a fake batch", async t => {
    const {client,change,provider} = setup(t);
    const model = "deepseek-v4-pro";
    const run = client({provider:"deepseek",model,key:"",expires:now+120*hour});
    for(const [at,expected] of [[1,4],[6,10]]) {
      change(at);
      expect(await run("submit_batch",{...request,model})).toMatchObject({
        state:"schedule_off_peak",submitted:false,at:new Date(now+expected*hour).toISOString()});
      expect(await run("assess_batch",{...task,model,deadline:iso(expected+1)})).toMatchObject({reason:"insufficient_time"});
    }
    change(50);
    expect(await run("assess_batch",{...task,model,deadline:iso(65),usefulUntil:iso(67)})).toMatchObject({state:"off_peak_now"});
    expect(provider.submit).not.toHaveBeenCalled();
  });
});

describe("OpenAI completion windows", () => {
  const model = "gpt-6.3-astra";
  const approved = { model, storedBackground:true };
  it("chooses the largest eligible discount after review and respects separate retention consent",async t => {
    const {client,provider} = setup(t);
    for (const [hours,windowHours,discount] of [[26,24,50],[25,8,40],[10,8,40],[9,2,30],[4,2,30]]) {
      expect(await client(approved)("assess_batch",{...task,model,deadline:iso(hours)}))
        .toMatchObject({state:"eligible",windowHours,standardTokenDiscountPercent:discount});
    }
    const one = {...request,model,inputs:["one"],deadline:iso(12)};
    for(const config of [{model},{...approved,provider:"anthropic"},{...approved,model:"unlisted"}])
      expect(await client(config)("submit_batch",{...one,model:config.model})).toMatchObject({reason:"insufficient_time"});
    for(const patch of [{usefulUntil:iso(3)},{urgent:true},{preference:"now"},{inputs:["one","two"]}])
      expect(await client(approved)("submit_batch",{...one,...patch})).toMatchObject({state:"not_submitted"});
    expect(provider.submit).not.toHaveBeenCalled();
  });
  it("persists the authorized route, never splits two inputs and retrieves the original response once requested",async t => {
    const send = vi.fn().mockResolvedValueOnce(Response.json({id:"resp_1",status:"queued"}))
      .mockResolvedValueOnce(Response.json({id:"resp_1",status:"in_progress"}))
      .mockResolvedValueOnce(Response.json({id:"resp_1",status:"completed",model,output:[
        {role:"assistant",type:"message",content:[{type:"output_text",text:"ok"}]}]}));
    const {client}=setup(t,batchProvider({...policy,...approved},send));
    const one = {...request,model,inputs:["one"],deadline:iso(10)};
    const receipt=await client(approved)("submit_batch",one);
    expect(receipt).toMatchObject({route:"background",windowHours:8,checkAt:new Date(now+8*hour).toISOString()});
    expect(receipt.note).toMatch(/Background.*stored.*8 h.*40%/);
    expect(await client(approved)("submit_batch",one)).toEqual(receipt);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({model,input:"one",background:true,store:true,
      service_tier:"default",background_options:{completion_window:"8h"}});
    expect(await client({model,mode:"off"})("check_batch",{job:task.job})).toEqual(receipt);
    expect(await client(approved)("check_batch",{job:task.job})).toMatchObject({state:"completed",results:[{text:"ok"}]});
    expect(send.mock.calls[2][0]).toBe("https://api.openai.com/v1/responses/resp_1");
  });
});

it("recovers every outstanding job across restarts even with 50 lost receipts and an intervening settlement", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ken-pending-")));
  const path = join(dir,"journal.sqlite");
  let db = new DatabaseSync(path);
  t.onTestFinished(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  let issued = 0, at = now;
  const provider = {
    submit: async () => { if (++issued <= 50) throw Error("lost"); return "paid"; },
    read: async () => ({state:"completed"}),
  };
  const run = (options = {}) => batchService(db,{...policy,dailyLimit:100,...options},provider,()=>at);
  for (let i=0;i<51;i++) await run()("submit_batch",{...request,job:"job-"+i});
  db.close();
  db = new DatabaseSync(path);
  const page = await run()("pending_batches",{});
  expect(page.jobs[0]).toMatchObject({job:"job-50",state:"pending"});
  expect(page.nextAfter).toBeTruthy();
  expect(await run()("check_batch",{job:"job-50"})).toMatchObject({state:"completed"});
  const all = [...page.jobs];
  let cursor = page.nextAfter;
  while (cursor) {
    const next = await run()("pending_batches",{after:cursor});
    expect(next.jobs.length).toBeGreaterThan(0);
    all.push(...next.jobs);
    expect(all.length).toBeLessThanOrEqual(51);
    cursor = next.nextAfter;
  }
  expect(all.map(row=>row.job)).toEqual(Array.from({length:51},(_,i)=>"job-"+(50-i)));
  await expect(run({bot:"unrelated"})("pending_batches",{after:page.nextAfter})).rejects.toThrow();
  await expect(run()("pending_batches",{after:42})).rejects.toThrow();
  await expect(run()("pending_batches",{skip:1})).rejects.toThrow();
  at += 29*hour;
  expect(await run()("check_batch",{job:"job-1"})).toMatchObject({state:"stale"});
  expect(await run()("submit_batch",{...request,job:"job-1"})).toMatchObject({state:"stale"});
  expect(issued).toBe(51);
});
