import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openLocalCompany } from "./opc-store.mjs";

it("round-trips one private original shared by two companies without restoring permission to run",async({onTestFinished})=>{
  const root=mkdtempSync(join(tmpdir(),"company-memory-"));
  const stores=[];
  onTestFinished(()=>{
    for (const store of stores) store.close();
    rmSync(root,{recursive:true,force:true});
  });
  const open=(secure=true)=>{
    const store=openLocalCompany(mkdtempSync(join(root,"profile-")),undefined,secure);
    stores.push(store);
    return async body=>store.run(body);
  };
  const run=open();
  const credentials={action:"unlock",name:"QA",create:true,passphrase:"fictional password only"};
  const profile={name:"Studio",locale:"en",approved:true,version:1,stage:"new",template:"creativeMedia",
    goal:"Film",source:"Studio",product:"Video",audience:"Teams",consent:false};
  expect((await run(credentials)).data.unlocked).toBe(true);
  const {id}=(await run({action:"create",version:0,profile})).data;
  const other=(await run({action:"create",version:1,profile})).data.id;
  const upload=randomUUID(), bytes=Buffer.from("confidential registration reference"),data=bytes.toString("base64");
  await run({action:"memoryPart",id,upload,part:0,data});
  const file={name:"license.txt",size:bytes.length,type:"text/plain"};
  const item={key:"",revision:0,kind:"license",title:"Test license",location:"Huế",note:"Film studio",
    approved:true,companyIds:[id,other],workIds:["goal:"+id,"goal:"+other]};
  const saved=await run({action:"memorySave",id,item,file,upload});
  expect(saved.data).toMatchObject({file,revision:1});
  const {key,revision}=saved.data;
  const backup=(await run({action:"backup"})).data;
  for (const value of [file.name,item.note,item.location,data]) expect(backup).not.toContain(value);
  expect(await open()({...credentials,backup,passphrase:"different password"})).toEqual({error:"opc_locked"});
  const restore=open();
  expect((await restore({...credentials,backup})).data.unlocked).toBe(true);
  for (const company of [id,other]) {
    const listing=(await restore({action:"memoryList",id:company})).data;
    expect(listing.companies.every(c=>c.paused)).toBe(true);
    expect(listing.items).toEqual([saved.data]);
    expect((await restore({action:"memoryFile",id:company,part:0,key,revision})).data.data).toBe(data);
    expect(await restore({action:"memoryDelete",id:company,key,revision})).toEqual({error:"opc_paused"});
  }
  const sample=open(false);
  const demo=(await sample({action:"create",version:0,profile})).data;
  expect(await sample({action:"memoryList",id:demo.id})).toEqual({error:"opc_disabled"});
});
