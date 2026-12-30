import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {sqlite} from "./sqlite.mjs";
import {authorize,vault} from "./auth.mjs";
import {fixtureBindings} from "./session-fixture.mjs";
import {historyQuery} from "../../shared/account-transcript.mjs";
import {answer,availableCatalog,provider} from "./providers.mjs";
import {webInstance} from "./desktop.mjs";

const origin="https://app.startupbot.ai";
const jpeg=n=>"data:image/jpeg;base64,/9j/"+n.repeat(64);
const same=(workspace,path,data,generate)=>workspace.handle(new URL("/api/"+path,origin),data?"POST":"GET",data??{},generate);

test("the selected branch, user photos, pagination and deletion are reflected without copying the workspace",async t=>{
  const db=sqlite(), outside=sqlite();
  t.after(()=>{db.close();outside.close()});
  const w=db.start("account"), other=outside.start("other");
  const {bots:[bot]}=await (await same(w,"bots")).json();
  const {prepared:thread}=await (await same(w,"bots/"+bot.id+"/tasks",{title:"second"})).json();
  for(let n=0;n<12;n++) {
    const data={threadId:thread,text:"Line "+n,sendId:"qa"+n,...(n===0 && {webImage:[jpeg("A"),jpeg("B")],webPhotoHistory:[false,true]})};
    for(let retry=0;retry<2;retry++) assert.equal((await same(w,"bots/"+bot.id+"/messages",data,async()=>"OK")).status,200);
  }
  assert.deepEqual(w.readTranscript({}).threads.map(t=>t.id),[thread]);
  const page=w.readTranscript({thread});
  const older=w.readTranscript({thread,before:page.before});
  assert.equal(page.title,w.readTranscript({}).threads[0].title);
  assert.equal(older.title,page.title);
  const renamed=await w.handle(new URL("/api/bots/"+bot.id+"/tasks/"+thread,origin),"PATCH",{title:"Revised"});
  assert.equal(renamed.status,200);
  assert.equal(w.readTranscript({thread}).title,bot.name+" · Revised");
  const all=older.messages.concat(page.messages);
  assert.equal(all.filter(line=>line.role==="bot" && line.name===bot.name).length,12);
  assert.ok(all.filter(line=>line.role==="user").every(line=>!line.name));
  assert.equal(all.length,24);
  assert.equal(new Set(all.map(m=>m.id)).size,24);
  assert.equal(all[0].photos.length,1);
  const photo=all[0].photos[0];
  assert.equal(w.readTranscript({photo}).jpeg,jpeg("B").split(",")[1]);
  assert.equal(other.readTranscript({photo}),null);
  assert.equal(other.readTranscript({thread}),null);
  assert.equal(w.readTranscript({thread,before:crypto.randomUUID()}),null);
  assert.ok(!JSON.stringify(all).includes("base64"));
  assert.ok(!JSON.stringify(all).includes("webRequestHash"));

  assert.ok((await w.handle(new URL("/api/bots/"+bot.id+"/tasks/"+thread,origin),"DELETE",{})).ok);
  assert.equal(w.readTranscript({photo}),null);
  assert.equal(w.readTranscript({thread}),null);
});
test("only a verified browser session and its binding can read native history",async()=>{
  let id="one",calls=0;
  const env={MUTATE:{limit:()=>({success:true})},WORKSPACES:fixtureBindings(),WEB_SECRET:randomBytes(32).toString("base64"),
    MOBILE_HISTORY:{read(account){assert.equal(account,"one");calls++;return {threads:[]}}},
    ACCOUNTS:{fetch:async()=>Response.json({user:{id,emailVerified:true,email:"one@example.test"}})}};
  const make=async temporary=>{
    const sid=crypto.randomUUID();
    const res=await vault(env,new Request(origin)).set(new Response(),"__Host-sb-web",{token:"fixture",id:sid,userId:"one",temporary},900);
    const cookie=res.headers.get("set-cookie").split(";")[0];
    return (query="",session=sid,body)=>authorize(new Request(origin+"/api/account-history"+query,{
      headers:{cookie,"x-startupbot-session":session,origin,"content-type":"application/json"},
      ...(body && {method:"POST",body:JSON.stringify(body)}),
    }),env);
  };
  const get=await make(false);
  assert.equal((await get()).status,200);
  assert.equal((await get("","")).status,403);
  assert.equal((await get("","wrong")).status,401);
  assert.equal((await get("?account=two")).status,400);
  assert.equal((await (await make(true))()).status,403);
  assert.equal(calls,1);
  const reply={thread:crypto.randomUUID(),id:crypto.randomUUID(),last:crypto.randomUUID(),consent:true,prompt:"Resume"};
  let posted=0;
  env.MOBILE_HISTORY.reply=async(identity,input)=>{
    assert.equal(identity.account,"one");
    assert.deepEqual(input,reply);
    posted++;
    return {status:200};
  };
  assert.equal((await get("","wrong",reply)).status,401);
  assert.equal((await (await make(true))("",undefined,reply)).status,403);
  assert.equal((await get("",undefined,{...reply,consent:false})).status,400);
  assert.equal((await get("",undefined,{...reply,prompt:"ê".repeat(4097)})).status,400);
  assert.equal((await get("",undefined,{...reply,account:"two",token:"ignored"})).status,200);
  assert.equal(posted,1);
  env.MOBILE_HISTORY.read=()=>{ id="two";return {threads:[]}; };
  assert.equal((await get()).status,401);
  assert.equal((await get()).status,401);
  for(const q of ["photo=../a","before=missing","thread=" + crypto.randomUUID()+"&thread="+crypto.randomUUID()])
    assert.equal(historyQuery(new URL(origin+"?"+q)),null);
});
for (const [id,model] of Object.entries({openai:"gpt-5.4-mini",anthropic:"claude-sonnet-4-6",gemini:"gemini-3.5-flash-lite",
  grok:"grok-4.7",mistral:"pixtral-large-latest",kimi:"kimi-k3",glm:"glm-4.6v",qwen:"qwen3-vl-plus",
  groq:"meta-llama/llama-4-scout-17b-16e-instruct",openrouter:"vendor/example-vision",deepseek:"deepseek-flash",minimax:"MiniMax-M3.1-Flash"})) {
  test(id+" uses the connected catalog for image input and preserves both photos",async t=>{
    const key=(id==="openrouter"?"sk-or-":"fixture-")+randomBytes(20).toString("hex");
    const selection={instanceId:id,model};
    const info={id,model,key}, db=sqlite(), images=[jpeg("A"),jpeg("B")];
    t.after(()=>db.close());
    let enabled=false,posts=0;
    t.mock.method(globalThis,"fetch",async(_,init)=>{
      if(init.method==="GET")return Response.json({data:[{id:model,architecture:{input_modalities:enabled?["text","image"]:["text"],output_modalities:["text"]}}]});
      posts++;
      const wire=JSON.parse(init.body);
      const content=(wire.input??wire.messages).at(-1).content;
      assert.deepEqual(content.slice(1).map(p=>p.source?"data:image/jpeg;base64,"+p.source.data:p.image_url.url??p.image_url),images);
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:"OK"}]}],content:[{type:"text",text:"OK"}],choices:[{message:{content:"OK"}}]});
    });
    for (enabled of [false,true]) {
      const catalog=await availableCatalog(info,true);
      if(!enabled && id==="openrouter") continue;
      const {ids,supported,images:caps}=catalog;
      assert.equal(webInstance(provider(id),model,ids,true,supported,caps).models.options[0].webImageInput,enabled);
      const w=db.start("owner",()=>{},selection,ids,undefined,false,undefined,null,"en",[[id,model,caps.get(model)]]);
      const {bots:[bot]}=await (await same(w,"bots")).json();
      const result=await same(w,"bots/"+bot.id+"/messages",{text:"Check",webImage:images,webPhotoHistory:[true,true],webSelection:selection,sendId:crypto.randomUUID()},
        (instructions,rows)=>answer(info,instructions,rows));
      assert.equal(result.status,enabled?200:422);
      assert.equal(posts,enabled?1:0);
      if (enabled) assert.equal(w.readTranscript({thread:bot.threadId}).messages[0].photos.length,2);
    }
  });
}

