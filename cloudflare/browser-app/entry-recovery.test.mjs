import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";

const source=readFileSync(new URL("./entry-recovery.js",import.meta.url),"utf8");
function fixture({blocked=false,offline=false,mount=false}={}) {
  let onError, onClick;
  const help={hidden:false};
  const link={
    hidden:true,
    set href(value){assert.fail("Reload must not write the URL into the link");},
    addEventListener(type,handler){
      assert.equal(type,"click");
      assert.equal(link.hidden,true);
      onClick=handler;
    },
  };
  const opening={isConnected:true,querySelector(selector){
    if(selector==="[data-reload-help]")return help;
    assert.equal(selector,"a");return link;
  }};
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
    location:{hash:"#continue=fixture",reload(){state.reloads++;}},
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
  return {state,onError,onClick,opening,link,help};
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
test("manual recovery reloads the current URL without copying its fragment into the link",()=>{
  const {state,onClick,opening,link,help}=fixture({blocked:true});
  assert.equal(link.hidden,false);
  assert.equal(help.hidden,true);
  let prevented=0;
  const click={button:0,preventDefault(){prevented++;}};
  for (const extra of [{button:1},{ctrlKey:true},{metaKey:true},{shiftKey:true},{altKey:true},{defaultPrevented:true}]) {
    onClick({...click,...extra});
  }
  assert.equal(prevented,0);
  assert.equal(state.reloads,0);
  onClick(click);
  opening.isConnected=false;
  onClick(click);
  assert.equal(prevented,1);
  assert.deepEqual(state,{requests:0,reloads:1});
});
