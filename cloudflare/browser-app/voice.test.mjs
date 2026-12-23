import {test} from "node:test";
import assert from "node:assert/strict";
import {webVoice,audioLimit} from "./voice.mjs";
import {sqlite} from "./sqlite.mjs";

const choices=[{id:"other",key:"never"},{id:"openai",key:"selected"}];
const req=(body,mime="audio/webm",ok=true)=>new Request("https://app.startupbot.ai/api/web/transcribe",{
  method:"POST",headers:{"content-type":mime,"x-voice-language":"vi","x-voice-confirm":ok?"openai":"no"},body
});
test("voice requires confirmation and the named credential; no redirects or response leaks",async()=>{
  const bytes=Uint8Array.of(26,69,223,163,...new Uint8Array(50));
  const reject=async()=>{throw Error("unexpected");};
  assert.equal((await webVoice(req(bytes),[],false,reject)).status,428);
  assert.equal((await webVoice(req(bytes,"audio/webm",false),choices,false,reject)).status,400);
  assert.equal((await webVoice(req(bytes,"audio/mp3"),choices,false,reject)).status,422);
  assert.equal((await webVoice(req(new Uint8Array(50)),choices,false,reject)).status,422);
  assert.equal((await webVoice(req(new Uint8Array(audioLimit+1)),choices,false,reject)).status,422);
  const calls=[];
  const ok=await webVoice(req(bytes),choices,false,async(url,init)=>{
    calls.push([url,init.headers,init.body.get("language"),init.body.get("file").type,init.redirect]);
    return Response.json({text:" okay ",key:"never"});
  });
  assert.deepEqual(calls,[["https://api.openai.com/v1/audio/transcriptions",{authorization:"Bearer selected"},"vi","audio/webm","manual"]]);
  assert.deepEqual(await ok.json(),{text:"okay"});
  const fail=await webVoice(req(bytes),choices,false,async()=>Response.json({error:"secret"},{status:429}));
  assert.equal(fail.status,429);assert.doesNotMatch(await fail.text(),/secret/);
  const bad=req(JSON.stringify({sdp:"v=0\nm=audio 9\nm=video 10"}));
  assert.equal((await webVoice(bad,choices,true,reject)).status,422);
  const good=req(JSON.stringify({sdp:"v=0\nm=audio 9",session:{instructions:"override"}}));
  const live=await webVoice(good,choices,true,async(url,init)=>{
    assert.equal(url,"https://api.openai.com/v1/live/sessions");
    assert.ok(!init.body.includes("override"));
    return Response.json({transport:{sdp:"v=0\na=something"},session:{id:"secret"}});
  });
  assert.deepEqual(await live.json(),{sdp:"v=0\na=something"});
});

test("picture for current request only; never replayed or exported",async t=>{
  const db=sqlite();t.after(()=>db.close());
  const w=db.start("test");
  const ask=(path,method="GET",data={},gen)=>w.handle(new URL("https://app.startupbot.ai/api/"+path),method,data,gen);
  const [bot]=(await (await ask("bots")).json()).bots;
  const path="bots/"+bot.id+"/messages";
  const webImage="data:image/jpeg;base64,/9j/"+("A".repeat(80));
  const inputs=[];
  const fn=async(i,h)=>{inputs.push(h);return "A response for this question.";};
  assert.equal((await ask(path,"POST",{text:"a",sendId:"1",webImage:"https://invalid"},fn)).status,422);
  assert.equal((await ask(path,"POST",{text:"a",sendId:"2",webImage},fn)).status,200);
  assert.equal(inputs[0].at(-1).webImage,webImage);
  assert.equal((await ask(path,"POST",{text:"b",sendId:"3"},fn)).status,200);
  assert.ok(!JSON.stringify(inputs[1]).includes(webImage));
  assert.ok(!JSON.stringify(db.read()).includes(webImage));
});

test("suggestions require opt-in, correct model, latest reply, shared history and one charge",async t=>{
  const db=sqlite();t.after(()=>db.close());
  const w=db.start("qa");
  const ask=(path,method="GET",data={},gen)=>w.handle(new URL("https://app.startupbot.ai/api/"+path),method,data,gen);
  const [bot]=(await (await ask("bots")).json()).bots;
  const send=async id=>{
    await ask("bots/"+bot.id+"/messages","POST",{sendId:id,text:"describe a trial"},async()=>"This is an example with enough words for a suggested message to follow the conversation naturally.");
    return JSON.parse(db.read().tables.messages.at(-1).data).id;
  };
  let count=0;
  const suggest=(after,webSelection=bot.modelSelection)=>ask("suggested-reply","POST",{botId:bot.id,threadId:bot.threadId,after,webSelection},async()=>{count++;return "Can you elaborate?";}).then(r=>r.json());
  const after=await send("a");
  await suggest(after);
  assert.equal(count,0);
  await ask("config","PATCH",{features:{suggestedReplies:true},webSettings:{includeHistory:false}});
  await suggest(after);
  await ask("config","PATCH",{webSettings:{includeHistory:true}});
  await suggest(after,{model:"changed",instanceId:"other"});
  const next=await send("b");
  await suggest(after);
  assert.equal(count,0);
  assert.deepEqual(await Promise.all([suggest(next),suggest(next)]),[{text:"Can you elaborate?"},{text:null}]);
  assert.equal(count,1);
});

test("web batches validate every picture, keep order and exclude image bytes from future turns",async t=>{
  const db=sqlite();t.after(()=>db.close());
  const w=db.start("photos");
  const call=(path,method,data,fn)=>w.handle(new URL("https://app.startupbot.ai/api/"+path),method,data,fn);
  const [bot]=(await (await call("bots","GET",{})).json()).bots;
  const path="bots/"+bot.id+"/messages";
  const pictures=Array.from({length:10},(_,i)=>"data:image/jpeg;base64,/9j/"+String(i).repeat(80));
  let n=0;
  const inputs=[];
  const send=(webImage,text="describe")=>call(path,"POST",{text,sendId:"turn"+(++n),webImage},
    async (_,input)=>{inputs.push(input);return "OK";});
  for(const bad of [[],[...pictures,pictures[0]],[pictures[0],null],[pictures[0],"https://example.com/not-a-photo"]])
    assert.equal((await send(bad)).status,422);
  assert.equal(inputs.length,0);
  assert.equal((await send(pictures)).status,200);
  assert.deepEqual(inputs[0].at(-1).webImage,pictures);
  const long='Read\n<pasted-text index="1">\n'+"£".repeat(180000)+"tail-158\n</pasted-text>";
  assert.equal((await send(undefined,long)).status,200);
  assert.equal(inputs[1].at(-1).text,long);
  const retry=text=>call(path,"POST",{text,sendId:"turn"+n},async()=>{throw Error("unexpected resubmit");});
  const replay=await retry(long);
  assert.equal(replay.status,200);
  assert(!JSON.stringify(await replay.json()).includes("tail-158"));
  assert.equal((await retry(long.replace("158","159"))).status,409);
  assert.equal((await retry(db.read().tables.messages.map(row=>JSON.parse(row.data)).find(m=>m.sendId==="turn"+n).text)).status,409);
  assert.equal((await send(undefined,long.repeat(2))).status,413);
  assert.equal((await send(undefined,"continue")).status,200);
  for(const marker of [pictures[0],pictures[9],"tail-158"]){
    assert(!JSON.stringify(inputs[2]).includes(marker));
    assert(!JSON.stringify(db.read()).includes(marker));
  }
});
