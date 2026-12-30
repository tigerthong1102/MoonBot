// Real account window, preload, IPC and server. All accounts and Zalo requests are local fixtures.
import { app, BrowserWindow, shell } from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { createMobileAccountChatWindow } from "../../electron/mobile-account-chat-window.mjs";
import { shopFixture } from "./zalo-shop-fixture.mjs";

const profile=mkdtempSync(join(tmpdir(),"startupbot-zalo-smoke-"));
app.setPath("userData",profile);
app.on("quit",()=>rmSync(profile,{recursive:true,force:true}));
process.env.STARTUPBOT_ZALO_OFFICIAL_PILOT="1";
process.env.STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT="1";
async function smoke() {
  const {f,activate,hook,event,command,bot}=await shopFixture();
  const realFetch=globalThis.fetch,open=shell.openExternal;
  const origin=f.settings.mobileOrigin,email="alice@example.test",urls=[];
  try {
    f.grant("alice");
    await f.call("/code",null,{email});
    const {token}=await (await f.call("/login",null,{email,otp:"12345678",client:"companion",desktopDrafts:"deny"})).json();
    const phone=async path=>{
      const res=await realFetch(f.url+"/api/"+path,{headers:{authorization:"Bearer "+token}});
      assert.equal(res.status,200);
      return res.json();
    };
    const phoneShop=async()=>{
      const response=await realFetch(f.url+"/api/zalo-shop",{method:"POST",headers:{
        authorization:"Bearer "+token,"content-type":"application/json"},
        body:JSON.stringify({action:"sync",account:"alice",historyGeneration:0})});
      assert.equal(response.status,200);
      return response.json();
    };
    const {bots}=await phone("bots");
    assert.ok(bots.length);
    globalThis.fetch=(url,init)=>{
      const raw=String(url);
      if(raw.startsWith(origin+"/")){
        assert.equal(init.redirect,"error");
        return realFetch(f.url+raw.slice(origin.length),init);
      }
      assert.ok(raw.startsWith(f.url+"/"));
      return realFetch(url,init);
    };
    shell.openExternal=async url=>{urls.push(url);};
    let failed=false;
    const chat=createMobileAccountChatWindow({STARTUPBOT_ACCOUNT_CHAT_ORIGIN:origin,STARTUPBOT_ACCOUNT_CHAT_SIGN_IN:"email"},
      ()=>{failed=true;},undefined,f.settings.accountOrigin);
    chat.applySkin("daylight");
    // Do not bring the QA app to the foreground of the operator's computer.
    const show=BrowserWindow.prototype.show;
    BrowserWindow.prototype.show=BrowserWindow.prototype.showInactive;
    try {chat.open({companionAccountToken:[...f.tokens.keys()][0],companionAccountUserId:"alice",companionAccountEmail:email},"vi");} finally {BrowserWindow.prototype.show=show;}
    const [window]=BrowserWindow.getAllWindows();
    window.webContents.setBackgroundThrottling(false);
    const js=code=>window.webContents.executeJavaScript(code);
    async function check(label,test){
      for(let i=0;i<70 && !failed;i++){
        await delay(200);
        if(await test()){console.log(label,"PASS");return;}
      }
      throw Error(label+" (opened="+urls.length+", ready="+await ready()+", failed="+failed+")");
    }
    const ready=()=>js("!document.querySelector('#zaloShop').hidden && !document.querySelector('#zaloShop').disabled");
    await check("Desktop sign-in",()=>js("document.querySelector('#login')?.hidden===false"));
    await js("document.querySelector('#email').value='alice@example.test';document.querySelector('#legacyCode').click()");
    await check("Local code requested",()=>js("!document.querySelector('#otp').hidden && !document.querySelector('#otp').disabled"));
    await js("document.querySelector('#otp').value='12345678';document.querySelector('#otp').dispatchEvent(new Event('input'));document.querySelector('#loginButton').click()");
    await check("Zalo available in signed-in desktop session",ready);
    await check("Click visible Zalo logo",()=>js(`(()=>{
      const btn=document.querySelector('#zaloShop');
      if(btn.disabled || btn.hidden || !(btn.querySelector('svg.zalo-symbol')?.getBoundingClientRect().width >= 24))return false;
      btn.click();
      return true;
    })()`));
    await check("+ Zalo opens scoped shop",async()=>urls.length===1 && await ready());
    assert.equal(urls[0],origin+"/mobile#zalo");
    await js("document.querySelector('#preferences').click();document.querySelector('#consent').click()");
    await js("const input=document.querySelector('#prompt');input.value='Ken, xuất sổ Zalo tháng 12/2025 ra PDF';input.dispatchEvent(new Event('input'));document.querySelector('#send').click()");
    await check("December PDF opened by command",async()=>urls.length===2 && await ready());
    assert.equal(urls[1],origin+"/mobile#zalo-books-2025-12-export-pdf");
    const {thread}=await activate();
    const selectedBefore=(await phone("bots")).bots.map(b=>[b.id,b.threadId]);
    const draft="Bản nháp riêng đang viết";
    await js("const field=document.querySelector('#prompt');field.value="+JSON.stringify(draft)+";field.dispatchEvent(new Event('input'));field.focus();field.setSelectionRange(4,8)");
    const before=await js("((field)=>[document.activeElement.id,field.value,field.selectionStart,field.selectionEnd])(document.querySelector('#prompt'))");
    const buy=event("buyer","2 cơm gà");
    for(const e of [buy,buy])assert.equal((await hook(e)).status,200);
    assert.equal(bot.sent.length,1);
    assert.equal((await phoneShop()).orders[0].phase,"missing");
    assert.deepEqual(await js("((field)=>[document.activeElement.id,field.value,field.selectionStart,field.selectionEnd])(document.querySelector('#prompt'))"),before);
    assert.equal(before[1],draft);
    await js("document.querySelector('#prompt').value='';document.querySelector('#prompt').dispatchEvent(new Event('input'));document.querySelector('#refresh').click()");
    await check("Incoming thread visible",async()=>await ready() && await js("Array.from(document.querySelector('#threads').options).some(x=>x.value==="+JSON.stringify(thread)+")"));
    await js("document.querySelector('#threads').value="+JSON.stringify(thread)+";document.querySelector('#threads').dispatchEvent(new Event('change'))");
    const shows=text=>js("document.querySelector('#transcript').innerText.includes("+JSON.stringify(text)+")");
    await check("Ken asks for address",()=>shows("địa chỉ"));
    assert.ok(await js("document.querySelector('#prompt').disabled && document.querySelector('#send').disabled"));
    assert.equal((await hook(event("buyer","12 Lê Lợi, Quận 1"))).status,200);
    await check("Live desktop quote matches phone and web",()=>shows("105.000 ₫"));
    assert.deepEqual((await phone("bots")).bots.map(b=>[b.id,b.threadId]),selectedBefore,"reading the shop must leave the selected chat unchanged");
    const native=await phoneShop(),web=await command("sync");
    assert.equal(native.orders[0].total,105000);
    assert.ok(!await shows("Lê Lợi"),"the activity log must not copy the delivery address");
    assert.deepEqual(native.orders,web.orders);
    assert.equal(f.generations.length,0);
    assert.ok(!await shows("synthetic-only"));
    window.hide();
    let interruptions=0;
    window.on("focus",()=>interruptions++).on("show",()=>interruptions++);
    const count=bot.sent.length;
    assert.equal((await hook(event("independent","Menu"))).status,200);
    await check("Background bot answers while desktop is hidden",async()=>bot.sent.length===count+1);
    assert.equal(interruptions,0);
    assert.equal(urls.length,2);
    assert.equal(window.isVisible(),false);
    assert.equal(window.isFocused(),false);
    console.log("No foreground activation, draft edits, external tabs or control of the desktop PASS");
    chat.sync({});
    assert.ok(window.isDestroyed());
    console.log("One order, zero model calls, closed on account change PASS");
  } finally {
    for(const w of BrowserWindow.getAllWindows())w.destroy();
    globalThis.fetch=realFetch;shell.openExternal=open;
    await f.close();
  }
}
app.whenReady().then(smoke).then(()=>app.exit(0),error=>{console.error(error.message);app.exit(1);});
