import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchCloudSendFixture, type CloudSendFixture, type CloudTeamFixture } from "../scripts/testing/cloud-send-fixture.ts";
import { personKey } from "./person-key.ts";
import { requiredScope } from "./request-auth.ts";
import { hostTimeout } from "./testing/host-timeout.ts";
let fixture:CloudSendFixture,team:CloudTeamFixture;let owner="",admin="",member="",secondMember="",botId="";
const alice={email:"alice@memory-fixture.test",role:"member" as const};const ben={email:"ben@memory-fixture.test",role:"member" as const};
const note="- First synthetic note\n- Second synthetic note\n";
beforeAll(async()=>{
  fixture=await launchCloudSendFixture({onePasswordToken:`ops_fake-memory-capacity-${randomBytes(8).toString("hex")}`,team:{id:"team-memory-capacity-fixture",name:"Memory fixture"}});team=fixture.team!;
  owner=(await team.pair({email:"owner@memory-fixture.test",role:"owner"})).token!;admin=(await team.pair({email:"admin@memory-fixture.test",role:"admin"})).token!;member=(await team.pair(alice)).token!;secondMember=(await team.pair(ben)).token!;
  const made=await team.as(owner,"POST","/api/bots",{name:"Memory fixture bot",visibility:"everyone"});expect(made.status).toBe(201);botId=made.body.bot.id;
  const root=join(team.home,".openmausbot","workspaces",botId);mkdirSync(join(root,"memory","log"),{recursive:true});writeFileSync(join(root,"MEMORY.md"),note);writeFileSync(join(root,"memory","private-topic.md"),"SYNTHETIC TOPIC");writeFileSync(join(root,"memory","log","private-log.md"),"SYNTHETIC LOG");
  for(const token of [member,secondMember])expect((await team.as(token,"PUT",`/api/bots/${botId}/memory/mine/file`,{path:"MEMORY.md",text:"SYNTHETIC PRIVATE MEMBER NOTE\n"})).status).toBe(200);
},hostTimeout(120_000));
afterAll(async()=>{await fixture?.close();});
it("bounded summary returns team counters to owner/admin, never private members or paths",async()=>{
 const path=`/api/bots/${botId}/memory/capacity-summary`;expect(requiredScope("GET",path)).toBe("admin");expect(requiredScope("PUT",path)).toBe("admin");
 const expected={lines:3,bytes:Buffer.byteLength(note),maxLines:200,maxBytes:24_000,loadedLines:3,loadedBytes:Buffer.byteLength(note),truncated:false};
 for(const token of [owner,admin]){const response=await fetch(`${team.base}${path}`,{headers:{...fixture.edge,authorization:`Bearer ${token}`}});expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toBe("private, no-store");const body=await response.json();expect(body).toEqual({index:expected});expect(JSON.stringify(body)).not.toMatch(/hash|workspacePath|text|topic|log|note|\/|SYNTHETIC/i);
  for(const person of [alice,ben])expect((await team.as(token,"GET",`/api/bots/${botId}--member-${personKey({id:"",email:person.email})}/memory/capacity-summary`)).status).toBe(404);
  expect((await team.as(token,"GET","/api/bots/nonexistent-fixture-bot/memory/capacity-summary")).status).toBe(404);}
 for(const token of [member,secondMember]){expect((await team.as(token,"GET","/api/bots")).body.bots.some((bot:{id:string})=>bot.id===botId)).toBe(true);expect((await team.as(token,"GET",path)).status).toBe(403);}
 expect((await team.as("omb_sess_invalid-fixture","GET",path)).status).toBe(401);
 expect((await team.as(owner,"PATCH",`/api/bots/${botId}`,{hidden:true})).status).toBe(200);
 expect((await team.as(owner,"GET",path)).status).toBe(404);
 expect((await team.as(owner,"GET",`/api/bots/${botId}/memory/capacity`)).status).toBe(200);
 expect((await team.as(owner,"PATCH",`/api/bots/${botId}`,{hidden:false})).status).toBe(200);
},hostTimeout(30_000));
