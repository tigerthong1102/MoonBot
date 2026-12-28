import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { memoryCloud, MemoryCloudConflict, type MemoryCloudAccess } from "./memory-cloud.ts";
import { encodeMemoryBundle } from "../shared/memory-transfer.ts";

const entry={scope:"twin",kind:"skill",name:"SKILL.md",text:"Lời chào"} as const;
const add=JSON.parse(encodeMemoryBundle("twin",[entry]));
function fixture() {
  const db=new DatabaseSync(":memory:");
  onTestFinished(()=>db.close());
  const user:MemoryCloudAccess={account:"a",optedIn:true,grants:[{plan:"cloud",source:"gift",mb:1}]};
  return {db,user,cloud:memoryCloud(db,()=>user,true)};
}

it("leaves cloud dark without an enabled service, active grant and explicit opt-in",()=>{
  const {db,user,cloud}=fixture();
  expect(()=>memoryCloud(db,()=>user).pull("twin")).toThrow("disabled");
  user.optedIn=false;
  expect(()=>cloud.push("twin",{generation:"inactive",base:0,add})).toThrow("disabled");
  user.optedIn=true;
  user.grants=[{plan:"cloud",source:"gift",until:Date.now()-1}];
  expect(()=>cloud.pull("twin")).toThrow("expired");
  expect(db.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
});

it("syncs across gift and paid sessions with deduplication, scoped cursors, deletion and stale-device rejection",()=>{
  const {user,cloud}=fixture();
  const {generation}=cloud.pull("twin");
  const {revision:base}=cloud.push("twin",{generation,base:0,add});
  expect(cloud.push("twin",{generation,base,add}).revision).toBe(base);
  expect(cloud.pull("personal").changes).toEqual([]);
  expect(()=>cloud.push("ken",{generation,base:0,add})).toThrow("scope");
  user.account="b";
  expect(cloud.pull("twin")).toMatchObject({changes:[],used:0});
  expect(()=>cloud.push("twin",{generation,base:0,add})).toThrow(MemoryCloudConflict);
  user.account="a";
  user.grants=[{plan:"cloud",source:"purchase",mb:1}];
  const [copy]=cloud.pull("twin").changes;
  expect(copy.source).toEqual(entry);
  expect(cloud.push("twin",{generation,base,remove:[copy.id]}).used).toBe(0);
  expect(()=>cloud.push("twin",{generation,base,add})).toThrow(MemoryCloudConflict);
  expect(cloud.pull("twin",base).changes).toEqual([{id:copy.id,source:null}]);
  const deleted=cloud.pull("twin").revision;
  expect(cloud.push("twin",{generation,base:deleted,add}).used).toBe(0);
  expect(cloud.push("twin",{generation,base:deleted,add,restore:[copy.id]}).used).toBeGreaterThan(0);
  user.grants=[];
  user.optedIn=false;
  expect(cloud.eraseAccount()).toBe(1);
  user.optedIn=true;
  user.grants=[{plan:"cloud",source:"gift"}];
  expect(cloud.pull("twin")).toMatchObject({changes:[],used:0});
});

it("rejects even a queued initial upload after complete erasure and re-enrollment",()=>{
  const {cloud}=fixture();
  const {generation}=cloud.pull("twin");
  const queued={generation,base:0,add};
  cloud.eraseAccount();
  expect(()=>cloud.push("twin",queued)).toThrow(MemoryCloudConflict);
  const next=cloud.pull("twin");
  expect(next.generation).not.toBe(generation);
  expect(()=>cloud.push("twin",queued)).toThrow(MemoryCloudConflict);
  expect(cloud.pull("twin").changes).toEqual([]);
  expect(cloud.push("twin",{...queued,generation:next.generation}).used).toBeGreaterThan(0);
});

it("rolls back the whole upload at the account quota",()=>{
  const {cloud}=fixture();
  const {generation}=cloud.pull("twin");
  // Exercise server-side validation once, as with a bundle received from a device.
  const sources=["a","b"].map(letter=>({...add.sources[0],text:letter.repeat(510000)}));
  const large={...add,sources};
  expect(()=>cloud.push("twin",{generation,base:0,add:large})).toThrow("full");
  expect(cloud.pull("twin")).toMatchObject({changes:[],revision:0,used:0});
});
