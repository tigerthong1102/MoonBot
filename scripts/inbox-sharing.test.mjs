// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { shareContent } from "../shared/inbox-share.ts";
import { canUseSkill, skillTitle, workRequest } from "../cloudflare/control-plane/inbox/public/inbox-share.js";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({ t:key => key }));

describe("sharing in direct chats and groups", () => {
  it("offers personal library actions only for Skills the server can read", () => {
    const file = { kind: "file", body: "SKILL.md", fileSize: 65536 };
    expect(canUseSkill({ kind: "skill" })).toBe(true);
    expect(canUseSkill(file)).toBe(true);
    expect(canUseSkill({ ...file, fileSize: 65537 })).toBe(false);
    expect(canUseSkill({ ...file, sealed: "packet" })).toBe(false);
    expect(canUseSkill({ ...file, sealed: "packet", privateURL: "blob:local" })).toBe(false);
  });

  it("recognizes direct requests and bot requests without treating quoted messages as commands", () => {
    expect(workRequest("/skill weekly-plan")).toEqual({kind:"skill", query:"weekly-plan"});
    expect(workRequest("@Research bot /plugin dashboard")).toEqual({bot:"Research bot",kind:"plugin",query:"dashboard"});
    expect(workRequest("Can you send me the weekly-plan skill?")).toEqual({kind:"skill",query:"weekly-plan"});
    expect(workRequest("Please share the plugin dashboard")).toEqual({kind:"plugin",query:"dashboard"});
    expect(workRequest("> @Planner /skill weekly-plan\nThanks")).toBeUndefined();
    expect(workRequest("> Please share the plugin dashboard\nAlready sent")).toBeUndefined();
    expect(workRequest("> Please share the plugin dashboard\n/skill weekly-plan")).toEqual({kind:"skill",query:"weekly-plan"});
    expect(workRequest("No action needed")).toBeUndefined();
  });
  it("keeps exact skill text, limits UTF-8 bytes and rejects credentials", () => {
    const body = "---\nname: weekly-plan\ndescription: Plan.\n---\n# Heading\nReview tasks.\n";
    expect(skillTitle(body)).toBe("weekly-plan");
    expect(skillTitle("# Heading\nReview tasks.")).toBe("Heading");
    expect(shareContent("skill",body)).toEqual({body,name:"SKILL.md"});
    expect(() => shareContent("skill","😀".repeat(17000))).toThrow("share_too_large");
    expect(() => shareContent("skill","token=" + "a".repeat(50))).toThrow("contains_secret");
    expect(() => shareContent("skill","\0")).toThrow("invalid_request");
  });
  it("accepts only static StartupBot panels and blocks credentials split across a label and value", () => {
    const panel = {id:"status",title:"Status",ui:"static",rows:[{label:"Status",value:"Ready"}]};
    const plugin = {manifestVersion:2,pluginApi:1,execution:"sandboxed-ui",id:"weekly",name:"Weekly",version:"1.2.3",capabilities:[],contributes:{panels:[panel]}};
    const read = (extra = {}) => shareContent("plugin",JSON.stringify({...plugin,...extra}));
    expect(read().name).toBe("weekly.plugin.json");
    expect(() => read({id:"../other"})).toThrow("invalid_plugin");
    expect(() => read({entry:"main.js"})).toThrow("invalid_plugin");
    panel.rows[0] = {label:"token",value:"x".repeat(32)};
    expect(() => read()).toThrow("contains_secret");
  });
});

it("distinguishes identically named bots when selecting a request recipient",async()=>{
  const {botAddress}=await import("../cloudflare/control-plane/inbox/public/inbox-share.js");
  const one={name:"Planner",id:crypto.randomUUID()},two={name:"Planner",id:crypto.randomUUID()};
  const first=botAddress(one,[one,two]),second=botAddress(two,[one,two]);
  expect(first).not.toBe(second);
  expect(workRequest("@"+first+" /skill sprint-plan")).toEqual({bot:first,kind:"skill",query:"sprint-plan"});
});
