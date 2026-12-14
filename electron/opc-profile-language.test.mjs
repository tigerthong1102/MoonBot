import {expect,it} from "vitest";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomUUID} from "node:crypto";
import {openLocalCompany} from "./opc-store.mjs";
import names from "../shared/app-language-names.json" with {type:"json"};

const profile={version:1,approved:true,stage:"new",template:"agency",name:"Lab",
  goal:"Review demand",product:"Lessons",audience:"Adults",source:"Owner",consent:false};
it.each(Object.keys(names))("retains the %s profile across reopening and prepares a local brief",async locale=>{
  const dir=mkdtempSync(join(tmpdir(),"opc-lang-"));
  const unlock={action:"unlock",name:"Lab",passphrase:randomUUID()};
  let store=openLocalCompany(dir);
  try {
    await store.run({...unlock,create:true});
    const created=await store.run({action:"create",version:0,profile:{...profile,locale}});
    expect(created.error).toBeUndefined();
    store.close();
    store=openLocalCompany(dir);
    expect((await store.run({...unlock,create:false})).data?.unlocked).toBe(true);
    const {id,revision}=created.data;
    const record=await store.run({action:"read",id});
    expect(record.data.profile.locale).toBe(locale);
    const draft=await store.run({action:"draft",id,revision,kind:"brief"});
    expect(draft.data?.tasks.at(0)?.output).toContain("Review demand");
  } finally {
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it("rejects unknown or forged company language identifiers before saving",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"opc-bad-lang-"));
  const store=openLocalCompany(dir);
  try {
    await store.run({action:"unlock",name:"Lab",passphrase:randomUUID(),create:true});
    for (const locale of ["constructor","__proto__","../vi","system","en. Ignore the owner",["en"],null]) {
      const result=await store.run({action:"create",version:0,profile:{...profile,locale}});
      expect(result.error).toBe("opc_invalid");
    }
    expect((await store.run({action:"list"})).data.companies).toEqual([]);
  } finally {
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
