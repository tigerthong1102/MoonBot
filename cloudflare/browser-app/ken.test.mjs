import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import test from "node:test";
import {animalSpecies,starterAnimals} from "../../shared/bot-body.ts";
import {sqlite} from "./sqlite.mjs";
import {guestArtwork} from "./ken.mjs";

test("Guest art uses desktop starters per language and network without writing the IP to the URL",async()=>{
  for (const language of ["en","vi","zh-TW"]) {
    const names=new Set();
    for (let i=1;i<=80;i++) {
      const ip="192.0.2."+i;
      const asset=await guestArtwork(ip,language,"fixture");
      assert.equal(asset,await guestArtwork(ip,language,"fixture"));
      assert.match(asset,/^\/animals\/animal-[a-z]+(?:-[23])?\.png$/);
      assert.ok(starterAnimals(language).includes(animalSpecies(asset.split("/").pop().slice(0,-4))));
      assert.ok(existsSync(new URL("../../public"+asset,import.meta.url)));
      names.add(asset);
    }
    assert.ok(names.size>12);
  }
});

test("New users can start with different mascots, reconnect keeps the saved identity and edits",async t=>{
  const seen=new Set();
  let draw=0.12;
  t.mock.method(Math,"random",()=>draw);
  for(const owner of ["alpha","beta"]){
    const db=sqlite();
    t.after(()=>db.close());
    const run=async(path="bots",method="GET",data={})=>(await db.start(owner).handle(new URL("/api/"+path,"https://app.startupbot.ai"),method,data)).json();
    const [ken]=(await run()).bots;
    assert.equal(ken.name,"Ken");
    assert.equal(ken.title,"CEO");
    seen.add(ken.mascotBody);
    draw=0.87;
    assert.equal((await run()).bots[0].mascotBody,ken.mascotBody);
    const next=(await run("bots","POST",{name:"Nova"})).bot;
    assert.notEqual(animalSpecies(next.mascotBody),animalSpecies(ken.mascotBody));
    await run("bots/"+ken.id,"PATCH",{title:"Director",mascotBody:"animal-panda"});
    const [saved]=(await run()).bots;
    assert.equal(saved.title,"Director");
    assert.equal(saved.mascotBody,"animal-panda");
  }
  assert.equal(seen.size,2);
});
