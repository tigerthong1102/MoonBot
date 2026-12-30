import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import test from "node:test";
import {Ledger} from "../ledger.mjs";
import {companyStore} from "../opc.mjs";
import {companyProfiles} from "../opc-profiles.mjs";
import {approvedRevision,companyMemory,kenMemory,memoryRevision} from "../opc-memory.mjs";
import {kenSource} from "../opc-ken-turn.mjs";
import {memoryPages} from "../opc-memory-ui.js";

const profile={version:1,approved:true,locale:"en",template:"agency",stage:"new",consent:false,
  name:"Fixture",goal:"Design",product:"Studio",audience:"Teams",source:"QA"};
const note=(id,text)=>({key:"",revision:0,title:"Source",note:text,approved:false,kind:"note",location:"",companyIds:[id],workIds:[]});
function setup(t,desktop=false,pendingCompany) {
  const ledger=new Ledger(":memory:"),{db}=ledger;
  t.after(()=>db.close());
  const company=companyStore(db,{localOnly:desktop,privateProfile:desktop,pendingCompany});
  const profiles=companyProfiles(db,company);
  const send=body=>ledger.tx(()=>company("alice",body));
  const web=body=>ledger.tx(()=>profiles("alice",body,false));
  const {id}=send({action:"create",profile,version:0});
  return {db,send,web,id};
}

test("unchanged references preserve attachment, assignments and Ken context",t=>{
  const {db,send,web,id}=setup(t);
  const {id:other}=send({action:"create",profile,version:1});
  const companyIds=[id,other],workIds=companyIds.map(key=>"goal:"+key);
  const item={...note(id,"Studio details"),companyIds,workIds,approved:true,kind:"file",location:"Hue"};
  const file={name:"details.txt",size:3,type:"text/plain"};
  function attach(item,text) {
    const upload=randomUUID();
    web({action:"memoryPart",id,upload,part:0,data:Buffer.from(text).toString("base64")});
    return web({action:"memorySave",id,item,upload,file});
  }
  const saved=attach(item,"abc");
  const {file:original,...editable}=saved;
  assert.deepEqual(original,file);
  const before=kenMemory(db,"alice",id);
  const task={id:randomUUID(),kind:"ken",ken:true,status:"review",output:"Choose a venue.",
    memorySources:before.context().memorySources,memoryRevision:before.memoryRevision};
  const reuse=()=>kenSource({profile,tasks:[task]},{contextFrom:task.id},kenMemory(db,"alice",id));
  const snapshot=()=>companyIds.map(key=>[approvedRevision(db,"alice",key),memoryRevision(db,"alice",key)]);
  const revisions=snapshot();
  const changes=()=>db.prepare("SELECT total_changes() n").get().n;
  const count=changes();
  const reordered={...editable,title:" Source ",note:" Studio details\n",location:" Hue ",
    companyIds:[...saved.companyIds].reverse(),workIds:[...saved.workIds].reverse()};
  assert.deepEqual(web({action:"memorySave",id,item:reordered}),saved);
  assert.deepEqual(send({action:"memorySave",id:other,item:editable}),saved);
  assert.equal(changes(),count);
  assert.deepEqual(snapshot(),revisions);
  assert.equal(reuse().previous.draft,task.output);
  assert.throws(()=>web({action:"memorySave",id,item:{...editable,revision:0}}),/opc_changed/);
  const replaced=attach(editable,"xyz");
  assert.equal(replaced.revision,2);
  assert.throws(reuse,/opc_changed/);
  const {key,revision}=replaced;
  assert.equal(web({action:"memoryFile",id,key,revision,part:0}).data,Buffer.from("xyz").toString("base64"));
  const reassigned=web({action:"memorySave",id,item:{...editable,revision,workIds:[]}});
  assert.equal(reassigned.revision,3);
  assert.deepEqual(reassigned.workIds,[]);
});

