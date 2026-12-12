import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { openLocalCompany } from "./opc-store.mjs";

const folders = [], stores = new Set();
function open(dir) {
  const store = openLocalCompany(dir);
  stores.add(store);
  return store;
}
function directory() {
  const dir = mkdtempSync(join(tmpdir(),"startupbot-company-"));
  folders.push(dir);
  return dir;
}
afterEach(() => {
  for (const store of stores) store.close();
  stores.clear();
  for (const dir of folders.splice(0)) rmSync(dir,{ recursive:true, force:true });
});
const profile = {version:1,approved:true,locale:"vi",stage:"existing",template:"agency",name:"Studio",
  goal:"Hai đơn hàng",product:"Menu",audience:"Quán cà phê",source:"Bảng giá",consent:true,
  customer:"Mai",question:"Có in không?",quote:"6 triệu đồng, chưa bao gồm in ấn."};
const create = {action:"create",version:0,profile};

it("keeps reviewed terms across a restart without importing accounts or contacting a model", () => {
  const dir=directory(), first=open(dir);
  const {id,revision}=first.run(create).data;
  const draft = first.run({id,revision,action:"draft",kind:"sales"}).data;
  expect(draft.tasks[0]).toMatchObject({modelCalls:0,providerCostMicros:0,status:"review"});
  expect(draft.tasks[0].output).toContain(profile.quote);
  const accept = {id,revision:draft.revision,action:"accept",task:draft.tasks[0].id};
  expect(first.run(accept).data.revision).toBe(3);
  first.close();
  stores.delete(first);
  const second=open(dir);
  expect(second.run(accept)).toEqual({error:"opc_changed"});
  expect(second.run({action:"visit",id}).data.tasks[0].status).toBe("accepted");
  expect(second.run({action:"delete",id,revision:3,confirm:id}).data.companies).toEqual([]);
});

it("rolls back invalid input, isolates desktop profiles and supports daily reminders", () => {
  const db=open(directory());
  expect(db.run({...create,owner:"bob"})).toEqual({error:"opc_invalid"});
  expect(db.run({...create,profile:{}})).toEqual({error:"opc_invalid"});
  const {id,revision}=db.run(create).data;
  expect(open(directory()).run({action:"read",id})).toEqual({error:"opc_missing"});
  const plan=db.run({id,revision,action:"schedule",time:"08:00",timeZone:"Asia/Ho_Chi_Minh",confirm:id});
  expect(plan.data.schedule.nextAt).toBeGreaterThan(Date.now());
});
