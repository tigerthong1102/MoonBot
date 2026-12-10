import {expect,it} from "vitest";
import {phoneClock,withPhoneClock} from "../../apps/ai-pilot/mobile-clock.mjs";

it.each([["2026-12-10T08:55:00Z","15:55"],["2026-12-10T09:05:00Z","16:05"]])("renders %s in the phone zone", (utc,time)=>{
  const hint=phoneClock({"x-startupbot-phone-time":String(Date.parse(utc)/1000),"x-startupbot-time-zone":"Asia/Ho_Chi_Minh"});
  expect(hint).toContain("2026-12-10 "+time);
});
it("ignores malformed metadata and keeps the original billing identity intact",()=>{
  const req={messages:[{role:"system",content:"instructions"},{role:"user",content:"hello"}]};
  expect(phoneClock({"x-startupbot-phone-time":"1796900000","x-startupbot-time-zone":"invalid/instruction"})).toBeNull();
  expect(withPhoneClock(req,null)).toBe(req);
  expect(withPhoneClock(req,"local time").messages[0].content).toBe("instructions local time");
  expect(req.messages[0].content).toBe("instructions");
});
it("supports Foundation fixed offsets and daylight-saving changes",()=>{
  const at=(date,zone)=>phoneClock({"x-startupbot-phone-time":String(Date.parse(date)/1000),"x-startupbot-time-zone":zone});
  expect(at("2026-01-01T23:30Z","GMT+0530")).toContain("2026-01-02 05:00");
  expect(at("2026-03-08T07:05Z","America/New_York")).toContain("2026-03-08 03:05");
});
