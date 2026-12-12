import { afterEach, beforeEach, expect, it } from "vitest";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

let f, alice, bob;
beforeEach(async () => {
  f = await startMobileFixture();
  f.settings.opcOwners = ["alice","bob"];
  alice = await f.login("alice");
  bob = await f.login("bob");
});
afterEach(async () => f.close());

const profile = {version:1, approved:true, locale:"vi", name:"Studio", goal:"Giữ khách",
  template:"agency", stage:"existing", consent:false, source:"Bảng giá", product:"Thiết kế", audience:"Cửa hàng"};
const call = (action,body={},cookie=alice) => f.call("/opc",cookie,{account:"alice",action,...body});
const create = (extra={}) => call("create",{version:0,profile,...extra});

it("binds account and company to the verified session and retains data controls after pilot removal", async () => {
  expect((await call("list",{},null)).status).toBe(401);
  expect((await call("list",{},bob)).status).toBe(409);
  const {id} = await (await create()).json();
  expect((await call("read",{id,account:"bob"},bob)).status).toBe(404);
  expect(await (await call("list",{account:"bob"},bob)).json()).toEqual({version:0,companies:[]});
  f.settings.opcOwners = [];
  expect((await create({version:1})).status).toBe(403);
  expect((await call("resume",{id,revision:1})).status).toBe(403);
  expect(await (await call("read",{id})).json()).toMatchObject({profile:{goal:profile.goal}});
  expect((await call("delete",{id,revision:1})).status).toBe(400);
  expect((await call("delete",{id,revision:1,confirm:id})).status).toBe(200);
  expect((await call("read",{id})).status).toBe(404);
  expect((await call("list")).status).toBe(200);
  expect(f.generations).toEqual([]);
});

it("serializes competing creates, edits and lost responses across restart",async () => {
  const pair = await Promise.all([create(),create()]);
  expect(pair.map(r=>r.status).sort()).toEqual([200,409]);
  const {id,revision} = await pair.find(r=>r.ok).json();
  await f.reopen();
  alice = await f.login("alice");
  const same = await call("replace",{id,revision,profile});
  expect(await same.json()).toMatchObject({revision,history:[]});
  const next = await call("replace",{id,revision,profile:{...profile,name:"New"}});
  expect(await next.json()).toMatchObject({revision:2,history:[{name:"Studio"}],profile:{name:"New"}});
  expect((await call("pause",{id,revision})).status).toBe(409);
  const revoked = await (await call("revoke",{id,revision:2})).json();
  expect(revoked).toMatchObject({paused:true,profile:{revoked:true},history:[],tasks:[]});
  expect(JSON.stringify(revoked)).not.toContain(profile.source);
  expect((await call("resume",{id,revision:3})).status).toBe(400);
  expect((await call("delete",{id,revision:3,confirm:id})).status).toBe(200);
  expect((await create()).status).toBe(409);
});

it("requires reviewed bounded inputs, checks issuer availability and retires company data with the owner", async () => {
  for (const bad of [{version:2},{approved:false},{name:" "},{product:"x".repeat(301)},
    {deadline:"2026-02-30"},{consent:"yes"},{locale:"unknown"}])
    expect((await create({profile:{...profile,...bad}})).status).toBe(400);
  expect((await create()).status).toBe(200);
  f.behavior.authOffline = true;
  expect((await call("list")).status).toBe(503);
  f.behavior.authOffline = false;
  const second = await call("create",{account:"bob",version:0,profile},bob);
  expect(second.status).toBe(200);
  f.settings.accountDeletionReview = true;
  const {receipt} = await (await f.call("/account-deletion/start",alice,{account:"alice"})).json();
  const result = await f.call("/account-deletion/confirm",alice,{account:"alice",receipt,otp:"12345678",
    confirm:"erase-personal-gateway-data-and-request-account-review"});
  expect(result.status).toBe(202);
  const db = f.ledger.db;
  expect(db.prepare("SELECT owner FROM opc_companies").all()).toEqual([{owner:"bob"}]);
  expect(db.prepare("SELECT owner FROM opc_versions").all()).toEqual([{owner:"bob"}]);
  expect((await call("read",{account:"bob",id:(await second.json()).id},bob)).status).toBe(200);
});
