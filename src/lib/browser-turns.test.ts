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
