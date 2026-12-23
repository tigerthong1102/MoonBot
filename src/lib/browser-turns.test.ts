import {expect,it} from "vitest";
import {inProgress,startBrowserTurn} from "./browser-turns";
it("scopes concurrent replies to individual threads",()=>{
  const first=startBrowserTurn("a");
  const second=startBrowserTurn("b");
  expect(inProgress("a")).toBe(true);
  second?.(false);
  expect(inProgress("b")).toBe(false);
  expect(inProgress("a")).toBe(true);
  first?.(true);
  expect(inProgress("a")).toBe(false);
});
it("does not release a newer reply on a stale completion",()=>{
  const stale=startBrowserTurn("k");
  const latest=startBrowserTurn("k");
  stale?.(true);
  expect(inProgress("k")).toBe(true);
  latest?.(false);
  expect(inProgress("k")).toBe(false);
  expect(startBrowserTurn(undefined)).toBeUndefined();
});

it("a stop during upload cannot interrupt a replacement send on the same thread",async()=>{
  const {stopBrowserTurn}=await import("./browser-turns");
  const first=startBrowserTurn("upload","one");
  const calls:string[]=[];
  const pending=stopBrowserTurn("upload",async(thread,id)=>{
    calls.push(thread+":"+id);
    return {stopped:false};
  });
  const second=startBrowserTurn("upload","two");
  first?.(true);
  await pending;
  expect(calls).toEqual(["upload:one"]);
  expect(inProgress("upload")).toBe(true);
  second?.(true);
});
