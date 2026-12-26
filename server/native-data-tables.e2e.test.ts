// Modified for StartupBot.
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { existsSync, mkdirSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DuckDBInstance } from "@duckdb/node-api";
import { createProxyHandler } from "../companion/src/proxy.ts";
import { launchVerificationServer } from "../scripts/control-omb.ts";
function fingerprint(path: string): unknown {
  if (!existsSync(path)) return null;
  const stat = lstatSync(path);
  if (stat.isDirectory()) return ["dir", stat.mtimeMs, readdirSync(path).sort().map(name => [name, fingerprint(join(path,name))])];
  if (stat.isFile()) return ["file", stat.mtimeMs, stat.ctimeMs, createHash("sha256").update(readFileSync(path)).digest("hex")];
  return "other";
}
it("reads only persisted selected tables via authenticated companion proxy; leaves DB files and absent DB intact", async () => {
  const ownerToken=randomBytes(32).toString("base64url"), companionToken=randomBytes(32).toString("base64url"), deviceToken=randomBytes(32).toString("base64url");
  const fixture = await launchVerificationServer({ OMB_TEST_DESKTOP_OWNER_TOKEN:ownerToken, OMB_TEST_COMPANION_OWNER_TOKEN:companionToken, OMB_DEV_TRUST_LOCAL_BROWSER:"0", FAKE_CLAUDE_TOOL_CALLS:"[]" });
  const proxy = createServer(createProxyHandler({ harnessPort:Number(new URL(fixture.info.url).port), mutationToken:()=>companionToken, authenticate:token=>token===deviceToken?{id:"fixture-phone",cloudDesktopAccess:false,browserControlAccess:false}:null,redeem:()=>({error:"fixture only",code:"pairing_code_wrong"}),serverName:()=>"Data fixture" }));
  try {
    await new Promise<void>((done,fail)=>{proxy.once("error",fail);proxy.listen(0,"127.0.0.1",done)});
    const address=proxy.address(); if(!address||typeof address==="string")throw new Error("fixture sidecar did not bind");
    const sidecar="http://127.0.0.1:"+address.port; const owner={"x-openmausbot-desktop-owner":ownerToken}; const phone={authorization:"Bearer "+deviceToken};
    const api=async(method:string,path:string,body?:unknown,headers:Record<string,string>=owner,viaProxy=false)=>{
      const res=await fetch((viaProxy?sidecar:fixture.info.url)+path,{method,headers:{...headers,...(body===undefined?{}:{"content-type":"application/json"})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15_000)});
      return{status:res.status,body:await res.json() as any,headers:res.headers};
    };
    const one=(await api("POST","/api/bots",{name:"Tables fixture one"})).body.bot;
    const two=(await api("POST","/api/bots",{name:"Tables fixture two"})).body.bot;
    const empty=(await api("POST","/api/bots",{name:"Tables empty"})).body.bot;
    const folder=(id:string)=>join(fixture.info.dataDir,"bots",id);
    async function seed(id:string,sql:string){mkdirSync(folder(id),{recursive:true});const instance=await DuckDBInstance.create(join(folder(id),"data.duckdb"));const connection=await instance.connect();try{await connection.run(sql)}finally{connection.closeSync();instance.closeSync()}}
    await seed(one.id,`CREATE TABLE reports (id BIGINT, net DECIMAL(10,2), description VARCHAR, password VARCHAR, computed BIGINT GENERATED ALWAYS AS (id+1)); INSERT INTO reports(id,net,description,password) VALUES(9007199254740993,123.45,'Báo cáo thử','hidden password'); CREATE VIEW view_outside AS SELECT * FROM reports; CREATE SCHEMA omb_results; CREATE TABLE omb_results.q_1 AS SELECT 99 AS hidden;`);
    await seed(two.id,`CREATE TABLE sibling AS SELECT 22 AS id;`);
    const summary=(id:string)=>`/api/bots/${id}/data-summary`, preview=(id:string)=>`/api/bots/${id}/data-preview`;
    const before=[fingerprint(folder(one.id)),fingerprint(folder(two.id)),fingerprint(folder(empty.id))];
    expect((await api("GET",summary(one.id))).status).toBe(403);
    expect((await api("GET",summary(one.id),undefined,{"x-openmausbot-companion":"1","x-openmausbot-companion-device":"fixture-phone"})).status).toBe(403);
    expect((await api("GET",summary(one.id),undefined,{},true)).status).toBe(401);
    expect((await api("GET",summary(one.id),undefined,{authorization:"Bearer wrong"},true)).status).toBe(401);
    expect((await api("POST",summary(one.id),{},phone,true)).status).toBe(404);
    expect((await api("GET",preview(one.id),undefined,phone,true)).status).toBe(404);
    expect((await api("GET",summary(one.id)+"?table=sibling",undefined,phone,true)).status).toBe(400);
    expect((await api("GET",summary("missing"),undefined,phone,true)).status).toBe(404);
    const listed=await api("GET",summary(one.id),undefined,phone,true);
    expect(listed.status).toBe(200);expect(listed.headers.get("cache-control")).toContain("no-store");
    expect(listed.body).toMatchObject({botId:one.id,tables:[{name:"reports",columns:[{name:"id",type:"integer"},{name:"net",type:"decimal"},{name:"description",type:"text"}],partialColumns:true}],limited:true});
    expect(listed.body.tables).toHaveLength(1);const ref=listed.body.tables[0].ref;
    const cells=await api("POST",preview(one.id),{ref},phone,true);expect(cells.status).toBe(200);expect(cells.body).toEqual({botId:one.id,table:listed.body.tables[0],rows:[[{text:"9007199254740993",omitted:false},{text:"123.45",omitted:false},{text:"Báo cáo thử",omitted:false}]],moreRows:false});
    expect((await api("POST",preview(two.id),{ref},phone,true)).status).toBe(404);
    expect((await api("POST",preview(one.id),{ref,sql:"SELECT * FROM sibling"},phone,true)).status).toBe(400);
    expect((await api("GET",summary(two.id),undefined,phone,true)).body.tables.map((t:any)=>t.name)).toEqual(["sibling"]);
    expect((await api("GET",summary(empty.id),undefined,phone,true)).body).toEqual({botId:empty.id,tables:[],limited:false});
    expect([fingerprint(folder(one.id)),fingerprint(folder(two.id)),fingerprint(folder(empty.id))]).toEqual(before);
    expect((await api("PATCH",`/api/bots/${two.id}`,{hidden:true})).status).toBe(200);
    expect((await api("GET",summary(two.id),undefined,phone,true)).status).toBe(404);
    // Actual desktop route deliberately opens its writer; the native API must refuse rather than close or share it.
    expect((await api("GET",`/api/bots/${one.id}/data`)).status).toBe(200);
    expect((await api("GET",summary(one.id),undefined,phone,true)).status).toBe(503);
  } finally { proxy.closeAllConnections();await new Promise<void>(done=>proxy.close(()=>done()));await fixture.close(); }
},90_000);