test("only goals, objectives and reusable Ken work are offered, retaining existing links without widening them",t=>{
  const {db,send,web,id}=setup(t);
  const objective={id:randomUUID(),goal:"Find a venue"};
  const ordinary=["sales","marketing","brief"].map(kind=>({id:randomUUID(),kind,status:"review",output:"Draft"}));
  const ken={id:randomUUID(),kind:"ken",ken:true,status:"review",output:"A plan"};
  const earlier={...ken,id:randomUUID()};
  const tasks=turns=>db.prepare("UPDATE opc_companies SET state=json_set(state,'$.tasks',json(?),'$.objective',json(?)) WHERE id=?")
    .run(JSON.stringify([...ordinary,...turns]),JSON.stringify(objective),id);
  const list={action:"memoryList",id};
  const choices=(run=send)=>run(list).companies[0].work.map(entry=>entry.id);
  const base=["goal:"+id,objective.id];
  const save=(work,run=send)=>run({action:"memorySave",id,item:{...note(id,"Task"),approved:true,workIds:[work]}});
  tasks([ken,earlier]);
  assert.deepEqual(choices(),[...base,ken.id]);
  assert.deepEqual(choices(web),[base[0]]);
  for (const draft of [...ordinary,earlier]) assert.throws(()=>save(draft.id),/opc_invalid/);
  assert.throws(()=>save(ken.id,web),/opc_invalid/);
  const saved=save(ken.id);
  assert.equal(kenMemory(db,"alice",id).context(ken.id).references[0].note,"Task");
  const next={...ken,kind:"brief",id:randomUUID()};
  tasks([next,ken,earlier]);
  assert.deepEqual(choices(),[...base,next.id]);
  assert.throws(()=>save(ken.id),/opc_invalid/);
  assert.deepEqual(send(list).items,[saved]);
  assert.deepEqual(send({action:"memorySave",id,item:saved}),saved);
  const withdrawn=send({action:"memorySave",id,item:{...saved,approved:false}});
  assert.deepEqual(withdrawn.workIds,[ken.id]);
  assert.throws(()=>send({action:"memorySave",id,item:{...withdrawn,approved:true}}),/opc_invalid/);
  for (const patch of [{status:"rejected"},{incomplete:true},{output:"x".repeat(3001)}]) {
    tasks([{...ken,...patch},earlier]);
    assert.deepEqual(choices(),base);
  }
  tasks([{...ken,output:"x".repeat(3001),status:"accepted",outcome:"Booked"}]);
  assert.deepEqual(choices(),[...base,ken.id]);
  tasks(Array.from({length:6},()=>({...ken,id:randomUUID()})));
  assert.deepEqual(choices(),base);
});

test("existing libraries acquire the ordered page index without sorting bodies, including after ANALYZE",t=>{
  const {db,send,id}=setup(t);
  const saved=send({action:"memorySave",id,item:note(id,"Existing")});
  db.exec("DROP INDEX opc_memory_order");
  let query;
  companyMemory({exec:sql=>db.exec(sql),prepare:sql=>{
    if (sql.includes("ORDER BY m.changed DESC,m.key")) query=sql;
    return db.prepare(sql);
  }});
  assert.deepEqual(send({action:"memoryList",id}).items,[saved]);
  db.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<500) "+
    "INSERT INTO opc_memory SELECT 'alice',i,1,'{}',i FROM n; "+
    "INSERT INTO opc_memory_links SELECT owner,key,changed%100,'[]' FROM opc_memory WHERE changed<=500; ANALYZE");
  const plan=db.prepare("EXPLAIN QUERY PLAN "+query).all("alice",id,250,250,"").map(row=>row.detail).join("\n");
  assert.match(plan,/USING INDEX opc_memory_order/);
  assert.doesNotMatch(plan,/TEMP B-TREE/);
});

test("a shared edit cannot invalidate its selected Ken ancestor chain or repurpose retired links",t=>{
  const {db,send,id}=setup(t);
  const {id:other}=send({action:"create",profile,version:1});
  const companyIds=[other,id],workIds=companyIds.map(key=>"goal:"+key);
  const save=(item,company=id)=>send({action:"memorySave",id:company,item});
  const shared=save({...note(id,"Approved source"),companyIds,workIds,approved:true});
  const memory=()=>kenMemory(db,"alice",id);
  const first={id:randomUUID(),kind:"ken",ken:true,output:"Start",status:"accepted",outcome:"Done",
    memorySources:memory().context().memorySources};
  const next={id:randomUUID(),kind:"ken",ken:true,output:"Continue",status:"review",
    after:first.id,outcomeFrom:first.id,memorySources:[]};
  const tasks=[next,first];
  db.prepare("UPDATE opc_companies SET state=json_set(state,'$.tasks',json(?)) WHERE id=?").run(JSON.stringify(tasks),id);
  const offers=()=>send({action:"memoryList",id}).companies.find(row=>row.id===id).work.map(w=>w.id);
  const items=company=>send({action:"memoryList",id:company}).items;
  const reuse=()=>kenSource({profile,tasks},{contextFrom:next.id},memory());
  assert.ok(offers().includes(next.id));
  assert.throws(()=>save({...shared,companyIds,workIds:["goal:"+other,next.id]},other),/opc_changed/);
  assert.deepEqual(items(other),[shared]);
  assert.deepEqual(items(id),[shared]);
  const source={...note(id,"Follow up"),approved:true,workIds:[next.id]};
  const linked=save(source);
  assert.equal(reuse().references[0].note,source.note);
  save({...shared,note:"Changed source"},other);
  assert.throws(reuse,/opc_changed/);
  assert.ok(!offers().includes(next.id));
  assert.throws(()=>save(source),/opc_invalid/);
  assert.throws(()=>save({...linked,note:"Different instructions"}),/opc_changed/);
  assert.deepEqual(save(linked),linked);
  assert.deepEqual(save({...linked,approved:false}).workIds,[next.id]);
  assert.deepEqual(memory().context().references.map(row=>row.note),["Changed source"]);
});

