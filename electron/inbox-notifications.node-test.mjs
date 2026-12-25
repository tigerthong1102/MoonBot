import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { watchMessageAlerts } from "./inbox-notifications.mjs";

test("desktop alerts follow opt-in, account, mute, foreground and sign-out state", async () => {
  const win=Object.assign(new EventEmitter(),{isDestroyed:()=>false,isFocused:()=>true});
  let cookie, shown=false, requests=0, signedIn=true;
  const alerts=[], clicks=[], opened=[];
  const cookies=Object.assign(new EventEmitter(),{get:async()=>cookie?[{secure:true,value:cookie}]:[]});
  const session={cookies,fetch:async(url,options)=>{
    requests++;
    assert.equal(options.headers["x-inbox-sender"],cookie);
    assert.equal(new URL(url).search,"?alerts=1");
    return signedIn?Response.json({alerts}):new Response(null,{status:401});
  }};
  const poll=watchMessageAlerts({win,session,origin:"https://inbox.example.test",isLocal:()=>true,
    panelVisible:()=>shown,open:r=>opened.push(r),show:(pending,click)=>{clicks.push({pending,click});return {close(){}};}});
  try {
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(requests,0);
    cookie="alice";await poll();
    const id=randomUUID();
    alerts.push({id,seq:null,pending:true});await poll();await poll();
    assert.equal(clicks.length,1);
    assert.equal(clicks[0].pending,true);clicks[0].click();assert.deepEqual(opened,[id]);
    for (const room of [{seq:1,mine:true},{seq:2,silent:true},{seq:1},{seq:2}]) {
      alerts[0]={id,...room};await poll();
    }
    assert.equal(clicks.length,1);
    shown=true; alerts[0]={id,seq:3};await poll();
    assert.equal(clicks.length,1);
    shown=false;alerts[0]={id,seq:4};await poll();
    assert.equal(clicks.length,2);
    signedIn=false;await poll();clicks[1].click();
    assert.deepEqual(opened,[id]);
    cookie="brook";signedIn=true;await poll();
    assert.equal(clicks.length,2);
  } finally {win.emit("closed");}
  assert.equal(cookies.listenerCount("changed"),0);
});
