import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";
import { ownTurnText, recordedRoomTurns } from "./testing/room-handoff-agent.ts";
import { waitForExit } from "./testing/cleanup.ts";

it("lets a person teach a private procedure, correct it, save it and find it on the same bot", async () => {
  const fixture = await launchVerificationServer({}, undefined, undefined, undefined, undefined, { scripted: true });
  try {
    const { url, dataDir } = fixture.info;
    const script = join(dataDir, "room-plan.json");
    const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
    const bot = (await cli("new-bot", "--name", "Ken", "--section", "Operations")).bot;
    const other = (await cli("new-bot", "--name", "Lee", "--section", "Operations")).bot;
    const patch = await fetch(url + "/api/config", {method:"PATCH", headers:{origin:url,"content-type":"application/json"},
      body:JSON.stringify({features:{skillAuthoring:true,skillsLibrary:true,shareLearnedSkills:"auto"}})});
    expect(patch.ok).toBe(true);
    const saved = async (id: string) => {
      const result = await fetch(url + "/api/bots/" + id + "/skills", {headers:{origin:url}});
      const response = await result.json() as {skills:{name:string;enabled:boolean}[]};
      return response.skills.find(skill=>skill.name==="packing-proof");
    };
    const skill_md = "---\nname: packing-proof\ndescription: Check packing for the North studio.\n---\n\n# Packing\n\n1. Count sealed cartons.\n2. Stop on any discrepancy.";
    const steps = [
      { tool:"skill_manage", arguments:{ action:"create", all_bots:true, source:"conversation", skill_md }, expectError:true },
      { tool:"skill_manage", arguments:{ action:"create", source:"conversation", skill_md }, expectError:false },
    ];
    const turns: unknown[] = [];
    const send = async (text: string, save=false) => {
      turns.push({reply:"Recorded", steps:save?steps:[]});
      writeFileSync(script,JSON.stringify({[bot.id]:{turns}}));
      await cli("send","--bot",bot.id,"--task",bot.activeTaskId,"--text",text);
      expect((await cli("wait","--bot",bot.id,"--task",bot.activeTaskId,"--timeout","25")).status).toBe("settled");
      return ownTurnText(recordedRoomTurns(script).filter(r => r.botId === bot.id).at(-1)?.prompt);
    };
    expect(await send("/learn --teach North studio packing")).toContain("Owner training session");
    await send("/learn --step Count boxes.");
    await send("/learn --fix 1 Count sealed cartons.");
    await send("/learn --step Stop on any discrepancy.");
    const preview = await send("/learn --review");
    expect(preview).toContain("dry-run");
    expect(preview).toContain("Count sealed cartons.");
    expect(await saved(bot.id)).toBeUndefined();
    expect(await send("/learn --save",true)).toContain("reviewed procedure");
    expect(await saved(bot.id)).toMatchObject({enabled:true});
    expect(await saved(other.id)).toBeUndefined();
  } finally {
    await waitForExit(fixture.child,{signal:"SIGTERM"});
  }
},120000);
