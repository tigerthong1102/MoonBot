import { expect, it } from "vitest";
import { personalQuota } from "../../apps/ai-pilot/account-usage.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

it("keeps settled tokens and actual daily headroom separate, including earlier pending holds", async () => {
  const f = await startMobileFixture();
  try {
    async function login(id) {
      const email = id + "@example.test";
      await f.call("/code", null, {email});
      const {token} = await (await f.call("/login", null, {email, otp:"12345678", client:"companion", desktopDrafts:"deny"})).json();
      expect(token).toBeTruthy();
      return token;
    }
    const alice = await login("alice"), bob = await login("bob");
    const read = token => fetch(f.url + "/api/account-usage?account=alice", {
      headers:{authorization:"Bearer " + token, "x-startupbot-usage":"quota-v1"},
    });
    const now = Date.now();
    const add = f.ledger.db.prepare("INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,cost,input,output,provider) VALUES ('alice',?,?,'private-model','private-key',?,?,?,?,?)");
    add.run("prior", now-86400000, 50000, null, null, null, "openrouter");
    add.run("today", now, 150000, 100000, 800, 200, "openrouter");
    add.run("later", now, 25000, null, null, null, "openrouter");
    add.run("direct", now, 250000, 250000, null, null, "openai-direct");
    const response = await read(alice);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const data = await response.json();
    expect(data.account).toBe("alice");
    expect(data.engines).toHaveLength(2);
    expect(data.engines[0]).toMatchObject({usedPercent:70, input:800, output:200, partial:false, reserved:75000, available:75000, cap:250000});
    expect(data.engines[1]).toMatchObject({usedPercent:100, input:null, output:null, partial:false, blocked:true, available:0});
    expect(JSON.stringify(data)).not.toContain("private-");
    add.run("refused", now, 50000, 0, null, null, "openrouter");
    const mixed = await (await read(alice)).json();
    expect(mixed.engines[0]).toMatchObject({
      input:800, output:200, partial:true, usedPercent:70, reserved:75000, available:75000,
    });
    expect(JSON.stringify(mixed)).not.toContain("private-");
    expect((await (await read(bob)).json()).engines).toEqual([]);
    expect((await read("invalid")).status).toBe(401);
  } finally { await f.close(); }
});

it("counts only paired BYOK measurements for the current UTC day and provider", async () => {
  const f = await startMobileFixture();
  try {
    const db = f.ledger.db;
    const now = Date.UTC(2026, 11, 26, 12);
    const add = db.prepare(`INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,cost,input,output,provider)
      VALUES ('alice',?,?,?,'test-key',1000,?,?,?,?)`);
    const read = () => personalQuota(db, "alice", now, false).engines;
    add.run("old", now-86400000, "a", 0, null, null, "openrouter");
    add.run("hold", now, "a", null, 700, 100, "openrouter");
    expect(read()[0]).toMatchObject({input:null, output:null, partial:false, reserved:1000});
    add.run("zero", now, "a", 0, 0, 0, "openrouter");
    expect(read()[0]).toMatchObject({input:0, output:0, partial:false});
    add.run("input", now, "b", 300, 6, null, "openai-direct");
    add.run("output", now, "c", 400, null, 4, "openai-direct");
    expect(read()[1]).toMatchObject({input:null, output:null, partial:false, available:249300});
    add.run("first", now, "b", 200, 2, 1, "openai-direct");
    add.run("second", now, "c", 500, 5, 3, "openai-direct");
    expect(read()[1]).toMatchObject({input:7, output:4, partial:true, available:248600});
    expect(personalQuota(db, "alice", now, true).engines).toEqual([]);
  } finally { await f.close(); }
});
