import assert from "node:assert/strict";
import test from "node:test";
import { renewBrowserGrant } from "./browser-lifetime.ts";

test("only verified and approved web device sessions renew, without minting new tokens", async t => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const web = "StartupBot Web";
  const day = 86400000;
  const updates: number[] = [];
  async function check(remaining: number, agent = web, verified = true, approved = true, requester = web) {
    const req = new Request("https://accounts.example.test/v1/me", {headers: {"user-agent":requester}});
    const db = {prepare: () => ({bind: (id:string) => ({first:() => approved && id === "grant"})})};
    const auth = {$context:{internalAdapter:{updateSession(token:string, data:{expiresAt:Date}) {
      assert.equal(token,"fixture");
      updates.push(+data.expiresAt);
    }}}};
    const identity = {user:{emailVerified:verified},session:{
      expiresAt:new Date(now+remaining*day), userAgent:agent, id:"grant", token:"fixture",
    }};
    await renewBrowserGrant(req, db as never, auth as never, identity as never);
  }
  await check(0);
  await check(-1);
  await check(170);
  await check(5, "Phone");
  await check(5, web, false);
  await check(5, web, true, false);
  await check(5, web, true, true, "Phone");
  assert.deepEqual(updates, []);
  await check(7);
  assert.deepEqual(updates, [now+180*day]);
});