test("profiles can withdraw approval from hidden and retired Ken assignments without gaining edit rights",t=>{
  let pending;
  const {db,send,web,id}=setup(t,false,(_,company)=>company===pending);
  const {id:other}=send({action:"create",profile,version:1});
  const task=()=>({ken:true,kind:"ken",id:randomUUID(),output:"Review",status:"review",memorySources:[]});
  const first=task(),latest=task();
  const tasks=turns=>db.prepare("UPDATE opc_companies SET state=json_set(state,'$.tasks',json(?)) WHERE id=?")
    .run(JSON.stringify(turns),id);
  const save=(item,extra={})=>web({action:"memorySave",id,item,...extra});
  const assign=work=>send({action:"memorySave",id,item:{...note(id,"Source"),approved:true,
    companyIds:[id,other],workIds:[work,"goal:"+other]}});
  tasks([first]);
  const retired=assign(first.id);
  tasks([latest,first]);
  const hidden=assign(latest.id);
  const withdrawal={...retired,approved:false};
  assert.throws(()=>save({...withdrawal,title:"Another fact"}),/opc_invalid/);
  assert.throws(()=>save({...withdrawal,workIds:[...withdrawal.workIds,"goal:"+id]}),/opc_changed/);
  assert.throws(()=>save({...withdrawal,companyIds:[id],workIds:[first.id]}),/opc_changed/);
  assert.throws(()=>save(withdrawal,{upload:randomUUID(),file:{name:"new.txt",size:3,type:"text/plain"}}),/opc_invalid/);
  assert.throws(()=>save({...retired,note:"Another source"}),/opc_invalid/);
  pending=other;
  assert.throws(()=>save(withdrawal),/opc_busy/);
  pending=undefined;
  const pause=paused=>db.prepare("UPDATE opc_companies SET state=json_set(state,'$.paused',json(?)) WHERE id=?")
    .run(JSON.stringify(paused),other);
  pause(true);
  assert.throws(()=>save(withdrawal),/opc_paused/);
  pause(false);
  for (const saved of [retired,hidden]) {
    const result=save({...saved,approved:false,workIds:[...saved.workIds].reverse()});
    assert.deepEqual(result,{...saved,approved:false,revision:2});
    assert.throws(()=>save({...result,approved:true}),/opc_invalid/);
  }
  assert.equal(approvedRevision(db,"alice",other),undefined);
  assert.equal(approvedRevision(db,"alice",id),undefined);
});

test("memory lists, desktop and private exports traverse a library larger than four MiB in stable byte-bounded pages",async t=>{
  const {db,send,web,id}=setup(t,true);
  for (let n=0;n<460;n++) send({action:"memorySave",id,item:note(id,"文".repeat(3000))});
  db.exec("UPDATE opc_memory SET changed=rowid % 3");
  const keys=db.prepare("SELECT key FROM opc_memory ORDER BY changed DESC,key").all().map(row=>row.key);
  const registration={legalName:"Private name",number:"2026",issuedOn:"",authority:""};
  send({action:"registrationSave",id,registration,revision:0});
  for (const [run,action] of [[send,"memoryList"],[web,"memoryList"],[web,"privateExport"]]) {
    let count=0,prior;
    const data=await memoryPages(command=>{
      assert.equal(command.action,action);
      assert.equal(command.after,prior?.next);
      assert.equal(command.version,prior?.version);
      const page=run(command);
      assert.ok(Buffer.byteLength(JSON.stringify(page))<=512*1024);
      assert.ok(page.items.length);
      if (page.next) {
        assert.equal(page.next,page.items.at(-1).key);
        assert.match(page.version,/^[a-f0-9]{64}$/);
      } else assert.ok(!Object.hasOwn(page,"next") && !Object.hasOwn(page,"version"));
      count++;
      prior=page;
      return page;
    },id,action);
    assert.ok(count>1);
    assert.deepEqual(data.items.map(item=>item.key),keys);
    assert.ok(Buffer.byteLength(JSON.stringify(data))>4*1024*1024);
    if (action==="privateExport") {
      assert.deepEqual(data.registration,registration);
      assert.equal(data.companies,undefined);
    } else {
      assert.equal(data.companies[0].id,id);
      assert.equal(data.registration,undefined);
    }
  }
  send({action:"memoryDelete",id,key:keys.at(-1),revision:1});
  assert.equal((await memoryPages(send,id)).items.length,459);
});

