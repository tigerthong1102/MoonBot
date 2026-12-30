import {test} from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {sqlite} from "./sqlite.mjs";
import {connectorRoute,readApps} from "./connections.mjs";

function fixture(t,reports) {
  const env={WEB_SECRET:randomBytes(32).toString("base64")};
  const db=new DatabaseSync(":memory:");
  const storage={sql:{exec:(q,...args)=>({toArray:()=>db.prepare(q).all(...args)})}};
  const cookies=new Map(),log=[];
  const original=globalThis.fetch;
  t.after(()=>{db.close();globalThis.fetch=original;});
  let dest="https://connect.composio.dev/link", active=true,slug="gmail";
  const tool=()=>slug.toUpperCase()+"_LIST";
  const proposal=async()=>JSON.stringify({tool:tool(),arguments:{limit:2}});
  const linked=[];
  const state={setUrl:x=>dest=x,revoke:()=>active=false,log,cookies,linked,activate:id=>{slug=id;active=true;}};
  globalThis.fetch=async(url,init)=>{
    const addr=new URL(url);
    log.push({path:addr.pathname,host:addr.hostname,headers:init.headers,redirect:init.redirect,method:init.method});
    const path=addr.pathname.slice("/api/v3.1/".length);
    const ok=Response.json;
    if(path==="cli/create-session")return ok({id:"demo-id",code:"ABC123"});
    if(path==="cli/get-session")return ok({status:"linked",api_key:"uak_very_private"});
    if(path==="auth/session/info")return ok({});
    if(path==="org/list")return ok({organizations:[{id:"org1"},{id:"org2"}]});
    if(path==="org/consumer/project/resolve")return ok({org_id:"org2",project_nano_id:"proj",consumer_user_id:"user1"});
    if(path==="connected_accounts")return ok({items:[
      {id:"other",toolkit:{slug:"gmail"},user_id:"another",status:"ACTIVE"},
      {id:"own",toolkit:{slug},user_id:"user1",status:active?"ACTIVE":"EXPIRED",alias:"Inbox",data:{secret:"priv"}}
    ]});
    if(path==="tool_router/session")return ok({session_id:"session_123"});
    if(path==="tool_router/session/session_123/link"){linked.push(JSON.parse(init.body).toolkit);return ok({redirect_url:dest});}
    if(path==="tools"){
      assert.equal(addr.searchParams.has("query"),false);
      if(!addr.searchParams.has("cursor"))return ok({items:[],next_cursor:"second"});
      return ok({items:[{toolkit:{slug},slug:tool(),tags:["readOnlyHint"],input_parameters:{description:"x".repeat(10000)}}]});
    }
    if(path==="tools/execute/"+tool()){
      assert.equal(JSON.parse(init.body).connected_account_id,"own");
      return ok({successful:true,data:{message:"OK",access_token:"private"}});
    }
    if(path==="connected_accounts/own"&&init.method==="DELETE")return ok({});
    throw Error("unexpected connection");
  };
  async function run(path,body,method=body?"POST":"GET",session="a"){
    const headers={"x-app-session":session,cookie:[...cookies.values()].join("; ")};
    const request=new Request("https://app.startupbot.ai/api/connectors/"+path,{headers,method,...(body ? {body:JSON.stringify(body)} : {})});
    const res=await connectorRoute(request,env,"a".repeat(64),storage,proposal,reports);
    for(const cookie of res.headers.getSetCookie()){
      assert.match(cookie,/Secure; HttpOnly; SameSite=Strict/);
      assert.ok(!cookie.includes("uak_very_private"));
      cookies.set(cookie.split("=")[0],cookie.split(";")[0]);
    }
    const data=await res.json();
    assert.doesNotMatch(JSON.stringify(data),/uak_very_private|"priv"|private|cli-session-secret/);
    return {status:res.status,...data};
  }
  async function login(){
    const start=await run("start",{});
    assert.equal(start.state,"waiting");
    assert.equal(start.confirmationCode,"ABC123");
    assert.equal((await run("poll",{})).state,"choose");
    assert.equal((await run("choose",{org:"org2"})).state,"linked");
  }
  const read=(apps,text)=>readApps(new Request("https://app.startupbot.ai/api/bots/demo/messages",
    {headers:{"x-app-session":"a",cookie:[...cookies.values()].join("; ")}}),env,apps,text,proposal);
  return {...state,run,login,read};
}
test("each featured mobile app can link, preview then confirm and use a verified read in the same web chat session",async t=>{
  const {run,login,log,read,linked,activate,revoke}=fixture(t);
  const db=sqlite();t.after(()=>db.close());
  const selection={instanceId:"openai",model:"gpt-5.4-mini"};
  const workspace=db.start("a".repeat(64),()=>{},selection,{openai:[selection.model]});
  const base=new URL("https://app.startupbot.ai/api/bots");
  const [bot]=(await (await workspace.handle(base,"GET",{},()=>assert.fail())).json()).bots;
  const messages=new URL(base.href+"/"+bot.id+"/messages");
  const cards=(await run("catalog")).cards;
  await login();
  for(const {slug,label} of cards){
    revoke();
    const calls=()=>log.filter(r=>r.path.includes("/execute/")).length;
    const before=calls();
    assert.equal((await run(slug+"/authorize",{alias:"Inbox"})).status,200);
    assert.equal(linked.at(-1),slug);
    await assert.rejects(read([slug],"List my items"),/Choose one account/);
    activate(slug);
    assert.equal((await run("connected")).services[slug].connected,true);
    const text="@"+label+" List my items";
    const {ticket,operation}=await run("plan",{id:"own",slug,text});
    assert.ok(ticket);
    assert.equal(calls(),before);
    assert.equal((await run("execute",{id:"own",slug,ticket,operation,confirm:true})).status,200);
    assert.equal(calls(),before+1);
    const response=await workspace.handle(messages,"POST",{text,sendId:crypto.randomUUID(),apps:[slug],webSelection:selection},
      async(_prompt,history,_model,_meter,_reject,_search,apps)=>{
        assert.deepEqual(apps,[slug]);
        const data=await read(apps,history.at(-1).text);
        assert.doesNotMatch(data,/private/);
        const [item]=JSON.parse(data);
        assert.equal(item.slug,slug);
        return JSON.parse(item.result).message;
      });
    assert.equal(response.status,200,slug);
    const sent=await response.json();
    assert.equal(sent.message.text,text);
    const [updated]=(await (await workspace.handle(base,"GET",{},()=>assert.fail())).json()).bots;
    assert.equal(updated.messages.at(-1).parentId,sent.message.id);
    assert.equal(updated.messages.at(-1).text,"OK");
    assert.equal(calls(),before+2);
  }
  assert.deepEqual(linked,cards.map(c=>c.slug));
});
test("Web starts with the desktop featured list, no unsigned calls",async t=>{
  const {run,log}=fixture(t);
  const cards=(await run("catalog")).cards;
  const desktop=readFileSync(new URL("../../server/composio.ts",import.meta.url),"utf8").split("const CURATED:")[1].split("];")[0];
  assert.deepEqual(cards.map(c=>c.slug),[...desktop.matchAll(/slug: "([^"]+)"/g)].map(m=>m[1]));
  assert.equal((await run("gmail/authorize",{})).status,428);
  assert.equal(log.length,0);
});
test("Bound sign-in, organization, safe redirects, account isolation and logout",async t=>{
  const {run,login,log,setUrl}=fixture(t);
  await login();
  assert.ok(log[1].headers["x-cli-session-secret"]);
  assert.deepEqual((await run("connected")).services.gmail.accounts,[{id:"own",alias:"Inbox",status:"ACTIVE"}]);
  assert.equal((await run("connected",undefined,"GET","other")).configured,false);
  assert.equal((await run("gmail/accounts/other",undefined,"DELETE")).status,404);
  assert.equal((await run("slack/accounts/own",undefined,"DELETE")).status,404);
  assert.equal((await run("gmail/authorize",{alias:"Work"})).status,200);
  setUrl("https://connect.composio.dev.example.org/phishing");
  assert.equal((await run("gmail/authorize",{})).status,502);
  assert.equal((await run("gmail/accounts/own",undefined,"DELETE")).status,200);
  assert.ok(log.every(r=>r.host==="backend.composio.dev"&&r.redirect==="manual"&&!r.headers.cookie));
  assert.ok(log.filter(r=>r.path.endsWith("/connected_accounts")).every(r=>r.headers["x-project-id"]==="proj"&&r.headers["x-org-id"]==="org2"));
  await run("session",undefined,"DELETE");
  assert.equal((await run("connected")).configured,false);
});
test("No execution before review, wrong account, changed arguments, replay or revoked access",async t=>{
  const {run,login,log,revoke}=fixture(t);
  await login();
  const params={id:"own",slug:"gmail",text:"List two messages"};
  const {ticket,operation}=await run("plan",params);
  assert.ok(ticket);
  const confirm={...params,ticket,operation,confirm:true};
  assert.equal((await run("execute",{...confirm,confirm:false})).status,400);
  assert.equal((await run("execute",{...confirm,id:"other"})).status,409);
  assert.equal((await run("execute",{...confirm,operation:{...operation,arguments:{limit:100}}})).status,409);
  const calls=()=>log.filter(r=>r.path.includes("/execute/")).length;
  assert.equal(calls(),0);
  const responses=await Promise.all([run("execute",confirm),run("execute",confirm)]);
  assert.deepEqual(responses.map(x=>x.status).sort(),[200,409]);
  const next=await run("plan",params);
  revoke();
  assert.equal((await run("execute",{...confirm,ticket:next.ticket})).status,409);
  assert.equal(calls(),1);
});

test("chat only accepts verified non-mutating operations across connected apps",async()=>{
  const {chatRead}=await import("./connections.mjs");
  const candidate={toolkit:{slug:"slack"},slug:"SLACK_LIST_CHANNELS",tags:["readOnlyHint"]};
  assert.ok(chatRead(candidate));
  assert.ok(!chatRead({...candidate,tags:[]}));
  assert.ok(!chatRead({...candidate,tags:["readOnlyHint","updateHint"]}));
  for(const slug of ["SLACK_SEND_MESSAGE","SLACK_GET_API_KEY","SLACK_LIST_AND_DELETE","SLACK_GET_TOKEN","SLACK_RUN_SQL"])
    assert.ok(!chatRead({...candidate,slug}));
});

test("Gmail analysis uses the exact difference from one response, without leaking profile details",async()=>{
  const {gmailCounts}=await import("./connections.mjs");
  assert.deepEqual(gmailCounts({threadsTotal:19875,messagesTotal:50201,emailAddress:"private",historyId:"private"}),
    {threadsTotal:19875,messagesTotal:50201,messagesMinusThreads:30326});
  assert.equal(gmailCounts({messagesTotal:0,threadsTotal:0}).messagesMinusThreads,0);
  for(const missing of [null,undefined,-1,Infinity,1.1,"12",{},Number.MAX_SAFE_INTEGER+1])
    assert.deepEqual(gmailCounts({messagesTotal:missing,threadsTotal:9}),{threadsTotal:9});
});

test("Business reports require the correct session and fresh account, never call tools or a model",async t=>{
  const db=sqlite();
  t.after(()=>db.close());
  const workspace=db.start("a".repeat(64));
  const {run,login,log,revoke}=fixture(t,workspace.reports);
  const handle=async (path,method="GET",body={})=>workspace.handle(new URL("/api/"+path,"https://app.startupbot.ai"),method,body,()=>assert.fail());
  const [bot]=(await (await handle("bots")).json()).bots;
  const query="reports?reportBot="+bot.id;
  assert.deepEqual((await run(query)).offers,[]);
  await login();
  const {offers}=await run(query);
  assert.deepEqual(offers.map(o=>o.template),["receivables","invoices"]);
  assert.doesNotMatch(JSON.stringify(offers),/own|Inbox|user1/);
  const request={name:"  New invoices ",prompt:" Review. ",enabled:false,access:"read-gmail",botId:bot.id,
    fromBusinessOffer:true,businessReport:{template:"invoices",days:7},businessOfferKey:offers[1].key,
    schedule:{type:"cron",expression:"0 8 * * 1-5",timeZone:"Asia/Ho_Chi_Minh"},resultsThreadId:bot.threadId};
  assert.equal((await handle("routines","POST",request)).status,400);
  assert.equal((await run("reports",request,"POST","other")).status,400);
  for(const invalid of [{enabled:true},{resultsThreadId:"elsewhere"},{access:"read-outlook"},{businessOfferKey:offers[0].key},
     {schedule:{...request.schedule,expression:"* * * * *"}},{schedule:{...request.schedule,timeZone:"Invented/Zone"}},
     {businessReport:{template:"invoices",days:5}},{tool:"send"}])
    assert.equal((await run("reports",{...request,...invalid})).status,400);
  const both=await Promise.all([run("reports",request),run("reports",{...request,name:"Hóa đơn",prompt:"Kiểm tra."})]);
  assert.deepEqual(both.map(r=>r.status).sort(),[201,409]);
  assert.deepEqual((await run(query)).offers.map(o=>o.template),["receivables"]);
  const [one]=(await (await handle("routines")).json()).routines;
  assert.equal(one.enabled,false);
  assert.equal(one.prompt,one.prompt.trim());
  assert.equal(one.resultsThreadId,bot.threadId);
  assert.ok(!("businessOfferKey" in one));
  const replacement={gmail:{connected:true,accounts:[{id:"new",status:"ACTIVE"}]}};
  const later={...request,resultsThreadId:null};
  assert.equal((await workspace.reports({botId:bot.id,services:replacement,input:later})).status,400);
  assert.equal((await handle("bots/"+bot.id,"PATCH",{connectorScopes:{apps:{outlook:"read"}}})).status,200);
  assert.equal((await run("reports",later)).status,400);
  assert.equal((await handle("bots/"+bot.id,"PATCH",{connectorScopes:{apps:{gmail:"read"}}})).status,200);
  assert.equal((await run("reports",later)).status,201);
  revoke();
  assert.equal((await run("reports",later)).status,400);
  assert.equal(log.some(x=>/tools|execute/.test(x.path)),false);
  assert.equal((await handle("routines/"+one.id,"DELETE")).status,200);
  assert.equal((await handle("routines/"+one.id,"DELETE")).status,404);
  assert.equal((await (await handle("routines")).json()).routines.length,1);
});
