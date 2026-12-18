import {readFileSync} from "node:fs";
import {expect,it} from "vitest";
import {kenTurn} from "../../apps/ai-pilot/opc-ken-turn.mjs";
import {marketGuidance} from "../../apps/ai-pilot/opc-market-guidance.mjs";
import {businessTypes} from "../../apps/ai-pilot/opc-roles.js";
import {companyText} from "../../apps/ai-pilot/opc-copy.js";
import names from "../../shared/app-language-names.json" with {type:"json"};

const read = path => readFileSync(new URL("../../"+path,import.meta.url),"utf8");
const apple = JSON.parse(read("ios/App/Localizable.xcstrings")).strings;

it("keeps the native and server profile identifiers in sync",()=>{
  const code=read("ios/Sources/CompanionCore/Company.swift");
  const list=code.split("static let businessTypes = [")[1].split("]")[0];
  expect([...list.matchAll(/"([^"]+)"/gu)].map(m=>m[1])).toEqual(businessTypes);
  expect(businessTypes.slice(0,2)).toEqual(["unknown","custom"]);
  for (const key of businessTypes) expect(companyText("vi")(key)).toBeTruthy();
});

it.each(Object.keys(names))("provides every business choice and task correction in %s",locale=>{
  const mac=JSON.parse(read("src/locales/"+locale+".json"));
  const language=({"pt-br":"pt-BR",zh:"zh-Hans","zh-tw":"zh-Hant"})[locale]??locale;
  const suffix=({en:"",id:"-in","pt-br":"-pt-rBR","zh-tw":"-zh-rTW"})[locale]??"-"+locale;
  const android=read("android/app/src/main/res/values"+suffix+"/startupbot_business.xml");
  expect(apple.Priority.localizations[language].stringUnit.value).toBe(mac["kenGoal.company.priority"]);
  const ios=key=>apple["business."+key].localizations[language].stringUnit.value;
  expect([...android.matchAll(/<item>([^<]+)<\/item>/gu)].map(m=>m[1])).toEqual(businessTypes.map(ios));
  for (const key of ["Title","Area","Ask","Prompt"]) {
    expect(android).toContain('name="ken_market_'+key.toLowerCase()+'">'+ios("market"+key)+"</string>");
  }
  const area="Bến Tre, VN";
  const prompt=ios("marketPrompt");
  expect(prompt.split("◇")).toHaveLength(2);
  const question=[ios("marketTitle")+" · Lotus",prompt.replace("◇",area)].join("\n");
  expect(kenTurn({action:"kenAsk",question}).question).toBe(question);
  expect(marketGuidance(question)).toContain("exact area");
  for (const key of ["correction","remember","saved","empty","expires","forget","unavailable"]) expect(android).toContain(ios(key));
  for (const key of [...businessTypes,"businessLabel","useBusiness",
    "marketTitle","marketArea","marketDue","marketHelp","marketName","marketAdd","marketIdeas","marketNote",
    "marketSave","marketRemove","marketDelete","marketAsk","marketPrompt"]) {
    const label=mac["kenGoal.company."+key];
    expect(label?.trim()).toBeTruthy();
    if (!["shop","agency","saas"].includes(key)) expect(label).toBe(ios(key));
  }
});
