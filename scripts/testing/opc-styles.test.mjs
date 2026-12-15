import {mkdtemp,mkdir,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {buildCompanyStyles} from "../build-opc-renderer.mjs";

it("keeps desktop font URLs local to the packaged theme without changing the main UI",async({onTestFinished})=>{
  const ui=await mkdtemp(join(tmpdir(),"opc-theme-"));
  onTestFinished(()=>rm(ui,{recursive:true,force:true}));
  const assets=join(ui,"assets");
  await mkdir(assets);
  await writeFile(join(ui,"index.html"),'<link rel="stylesheet" crossorigin href="/assets/theme-1.css">');
  const css='@font-face{src:url(/assets/a.woff2),url("/assets/b.woff")}body{background:url(/assets/bg.png)}';
  await writeFile(join(assets,"theme-1.css"),css);
  await buildCompanyStyles(ui);
  expect(await readFile(join(assets,"theme-1.css"),"utf8")).toBe(css);
  expect(await readFile(join(assets,"opc-offline.css"),"utf8")).toBe(
    '@font-face{src:url(./a.woff2),url("./b.woff")}body{background:url(/assets/bg.png)}');
  await writeFile(join(ui,"index.html"),'<link rel="stylesheet" href="/assets/../missing.css">');
  await expect(buildCompanyStyles(ui)).rejects.toThrow("Missing desktop styles");
});
