import {existsSync} from "node:fs";
import {mkdtemp,mkdir,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {expect,it} from "vitest";
import {buildCompanyStyles} from "../build-opc-renderer.mjs";
import {CHROME_PATH,openHeadlessChrome} from "./headless-chrome.ts";

it.runIf(existsSync(CHROME_PATH))("scrolls only the company panel below a wrapped profile header",async({onTestFinished})=>{
  const profile=await mkdtemp(join(tmpdir(),"opc-layout-"));
  let page;
  onTestFinished(async()=>{
    page?.close();
    if (!page || await page.exited(5000)) await rm(profile,{recursive:true,force:true,maxRetries:3});
  });
  page=await openHeadlessChrome(profile);
  const html=await readFile("electron/opc.html","utf8");
  const css=await readFile("electron/opc.css","utf8");
  const fixture="<!doctype html><style>"+css+"</style>"+html.slice(html.indexOf("<body>"));
  await page.send("Page.navigate",{url:"data:text/html;charset=utf-8,"+encodeURIComponent(fixture)});
  await page.until("document.getElementById('opc')");
  await page.evaluate(`(()=>{
    document.getElementById("loadError").hidden=true;
    document.getElementById("location").textContent="Encrypted on this computer · No synchronization";
    for (const text of ["Lock and close","Encrypted backup"]) {
      const button=document.createElement("button");
      button.textContent=text;
      document.querySelector("header").append(button);
    }
    const panel=document.getElementById("opc");
    panel.hidden=false;
    panel.open=true;
    document.getElementById("opcContent").textContent="Company report ".repeat(1000);
  })()`);
  for (const width of [360,860]) {
    await page.send("Emulation.setDeviceMetricsOverride",{width,height:500,deviceScaleFactor:1,mobile:false});
    const layout=await page.evaluate(`(()=>{
      const panel=document.getElementById("opc");
      const header=document.querySelector("header");
      panel.scrollTop=panel.scrollHeight;
      return {
        wrapped: header.lastElementChild.offsetTop > header.firstElementChild.offsetTop + 10,
        pageOverflow: document.documentElement.scrollHeight-innerHeight,
        panelScrolled: panel.scrollTop>0,
        visible: panel.getBoundingClientRect().top>=header.getBoundingClientRect().bottom &&
          panel.getBoundingClientRect().bottom<=innerHeight,
      };
    })()`);
    if (width===360) expect(layout.wrapped).toBe(true);
    expect(layout).toMatchObject({pageOverflow:0,panelScrolled:true,visible:true});
  }
},45000);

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
