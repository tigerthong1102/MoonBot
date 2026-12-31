// @vitest-environment happy-dom
// @vitest-environment-options {"url":"https://app.startupbot.ai/"}
import { afterEach, expect, it, vi } from "vitest";
import { bindBrowserSession, enterGuestMode, serverFetch } from "./relay-server";

afterEach(()=>{vi.unstubAllGlobals()});

it("permits only the guest plan probe and verified same-origin plan drafts before a personal provider is connected", async () => {
  const path="/api/web/startupbot-plan";
  const request=vi.fn(async (_url:string,_init?:RequestInit) => Response.json({ ready:true }));
  vi.stubGlobal("fetch", request);
  enterGuestMode();
  expect((await serverFetch(path)).ok).toBe(true);
  expect((await serverFetch(path,{method:"POST"})).status).toBe(428);
  expect((await serverFetch(path+"?extra=1")).status).toBe(428);
  expect((await serverFetch(path+"/other")).status).toBe(428);
  expect(request).toHaveBeenCalledTimes(1);
  bindBrowserSession("fixture-plan");
  expect((await serverFetch(path,{method:"POST",body:"{}"})).ok).toBe(true);
  expect(new Headers(request.mock.lastCall?.[1]?.headers).get("x-startupbot-session")).toBe("fixture-plan");
  expect((await serverFetch(path,{method:"DELETE"})).status).toBe(428);
  expect(request).toHaveBeenCalledTimes(2);
});

it("keeps billing requests separate from the app session when returning from checkout", async () => {
  const request=vi.fn(async (_url:string,_init?:RequestInit) => Response.json({ ready:false }));
  vi.stubGlobal("fetch", request);
  bindBrowserSession("fixture-app");
  const url="https://startupbot.ai/billing/plan/status";
  const options: RequestInit={method:"POST",credentials:"include",redirect:"error",body:"{}"};
  await serverFetch(url,options);
  expect(request).toHaveBeenCalledExactlyOnceWith(url,options);
  expect(new Headers(request.mock.lastCall?.[1]?.headers).has("x-startupbot-session")).toBe(false);
});
