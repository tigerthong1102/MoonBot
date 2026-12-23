import {expect,it} from "vitest";
import {suggestedPlatform} from "./browser-download";
import labels from "./scan-iphone.json";
import languages from "../../shared/localization/registry.json";

it("covers every current language",()=>expect(Object.keys(labels).sort()).toEqual(languages.map(l=>l.id).sort()));
it.each([
  ["MacIntel", "Macintosh", 0, "macOS"],["MacIntel", "Macintosh", 5, "iOS"],
  ["Win32", "Windows NT 10.0", 5, "Windows"],["Linux x86_64", "Linux", 0, "Linux"],
  ["Linux x86_64", "Android", 5, "Android"],["Linux x86_64", "CrOS", 0, null],
  ["Linux aarch64", "Linux", 0, null],["iPhone", "iPhone", 1, "iOS"],["", "", 0, null]
] as const)("suggests a download for %s %s with %s touch points",(platform,userAgent,maxTouchPoints,expected)=>{
  expect(suggestedPlatform({platform,userAgent,maxTouchPoints})).toBe(expected);
});

it("prefers the reported platform to a conflicting user agent",()=>{
  const mac={platform:"MacIntel",userAgent:"Macintosh",maxTouchPoints:0};
  for (const os of ["Windows","Linux","iOS","Android"]) expect(suggestedPlatform({...mac,userAgentData:{platform:os}})).toBe(os);
});
