// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { deleteWithTwinSources, forPrivateTurn, memoryOwner, sheetContextReader } from "./local-memory";
import { notifyReferencePermissionChange, watchReferencePermission } from "./browser-reference-permission";

const session = vi.hoisted(() => vi.fn());
vi.mock("./relay-server", () => ({serverFetch:session}));
vi.mock("./companion-bridge", () => ({pageIsThisComputer:()=>true}));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

it("shares bounded legacy sheet reads between matching parts without losing the currency before a heading", async () => {
  const pages = Array.from({length:434}, (_,part) => ({
    id:"rates", scope:"twin" as const, part, text:"Plan A $19", sheetHeading:"",
  }));
  const read = vi.fn(async (_id:string,first:number,last:number) => pages.slice(first,last+1));
  const context = sheetContextReader(read);
  const matches = pages.slice(-32).reverse();
  for (const item of matches) expect((await context(item)).heading).toBe("");
  expect(read).not.toHaveBeenCalled();
  for (const item of matches) {
    const parent=await context({...item,sheetHeading:"Monthly prices:",sheetCurrency:""},true);
    expect(parent.heading).toBe("Monthly prices:");
  }
  expect(read).not.toHaveBeenCalled();
  const firstPage=vi.fn(async () => [{...pages[0],text:"Prices in USD:\nMonthly prices:\nPlan A $10\n"}]);
  const simple=sheetContextReader(firstPage,undefined,async (_,code)=>code==="usd");
  for (const scopedHeading of [true,2]) {
    const sheetHeading="Prices in USD:\nMonthly prices:";
    for (const item of matches) {
      const result=await simple({...item,sheetHeading,sheetCurrency:"Prices in USD:",scopedHeading},true);
      expect(result.heading).toBe(sheetHeading);
    }
  }
  expect(read).not.toHaveBeenCalled();
  expect(firstPage).toHaveBeenCalledTimes(1);
  expect(firstPage).toHaveBeenCalledWith("rates",0,0);
  const repeated=sheetContextReader(async (_id,first,last) => [
    {...pages[0],text:"Prices in USD:\nMonthly prices:\nPlan A $10\nPrices in USD:\nFor Beta only\nPlan 1 $15\n"},
    pages[1],pages[2],
  ].slice(first,last+1),undefined,async () => true);
  const scoped=await repeated({...pages[2],sheetHeading:"Prices in USD:\nMonthly prices:",sheetCurrency:"Prices in USD:",scopedHeading:true});
  expect(scoped.heading).toContain("For Beta only");
  const sparse = sheetContextReader(read,async () => false);
  for (const item of matches) await sparse(item,true);
  expect(read).not.toHaveBeenCalled();
  pages[0].text = "Prices in USD:\n";
  pages[1].text = "Monthly prices:\n";
  pages[416].text = "Prices in EUR:\n";
  for (const item of matches) {
    const found = await context({...item,sheetHeading:"Monthly prices:"});
    expect(found.heading).toBe("Monthly prices:");
    expect(found.currency).toBe(item.part>416 ? "Prices in EUR:" : "Prices in USD:");
  }
  expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(pages.length/16));
  expect(read.mock.calls.every(([,first,last]) => last-first+1<=18)).toBe(true);
  const oldCurrency=sheetContextReader(async () => [
    {...pages[0],text:"Prices in USD:\nFor Acme only\nPlan B $10 monthly\n"},
    pages[1],
  ]);
  expect((await oldCurrency({...pages[1],text:"Plan A $19 monthly",sheetCurrency:"Prices in USD:"})).heading)
    .toBe("Prices in USD:\nFor Acme only");
  const stale=sheetContextReader(async () => [
    {...pages[0],text:"Plan 60 $10 monthly\n"},
    {...pages[1],text:"billed in EUR\nPlan 61 $10 monthly\n"},
    pages[2],
  ]);
  const rebuilt=await stale({...pages[2],sheetHeading:"billed in EUR",sheetCurrency:""});
  expect(rebuilt.heading).toBeFalsy();
  expect(rebuilt.currency).toBeFalsy();
  const calls = read.mock.calls.length;
  expect((await context({...pages[1]})).currency).toBe("Prices in USD:");
  expect(read).toHaveBeenCalledTimes(calls);
  expect(await context({...matches[0],scope:"personal",sheetHeading:"Monthly prices:"})).toEqual({});
});

