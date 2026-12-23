import test from "node:test";
import assert from "node:assert/strict";
import {sqlite} from "./sqlite.mjs";

const image=n=>"data:image/jpeg;base64,/9j/"+n.repeat(64);
function fixture(t,temporary=false) {
  const db=sqlite(), history=[];
  t.after(()=>db.close());
  const model={instanceId:"openai",model:"gpt-5.4-mini"};
  const open=()=>db.start("qa",()=>{},model,[model.model],{skills:[],files:[]},temporary);
  const request=(path,method="GET",body={})=>open().handle(new URL("https://app.startupbot.ai/api/"+path),method,body,
    async(_i,input)=>{history.push(input);return "Reply";});
  const run=async(...args)=>{
    const res=await request(...args), body=await res.json();
    assert.equal(res.status,200,JSON.stringify(body).slice(0,90));
    return body;
  };
  return {run,request,db,history};
}
const turn={webImage:[image("A"),image("B"),image("C")],webPhotoHistory:[true,false,true],sendId:"photo",text:"Describe",webPhotoOnly:true};

test("Account photo history uses desktop attachment URLs, excludes scan pages, provider replay and text export",async t=>{
  const {run,request,db,history}=fixture(t);
  const {request:other}=fixture(t);
  const [bot]=(await run("bots")).bots;
  const path="bots/"+bot.id;
  await run(path+"/messages","POST",turn);
  await run(path+"/messages","POST",turn);
  const [sent]=(await run(path)).bot.messages;
  const {names,auto}=sent.webGallery;
  assert.equal(auto,true);
  assert.equal(names.length,2);
  assert.equal(history.length,1);
  assert.deepEqual(history[0].at(-1).webImage,turn.webImage);
  for (const [i,name] of names.entries()) {
    assert.match(name,/^[0-9a-f-]{36}\.jpg$/);
    const imagePath="attachments/"+name;
    const response=await request(imagePath);
    assert.equal(response.status,200);
    assert.equal(response.headers.get("content-type"),"image/jpeg");
    assert.match(response.headers.get("cache-control"),/no-store/);
    assert.equal(Buffer.from(await response.arrayBuffer()).toString("base64"),turn.webImage[i*2].split(",")[1]);
    assert.equal((await other(imagePath)).status,404);
  }
  await run(path+"/messages","POST",{text:"Next",sendId:"next"});
  const next=JSON.stringify([db.read(),history[1],await run("web/export")]);
  assert(!next.includes("base64"));
  assert(!next.includes(names[0]));
  const {task}=await run(path+"/tasks/"+bot.threadId+"/forks","POST",{messageId:sent.id});
  const copy=(await run("threads/"+task.threadId+"/messages")).messages[0];
  assert.notEqual(sent.id,copy.id);
  assert.deepEqual(copy.webGallery,sent.webGallery);
  await run(path+"/tasks/"+task.threadId,"DELETE");
  assert.equal((await request("attachments/"+names[0])).status,200);
});

test("Deleting a room removes its pictures on the last reference",async t=>{
  const {run,request}=fixture(t);
  const [chief]=(await run("bots")).bots;
  const {group}=await run("groups","POST",{memberIds:[chief.id]});
  const path="groups/"+group.id;
  await run(path+"/messages","POST",{...turn,webPhotoOnly:false,text:"my caption"});
  const [sent]=(await run(path)).group.messages;
  assert.equal(sent.webGallery.auto,false);
  const name=sent.webGallery.names[0];
  assert.equal((await request("attachments/"+name)).status,200);
  await run(path,"DELETE");
  assert.equal((await request("attachments/"+name)).status,404);
});

test("Temporary, legacy and document-only turns never opt into photo retention",async t=>{
  for(const temp of [true,false]){
    const {run,request,history}=fixture(t,temp);
    const [bot]=(await run("bots")).bots;
    const path="bots/"+bot.id;
    if (!temp) {
      for (const mask of [[true],["yes",true,true],null]) {
        assert.equal((await request(path+"/messages","POST",{...turn,webPhotoHistory:mask})).status,422);
      }
      assert.equal(history.length,0);
    }
    await run(path+"/messages","POST",{...turn,webPhotoHistory:temp?turn.webPhotoHistory:[false,false,false]});
    await run(path+"/messages","POST",{...turn,sendId:"legacy",webPhotoHistory:undefined});
    assert.ok((await run(path)).bot.messages.every(m=>!m.webGallery));
  }
});

test("Desktop storage action protects new photos, frees older ones once and keeps messages",async t=>{
  t.mock.timers.enable({apis:["Date"],now:1767702600000});
  const {run,request}=fixture(t);
  const [bot]=(await run("bots")).bots;
  const path="bots/"+bot.id;
  await run(path+"/messages","POST",turn);
  const [sent]=(await run(path)).bot.messages;
  const url="attachments/"+sent.webGallery.names[0];
  const usage=await run("attachment-storage");
  assert.equal(usage.usedBytes,102);
  assert.equal(usage.maxBytes,512*1024*1024);
  t.mock.timers.tick(599999);
  assert.equal((await run("attachment-storage","POST")).removed,0);
  assert.equal((await request(url)).status,200);
  t.mock.timers.tick(1);
  assert.deepEqual(await run("attachment-storage","POST"),{...usage,usedBytes:0,removed:2,failed:0,freedBytes:102});
  assert.equal((await request(url)).status,404);
  const [after]=(await run(path)).bot.messages;
  assert.equal(after.text,sent.text);
  assert.deepEqual(after.webGallery.names,[]);
  assert.equal((await run("attachment-storage","POST")).removed,0);
});
