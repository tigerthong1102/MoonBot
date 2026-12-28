// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot } from "./store";
import { forDirectSend } from "./direct-memory";

const memory = vi.hoisted(() => ({
  privateTurnOwner:vi.fn(), memoryOwner:vi.fn(), currentReferences:vi.fn(), referencesStillSaved:vi.fn(),
}));
vi.mock("@/lib/local-memory", () => memory);
const bot = {id:"one", title:"Assistant"} as Bot;
const action = {type:"send" as const, botId:bot.id, text:"Reply"};
const source = {scope:"personal",kind:"text",name:"Note",text:"Private text"};
const config = {features:{skillAuthoring:false,autoRecall:true}};
const prepare = () => forDirectSend(action, bot, () => ({bots:[bot],config}));
let changed: () => void;
const off = vi.fn();

beforeEach(() => {
  vi.stubGlobal("ogb", {personalAccount:{onChange:(callback:()=>void) => { changed=callback; return off; }}});
  config.features.autoRecall = true;
  memory.privateTurnOwner.mockResolvedValue("A");
  memory.memoryOwner.mockResolvedValue("A");
  memory.currentReferences.mockResolvedValue([source]);
  memory.referencesStillSaved.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it.each(["settings","read","retry","different owner"])("stops a private send on an account change during %s", async when => {
  const send = prepare();
  const post = vi.fn().mockResolvedValue({});
  if (when==="retry") await send.post(vi.fn().mockResolvedValue({}));
  if (when==="settings" || when==="retry") changed();
  if (when==="read") memory.memoryOwner.mockImplementationOnce(async () => { changed(); return "A"; });
  if (when==="different owner") memory.memoryOwner.mockResolvedValueOnce("B");
  await expect(send.post(post)).rejects.toMatchObject({name:"AbortError"});
  expect(post).not.toHaveBeenCalled();
  send.close?.();
  expect(off).toHaveBeenCalledOnce();
});

it.each(["no match","disabled","unavailable"])("rechecks the owner before a plain retry with %s", async when => {
  const send = prepare();
  const post = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({});
  if (when==="no match") memory.currentReferences.mockResolvedValueOnce([]);
  await expect(send.post(post)).rejects.toThrow("offline");
  if (when==="disabled") config.features.autoRecall=false;
  memory.memoryOwner.mockResolvedValueOnce(when==="unavailable" ? undefined : "B");
  await expect(send.post(post)).rejects.toMatchObject({name:"AbortError"});
  expect(post).toHaveBeenCalledOnce();
  send.close?.();
});

it("omits files removed while verifying the account before dispatch",async()=>{
  const send=prepare();
  const post=vi.fn().mockResolvedValue({});
  memory.referencesStillSaved.mockResolvedValueOnce(false);
  await send.post(post);
  await send.post(post);
  expect(post.mock.calls.map(([refs])=>refs)).toEqual([undefined,undefined]);
  send.close?.();
});

it.each(["deleted","replaced","disabled"])("never retries with %s sources", async when => {
  const send = prepare();
  const post = vi.fn().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue({});
  await expect(send.post(post)).rejects.toThrow("offline");
  expect(post.mock.calls[0][0]).toEqual([source]);
  if (when==="deleted") memory.currentReferences.mockResolvedValueOnce([]);
  if (when==="replaced") memory.currentReferences.mockResolvedValueOnce([{...source,text:"New note"}]);
  if (when==="disabled") config.features.autoRecall=false;
  await send.post(post);
  expect(post.mock.calls[1][0]).toBeUndefined();
  send.close?.();
});