it("leaves local sources available when the Twin confirmation is stale", async () => {
  session.mockImplementation(async () => Response.json({kind:"loopback",environmentId:"workspace"}));
  const open = vi.fn();
  vi.stubGlobal("indexedDB", {open});
  const remove = vi.fn();
  const conflict = new Error("twin_changed");
  await expect(deleteWithTwinSources("device/workspace", remove, async () => { throw conflict; }))
    .rejects.toBe(conflict);
  expect(open).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("rechecks the owner after reading the Twin revision before opening storage", async () => {
  let account = "a";
  session.mockImplementation(async () => Response.json({kind:"loopback",environmentId:"workspace"}));
  vi.stubGlobal("ogb", {personalAccount:{localOwner:async () => account}});
  const open = vi.fn();
  vi.stubGlobal("indexedDB", {open});
  const remove = vi.fn();
  await expect(deleteWithTwinSources("a/workspace", remove, async () => { account = "b"; }))
    .rejects.toThrow("changed");
  expect(open).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("checks server permission after another tab saves and ignores late reads after focus or unmount", async () => {
  const changes = new EventTarget();
  const post = vi.fn(() => changes.dispatchEvent(new Event("message")));
  vi.stubGlobal("BroadcastChannel", class {
    addEventListener = changes.addEventListener.bind(changes);
    removeEventListener = changes.removeEventListener.bind(changes);
    postMessage = post;
    close() {}
  });
  const waiting = Promise.withResolvers<Response>();
  const closed = Promise.withResolvers<Response>();
  session.mockReturnValueOnce(waiting.promise)
    .mockResolvedValueOnce(Response.json({ allowReferences: false }))
    .mockResolvedValueOnce(Response.json({ allowReferences: true }))
    .mockReturnValueOnce(closed.promise);
  const changed = vi.fn();
  const stop = watchReferencePermission(changed);
  try {
    window.dispatchEvent(new Event("focus"));
    notifyReferencePermissionChange();
    expect(post).toHaveBeenCalledWith(null);
    expect(session).toHaveBeenCalledWith("/api/web/twin?references=1", expect.objectContaining({cache:"no-store",redirect:"error"}));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(false));
    waiting.resolve(Response.json({ allowReferences: true }));
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(changed.mock.calls).toEqual([[false], [true]]);
    notifyReferencePermissionChange();
  } finally {
    stop();
  }
  closed.resolve(Response.json({ allowReferences: false }));
  window.dispatchEvent(new Event("focus"));
  notifyReferencePermissionChange();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(session).toHaveBeenCalledTimes(4);
  expect(changed.mock.calls).toEqual([[false], [true]]);
});

it("keeps the original owner pinned across the desktop session probe even without an account event", async () => {
  let account = "first";
  vi.stubGlobal("ogb", {personalAccount:{localOwner:async () => account}});
  session.mockImplementation(async () => {
    account = "second";
    return Response.json({kind:"loopback",environmentId:"workspace"});
  });
  const changed = vi.fn();
  expect(await memoryOwner(changed)).toBeUndefined();
  expect(await memoryOwner(changed)).toBe("second/workspace");
  expect(changed).toHaveBeenCalledOnce();
});

it("withdraws the preview question on an unannounced switch during the first read", async () => {
  const localOwner = vi.fn().mockResolvedValueOnce("first").mockResolvedValueOnce("second");
  vi.stubGlobal("ogb", {personalAccount:{localOwner}});
  session.mockResolvedValueOnce(Response.json({kind:"loopback",environmentId:"workspace"}));
  const cancel = vi.fn();
  localStorage.setItem("startupbot.hasLocalReferences","1");
  try {
    expect(await forPrivateTurn("twin","Private question",cancel)).toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    localStorage.removeItem("startupbot.hasLocalReferences");
  }
});

it.each(["unresolved","failed probe","unavailable session"])("withdraws on a switch with %s", async mode => {
  const localOwner = vi.fn().mockResolvedValueOnce(mode==="unresolved" ? null : "first").mockResolvedValueOnce("device");
  vi.stubGlobal("ogb", {personalAccount:{localOwner}});
  if (mode==="failed probe") session.mockRejectedValueOnce(new TypeError("offline"));
  else session.mockResolvedValueOnce(new Response(null,{status:503}));
  const cancel = vi.fn();
  expect(await memoryOwner(cancel)).toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
});
