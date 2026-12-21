import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { json, readBody } from "../harness/http.ts";
import type { SideJobs } from "../side-jobs.ts";

import { inboxBotTextRoutes } from "./inbox-bot-text.ts";
import { dispatchRoutes } from "./table.ts";

it("returns only registered unique usernames for eligible local bots", async () => {
  const username = `bot_k${"a".repeat(64)}`;
  const bots: Array<{ id: string; name: string; groupUsername?: string; hidden?: boolean }> = [{ id: "first", name: "Scout", groupUsername: username }, { id: "second", name: "Scout" }, { id: "hidden", name: "Hidden", hidden: true }, { id: "held", name: "Held" }, { id: "offline", name: "Offline" }];
  const generateText = vi.fn(async () => "  Confirm delivery on Friday.  ");
  const routes = [inboxBotTextRoutes({ desktop: true, bots: () => bots, held: id => id === "held", jobs: { text: (_kind: string, id: string) => id === "offline" ? undefined : { generateText } } as unknown as SideJobs })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const auth = req.headers["x-fixture-service"] ? { kind: "loopback" as const, trust: "service" as const, scopes: ["client" as const] } : { kind: "loopback" as const, scopes: ["admin" as const] };
    await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/personal-inbox/bots`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ bots: [{ id: "first", name: "Scout", username }, { id: "second", name: "Scout" }] });
    for (const prior of [null, "The plan is ready."]) {
      const reply = await fetch(response.url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "first", locale: "en", topic: "  Delivery?  ", prior, roomHistory: "PRIVATE" }) });
      expect(await reply.json()).toEqual({ text: "Confirm delivery on Friday." });
      expect(generateText).toHaveBeenLastCalledWith(
        expect.stringContaining(JSON.stringify({ name: "Scout", language: "en", topic: "Delivery?", previousReply: prior ?? undefined })),
        expect.objectContaining({ maxOutputTokens: 512, outputTokenLimit: 512, finalTextOnly: true }),
      );
    }
    expect(generateText).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(generateText.mock.calls)).not.toContain("PRIVATE");
    async function create(artifact:string, result:string) {
      generateText.mockResolvedValueOnce(result);
      return fetch(response.url,{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({id:"first",locale:"en",artifact,topic:"Weekly plan",prior:"PRIVATE"})});
    }
    expect(await (await create("file","Friday report")).json()).toEqual({text:"Friday report"});
    expect(await (await create("skill","# Plan\nDo this")).json()).toEqual({text:"# Plan\nDo this"});
    const dashboard=await create("plugin",JSON.stringify({id:"summary",name:"Plan",rows:[{label:"Deliver",value:"Friday"}]}));
    expect(JSON.parse((await dashboard.json() as {text:string}).text)).toMatchObject({id:"summary",execution:"sandboxed-ui",capabilities:[]});
    expect((await create("plugin",'{"script":"danger"}')).status).toBe(422);
    expect((await create("file","token="+"a".repeat(54))).status).toBe(422);
    expect(JSON.stringify(generateText.mock.calls)).not.toContain("PRIVATE");
    for (const id of ["hidden", "held"]) {
      const duplicate = bots.find(bot => bot.id === id)!;
      duplicate.groupUsername = username;
      const blocked = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/personal-inbox/bots`);
      expect(await blocked.json()).toEqual({ bots: [{ id: "first", name: "Scout" }, { id: "second", name: "Scout" }] });
      delete duplicate.groupUsername;
    }
    const denied = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/personal-inbox/bots`, { headers: { "x-fixture-service": "true" } });
    expect(denied.status).toBe(403);
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
});
