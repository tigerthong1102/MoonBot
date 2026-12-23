import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source=readFileSync(new URL("./entry-recovery.js",import.meta.url),"utf8");
function fixture({blocked=false,offline=false,mount=false}={}) {
  let onError;
  const opening={isConnected:true};
  const seen=new Map();
  const state={requests:0,reloads:0};
  const entry={src:"https://example.invalid/assets/index-123.js",addEventListener(type,handler){
    assert.equal(type,"error");onError=handler;
  }};
  runInNewContext(source,{
    document:{querySelector:()=>entry,getElementById:()=>opening},
    sessionStorage:{getItem:key=>seen.get(key),setItem(key,value){
      if (blocked) throw Error("Storage blocked");
      seen.set(key,value);
    }},
    location:{reload(){state.reloads++;}},
    navigator:{onLine:!offline},
    setTimeout:fn=>fn(),
    fetch:async(url,init)=>{
      state.requests++;
      assert.equal(url,entry.src);
      assert.equal(init.method,"HEAD");
      assert.equal(init.credentials,"omit");
      if (mount) opening.isConnected=false;
      if (offline) throw Error("Offline");
      return new Response(null,{status:state.requests===1?404:200,headers:{"content-type":"text/javascript"}});
    }
  });
  return {state,onError};
}
test("an entry error probes the asset and retries once per tab during rollout",async()=>{
  const {state,onError}=fixture();
  assert.deepEqual(state,{requests:0,reloads:0});
  await onError();
  await onError();
  assert.deepEqual(state,{requests:2,reloads:1});
});
test("entry recovery never disrupts a mounted app or loops without storage or network",async()=>{
  for(const [options,requests] of [[{mount:true},1],[{blocked:true},0],[{offline:true},5]]) {
    const {state,onError}=fixture(options);
    await onError();
    assert.deepEqual(state,{requests,reloads:0});
  }
});