test("sent documents keep grouped cards after reload without changing provider text or interpreting ordinary pastes",async t=>{
  const {splitBrowserDocuments}=await import("../../shared/browser-documents.ts");
  const db=sqlite();
  t.after(()=>db.close());
  const w=db.start("account"), {bots:[bot]}=await (await same(w,"bots")).json();
  const parts=["Hóa đơn.xlsx\n📎 100\n</pasted-text>\n250","receipt.pdf\nPage 1"];
  const text=["Please check", ...parts.map((p,i)=>'<pasted-text index="'+(i+1)+'">\n'+p+'\n</pasted-text>')].join("\n\n");
  const webDocuments=parts.map((p,i)=>[i+1,p.length]);
  const result=await same(w,"bots/"+bot.id+"/messages",{text,webDocuments,sendId:crypto.randomUUID()},async(_instructions,history)=>{
    assert.ok(history.at(-1).text.includes(parts[0]));
    return "OK";
  });
  assert.equal(result.status,200);
  const refreshed=db.start("account");
  const page=await (await same(refreshed,"bots/"+bot.id)).json();
  const sent=(page.bot??page).messages.find(m=>m.role==="user");
  assert.equal(sent.text,text);
  assert.deepEqual(sent.webDocuments,webDocuments);
  assert.deepEqual(splitBrowserDocuments(sent.text,sent.webDocuments),{
    display:"Please check",files:parts.map(text=>({name:text.split("\n")[0],text})),
  });
  for(const invalid of [null,[],[[-1,4]],[[1,100000]],[[2,parts[1].length],[1,parts[0].length]]])
    assert.equal(splitBrowserDocuments(text,invalid),undefined);
});
