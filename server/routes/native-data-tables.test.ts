// Modified for StartupBot.
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { BotRecord } from "../store.ts";
import type { RequestAuth } from "../request-auth.ts";
import { createNativeDataTablesRoutes, type NativeDataTablesDeps } from "./native-data-tables.ts";
import type { RouteContext } from "./table.ts";
const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"], companionDevice: "fixture" };
const bot = { id: "bot-a" } as BotRecord;
function invoke(deps: NativeDataTablesDeps, auth: RequestAuth = owner, method = "GET", path = "/api/bots/bot-a/data-summary", body?: unknown, query = "") {
  const json = vi.fn(); const res = Object.assign(new EventEmitter(), { setHeader: vi.fn(), writableEnded: false, destroyed: false });
  const readBody = vi.fn(async () => body);
  const run = createNativeDataTablesRoutes(deps)({ auth, path, method, url: new URL("http://127.0.0.1" + path + query), json, res, req: {}, readBody } as unknown as RouteContext);
  return Promise.resolve(run).then(() => ({ reply: json.mock.calls[0]?.slice(1), res, readBody }));
}
it("requires verified local admin, visible selected bot and exact method/body; never sends data on stale maintenance/visibility", async () => {
  const read = vi.fn(async () => ({ botId: bot.id, tables: [], limited: false }));
  const deps: NativeDataTablesDeps = { localAvailable: true, store: { bot: () => bot }, available: () => true, visibleBot: () => true, read };
  for (const auth of [{ kind: "loopback", scopes: ["admin", "client"] }, { kind: "loopback", scopes: ["client"], companionDevice: "member" }, { kind: "loopback", scopes: ["admin", "client"], trust: "service", companionDevice: "fixture" }, { kind: "session", scopes: ["admin", "client"], via: "bearer", session: {} }] as RequestAuth[]) expect((await invoke(deps,auth)).reply?.[0]).toBe(403);
  expect((await invoke({...deps,localAvailable:false})).reply?.[0]).toBe(403);
  expect((await invoke({...deps,available:()=>false})).reply?.[0]).toBe(503);
  expect((await invoke({...deps,visibleBot:()=>false})).reply?.[0]).toBe(404);
  for (const changed of [{hidden:true}, {home:{place:"remote"}}, {movedTo:{state:"moved"}}]) expect((await invoke({...deps,store:{bot:()=>({...bot,...changed}) as BotRecord}})).reply?.[0]).toBe(404);
  expect((await invoke(deps,owner,"POST")).reply?.[0]).toBe(405);
  expect((await invoke(deps,owner,"GET","/api/bots/bot-a/data-summary",undefined,"?table=other")).reply?.[0]).toBe(400);
  const path = "/api/bots/bot-a/data-preview";
  for (const body of [null, {}, {ref:"bad"}, {ref:"a".repeat(43),sql:"SELECT *"}, {table:"actual"}, {ref:"a".repeat(43),offset:1}]) expect((await invoke(deps,owner,"POST",path,body)).reply?.[0]).toBe(400);
  expect(read).not.toHaveBeenCalled();
  expect((await invoke(deps)).reply).toEqual([200,{botId:bot.id,tables:[],limited:false}]);
  expect(read).toHaveBeenLastCalledWith(bot.id,{kind:"summary"},expect.any(AbortSignal));
  await invoke(deps,owner,"POST",path,{ref:"a".repeat(43)});
  expect(read).toHaveBeenLastCalledWith(bot.id,{kind:"preview",ref:"a".repeat(43)},expect.any(AbortSignal));
  let visible = true;
  expect((await invoke({...deps,visibleBot:()=>visible,read:async()=>{visible=false;return{botId:bot.id,tables:[],limited:false}}})).reply?.[0]).toBe(404);
  let allowed = true;
  expect((await invoke({...deps,available:()=>allowed,read:async()=>{allowed=false;return{botId:bot.id,tables:[],limited:false}}})).reply?.[0]).toBe(503);
  const failed = await invoke({...deps,read:async()=>{throw new Error("/private/sensitive-file")}});
  expect(failed.reply).toEqual([503,{error:"Data tables are temporarily unavailable"}]);
  expect(failed.res.setHeader).toHaveBeenCalledWith("cache-control","private, no-store");
});
