import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { acquireLedger } from "../../apps/ai-pilot/restore-guard.mjs";
import { DatabaseSync } from "node:sqlite";
import { opcEntitled, opcReferrals } from "../../apps/ai-pilot/opc-commercial.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const server = fileURLToPath(new URL("../../apps/ai-pilot/server.mjs", import.meta.url));
const fixture = new URL("./mobile-chat-fixture.mjs", import.meta.url);
const guard = new URL("../../apps/ai-pilot/restore-guard.mjs", import.meta.url);
const commercial = new URL("../../apps/ai-pilot/opc-commercial.mjs", import.meta.url);

it.skipIf(process.platform === "win32")("recovers an approved draft and a pending step without replaying work or restoring refunded access", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opc-drill-"));
  const authority = join(dir, "authority");
  const first = join(dir, "first.sqlite");
  const fresh = join(dir, "fresh.sqlite");
  const env = { TMPDIR:dir, STARTUPBOT_PILOT_AUTHORITY:authority, STARTUPBOT_PILOT_DB:first };
  const run = (command, file) => spawnSync(process.execPath, [server, command], {
    env:{...env, STARTUPBOT_PILOT_DB:file}, timeout:15000, encoding:"utf8",
  });
  let lease, f;
  try {
    expect(run("init-empty",first).status).toBe(0);
    const crash = spawnSync(process.execPath, ["--input-type=module","-e",`
      import assert from "node:assert/strict";
      import { acquireLedger } from ${JSON.stringify(guard.href)};
      import { startMobileFixture } from ${JSON.stringify(fixture.href)};
      import { opcReferrals } from ${JSON.stringify(commercial.href)};
      const {ledger} = acquireLedger(process.env.STARTUPBOT_PILOT_DB,process.env.STARTUPBOT_PILOT_AUTHORITY,"serve");
      const f = await startMobileFixture({openLedger:()=>ledger});
      f.settings.opcSandboxCatalogVersion = f.config.version;
      ledger.issue("buyer");
      ledger.issue("partner");
      const referrals = opcReferrals(ledger,f.settings);
      referrals.attribute("buyer",referrals.code("partner"));
      const order = ledger.order("buyer","monthly",f.config,"order");
      ledger.trackSubscription(order,{id:"sub",metadata:{order:order.id},status:"active"});
      ledger.grant(order,{id:"grant",payment:"payment",start:Date.now()-1,end:Date.now()+3600000});
      const login = await f.login("buyer");
      const call = async (action,data) => {
        const r = await f.call("/opc",login,{account:"buyer",action,...data});
        const body = await r.json();
        assert.equal(r.status,200,JSON.stringify(body.error));
        return body;
      };
      const {id} = await call("create",{version:0,profile:{version:1,approved:true,locale:"vi",
        name:"Studio",goal:"Giữ khách",template:"agency",stage:"existing",consent:false,
        source:"Bảng giá",product:"Thiết kế",audience:"Cửa hàng"}});
      const {plan} = await call("plan",{id,revision:1,kinds:["brief","week"],limitMicros:0,confirm:id});
      await call("work",{id,plan:plan.id,kind:"brief"});
      const state = await call("read",{id});
      await call("accept",{id,revision:state.revision,task:state.tasks[0].id});
      assert.equal(f.generations.length,0);
      ledger.db.exec("BEGIN IMMEDIATE; DELETE FROM opc_companies");
      process.kill(process.pid,"SIGKILL");
    `], {env, encoding:"utf8", timeout:20000});
    expect(crash.signal,crash.stderr).toBe("SIGKILL");
    expect(run("restore-new",fresh).stderr).toContain("interrupted_owner");
    expect(run("recover-interrupted",fresh).status).toBe(0);
    expect(run("budget-status",first).stderr).toContain("ledger_rewind");

    lease = acquireLedger(fresh,authority,"serve");
    const {ledger} = lease;
    f = await startMobileFixture({openLedger:()=>ledger});
    f.settings.opcSandboxCatalogVersion = f.config.version;
    const login = await f.login("buyer");
    const call = async (action, data={}, status=200) => {
      const r = await f.call("/opc",login,{account:"buyer",action,...data});
      const body = await r.json();
      expect(r.status,JSON.stringify(body.error)).toBe(status);
      return body;
    };
    const {companies} = await call("list");
    expect(companies).toHaveLength(1);
    const {id} = companies[0];
    const state = await call("read",{id});
    expect(state.tasks).toMatchObject([{kind:"brief",status:"accepted"}]);
    expect(state.remaining).toEqual(["week"]);
    const plan = state.plan.id;
    expect((await call("work",{id,plan,kind:"brief"})).revision).toBe(state.revision);
    await call("work",{id,plan,kind:"week"});
    const completed = await call("read",{id});
    expect(completed.tasks).toHaveLength(2);
    expect(completed.remaining).toEqual([]);
    const referrals = opcReferrals(ledger,f.settings);
    expect(referrals.estimate("buyer","grant")).toMatchObject({status:"unknown",pendingMinor:null});
    const evidence = {amount:f.config.offers.monthly.amountMinor,currency:f.config.currency,
      payment:"payment",retainedTax:0,refunded:0};
    expect(referrals.estimate("buyer","grant",evidence).pendingMinor).toBe(Math.floor(evidence.amount/10));
    ledger.db.exec("INSERT INTO reversals VALUES ('refund','payment',1)");
    expect(referrals.estimate("buyer","grant",evidence).pendingMinor).toBeNull();
    expect(referrals.estimate("buyer","grant",{...evidence,refunded:1}).pendingMinor).toBe(Math.floor((evidence.amount-1)/10));
    await call("draft",{id,revision:completed.revision,kind:"marketing"},403);
    expect((await call("read",{id})).tasks).toEqual(completed.tasks);
    await call("revoke",{id,revision:completed.revision,confirm:id});
    expect(await call("read",{id})).toMatchObject({tasks:[],history:[],profile:{revoked:true}});
    expect(f.generations).toEqual([]);
    await new Promise(resolve=>f.server.close(resolve));
    lease.finish();
    lease = null;
    const status = run("budget-status",fresh);
    expect(status.status,status.stderr).toBe(0);
    expect(JSON.parse(status.stdout).unresolved.requests).toBe(0);
    const replacement = join(dir,"replacement.sqlite");
    expect(run("restore-new",replacement).status).toBe(0);
    const exported = new DatabaseSync(replacement,{readOnly:true});
    try {
      expect(opcEntitled(exported,"buyer",f.settings)).toBe(false);
      const row = exported.prepare("SELECT state FROM opc_companies WHERE owner=? AND id=?").get("buyer",id);
      const persisted = JSON.parse(row.state);
      expect(persisted).toMatchObject({paused:true,tasks:[],history:[],profile:{revoked:true}});
      expect(persisted.profile.source).toBeUndefined();
      expect(persisted.plan).toBeUndefined();
    } finally { exported.close(); }
  } finally {
    if (f?.server.listening) await new Promise(resolve=>f.server.close(resolve));
    if (lease?.ledger.db.isOpen) lease.ledger.db.close();
    if (f) rmSync(f.dir,{recursive:true,force:true});
    rmSync(dir,{recursive:true,force:true});
  }
}, 60000);
