import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { starterInbox } from "./starter.ts";
const roots: string[] = [];
function dir() { const r = mkdtempSync(join(tmpdir(), "starter-mail-")); roots.push(r); return r; }
afterEach(() => { for (const r of roots.splice(0)) rmSync(r,{ recursive:true, force:true }); });
it("reserves one receive-only inbox, verifies the issued address and keeps credentials off the public result", async () => {
  const root = dir();
  let email = "";
  const mock = vi.fn<typeof fetch>(async (input, init) => {
    expect(init?.redirect).toBe("error");
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      expect(Object.keys(body).sort()).toEqual(["source","username"]);
      expect(String(input)).toBe("https://api.agentmail.to/v0/agent/sign-up");
      email = body.username + "@agentmail.to";
      return Response.json({ inbox_id: email, organization_id: "org", api_key: "fixture-secret" });
    }
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fixture-secret");
    expect(String(input)).toBe("https://api.agentmail.to/v0/inboxes/" + encodeURIComponent(email));
    return Response.json({ inbox_id: email, email });
  });
  await expect(starterInbox(root,"alpha",false,mock)).rejects.toThrow();
  expect(mock).not.toHaveBeenCalled();
  const saved = await starterInbox(root,"alpha",true,mock);
  expect(saved).toEqual({ address:email, sendingEnabled:false, verified:true });
  expect(await starterInbox(root,"alpha",true,mock)).toEqual(saved);
  await expect(starterInbox(root,"beta",true,mock)).rejects.toThrow();
  expect(mock).toHaveBeenCalledTimes(3);
  const file = join(root,"starter-inbox","claim.enc");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file).includes("fixture-secret")).toBe(false);
});
it("never replays a timed out signup, even with concurrent requests", async () => {
  const root = dir();
  const mock = vi.fn<typeof fetch>(async () => { throw new Error("sensitive provider error"); });
  const response = await Promise.allSettled([starterInbox(root,"alpha",true,mock),starterInbox(root,"alpha",true,mock)]);
  expect(response.every(r => r.status === "rejected" && !String(r.reason).includes("sensitive"))).toBe(true);
  await expect(starterInbox(root,"alpha",true,mock)).rejects.toThrow();
  expect(mock).toHaveBeenCalledOnce();
});
it("rejects a mismatched address and never uses its credential", async () => {
  const mock = vi.fn<typeof fetch>(async () => Response.json({ inbox_id: "other@example.test", organization_id: "org", api_key:"private" }));
  await expect(starterInbox(dir(),"alpha",true,mock)).rejects.toThrow();
  expect(mock).toHaveBeenCalledOnce();
});