test("a continuation rejects changed company metadata, registrations, items and invalid cursors",t=>{
  const {send,web,id}=setup(t);
  for (let n=0;n<65;n++) send({action:"memorySave",id,item:note(id,"記".repeat(3000))});
  const list={action:"memoryList",id};
  const first=web(list);
  const request={...list,after:first.next,version:first.version};
  assert.deepEqual(web({action:"memorySave",id,item:first.items[0]}),first.items[0]);
  assert.ok(web(request).items.length);
  assert.throws(()=>web({...list,version:first.version}),/opc_invalid/);
  assert.throws(()=>web({...list,after:first.next}),/opc_invalid/);
  assert.throws(()=>web({...request,after:randomUUID()}),/opc_changed/);
  assert.throws(()=>web({...request,action:"privateExport"}),/opc_changed/);
  const exported=web({action:"privateExport",id});
  web({action:"registrationSave",id,registration:{legalName:"Change",number:"",authority:"",issuedOn:""},revision:0});
  assert.throws(()=>web({action:"privateExport",id,after:exported.next,version:exported.version}),/opc_changed/);
  assert.ok(web(request).items.length);
  send({action:"create",profile:{...profile,name:"Another"},version:1});
  assert.throws(()=>web(request),/opc_changed/);
  const current=web(list);
  const last=web({...list,after:current.next,version:current.version}).items.at(-1);
  web({action:"memorySave",id,item:{...last,title:"Changed"}});
  assert.throws(()=>web({...list,after:current.next,version:current.version}),/opc_changed/);
});

test("a shared write cannot strand another company's library beyond the page budget",t=>{
  const {db,send,web,id}=setup(t);
  const {id:other}=send({action:"create",profile,version:1});
  const insert=db.prepare("INSERT INTO opc_memory VALUES('alice',?,1,?,1)");
  const link=db.prepare("INSERT INTO opc_memory_links VALUES('alice',?,?,'[]')");
  const body=JSON.stringify({kind:"note",title:"Record",note:"文".repeat(3000),location:"",approved:false});
  db.exec("BEGIN");
  for (let i=0;i<1850;i++) {
    const key=randomUUID();
    insert.run(key,body);
    link.run(key,other);
  }
  db.exec("COMMIT");
  const item={...note(id,"Shared"),companyIds:[id,other]};
  assert.throws(()=>web({action:"memorySave",id,item}),/opc_limit/);
  assert.deepEqual(web({action:"memoryList",id}).items,[]);
  const first=web({action:"memoryList",id:other}).items[0];
  assert.ok(web({action:"memoryDelete",id:other,key:first.key,revision:first.revision}).deleted);
});

test("profile-only all-work approval respects hidden tasks and combined local objectives on every linked company",t=>{
  const {db,send,web,id}=setup(t);
  const {id:other}=send({action:"create",profile,version:1});
  const task=randomUUID(),objective=randomUUID();
  db.prepare("UPDATE opc_companies SET state=json_set(state,'$.tasks',json(?),'$.objective',json(?)) WHERE id=?")
    .run(JSON.stringify([{kind:"ken",ken:true,id:task,status:"review",output:"Plan"}]),JSON.stringify({id:objective,goal:profile.goal}),other);
  const list={action:"memoryList",id:other};
  assert.equal(web(list).companies.find(row=>row.id===other).work.length,1);
  const large={...note(other,"a".repeat(2100)),approved:true};
  const shared={action:"memorySave",id,item:{...large,companyIds:[id,other]}};
  const saved=send({action:"memorySave",id:other,item:{...large,workIds:[task]}});
  assert.throws(()=>web(shared),/opc_limit/);
  assert.equal(web({action:"memoryList",id}).items.length,0);
  send({action:"memorySave",id:other,item:{...saved,workIds:[objective]}});
  assert.throws(()=>web({...shared,item:{...shared.item,workIds:["goal:"+id,"goal:"+other]}}),/opc_limit/);
  assert.equal(web(list).items.length,1);
});

test("the shared web and desktop reader rejects malformed and mixed pages without returning a partial library",async()=>{
  const first={id:"one",companies:[{id:"one"}],items:[{key:"a"}],next:"cursor",version:"snapshot"};
  const last={id:"one",companies:first.companies,items:[{key:"b"}]};
  for (const patch of [{items:[]},{id:"other"},{companies:[]},{items:first.items},
    {version:"orphan"},{next:"cursor",version:"snapshot"},{next:"new",version:"changed"}]) {
    const pages=[first,{...last,...patch}];
    await assert.rejects(memoryPages(()=>pages.shift(),"one"),error=>error.code==="opc_invalid");
  }
});
