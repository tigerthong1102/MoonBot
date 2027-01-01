import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tagPage, accountKey, analyticsSilenced, createDesktopGa } from "./ga4.mjs";

const id = "a".repeat(32);
test("stream isolation, bounded identifiers and cross-platform account derivation", () => {
  for (const [platform, os] of Object.entries({darwin:"macos",linux:"linux",win32:"windows"})) {
    const html = tagPage("testing", id, platform, "1.0.1");
    assert.ok(html.includes(os));
    assert.match(html, /G-68HNFBDDV7/);
    assert.doesNotMatch(html, /G-Z99Z5F09KX|G-Y867MBHCYT/);
    assert.match(html, /"send_page_view":false/);
    assert.match(html, /ad_user_data:"denied"/);
    assert.doesNotMatch(tagPage("production", id, platform, "1.0.1"), /debug_mode|G-68HNFBDDV7/);
  }
  assert.throws(() => tagPage("testing", "private", "win32", "1.0.1"));
  assert.throws(() => tagPage("testing", id, "darwin", "1.0.1</script>"));
  assert.equal(accountKey("person@example.invalid"), null);
  const hash = value => createHash("sha256").update(value).digest("hex");
  const origin = "https://example.invalid";
  assert.equal(accountKey(id, origin), hash("startupbot-ga4-v1:mobile-"+hash(JSON.stringify([origin,id]))));
});

test("development, CI and smoke never select production", () => {
  assert.ok(analyticsSilenced({packaged:false,env:{}}));
  assert.equal(analyticsSilenced({packaged:false,env:{STARTUPBOT_GA4_QA:"1"}}), false);
  for (const env of [{STARTUPBOT_GA4_QA:"1"},{CI:"true"},{OMB_SMOKE_TEST:"1"}]) assert.ok(analyticsSilenced({packaged:true,env}));
});

test("only fixed events reach the sandbox and opt-out closes it", async () => {
  const calls = [];
  let enabled = false, closed = false, privacy = {};
  class View {
    constructor(options) {
      assert.equal(options.webPreferences.sandbox, true);
      assert.equal(options.webPreferences.nodeIntegration, false);
      assert.equal(options.webPreferences.preload, undefined);
      this.webContents = { isDestroyed:()=>closed, close:()=>{closed=true;}, setWindowOpenHandler(){}, on(){},
        loadURL: async () => {}, executeJavaScript: async js=>calls.push(js) };
    }
  }
  let intercept;
  const forwarded = [];
  const isolated = {
    setPermissionRequestHandler(){}, setPermissionCheckHandler(){},
    protocol:{handle(_scheme, handler){intercept = handler;}},
    fetch: request => forwarded.push(request.url)
  };
  const send = createDesktopGa({
    app:{getPath:()=>"/nonexistent-ga4-fixture", getVersion:()=>"1.0.1", isPackaged:true, on(){}},
    WebContentsView:View, session:{fromPartition:()=>isolated},
    prefs:{analytics:()=>enabled,analyticsId:()=>id}, readConfig:()=>({privacy}), account:()=>null, env:{}
  });
  await send("message_sent");
  enabled = true;
  privacy = {offTheGrid:true};
  await send("message_sent");
  privacy = {};
  await send("private data");
  await send("api_key_saved");
  assert.equal(calls.length,0);
  await send("message_sent",{prompt:"secret"});
  await send("app_opened");
  await send("desktop_engagement",1234);
  assert.equal(calls.join("").match(/app_first_open/g)?.length,1);
  assert.match(calls.join(""), /message_sent",\{"surface":"desktop","environment":"production","app_os":"/);
  assert.match(calls.join(""), /engagement_time_msec":1234/);
  assert.doesNotMatch(calls.join(""), /secret|prompt|api_key/);
  const endpoint = "https://www.google-analytics.com/g/collect?tid=G-Z99Z5F09KX&cid=";
  const hit = {url: endpoint + id + "&en=app_opened"};
  intercept({url: endpoint + "other&en=app_opened"});
  intercept({url: endpoint + id + "&en=page_view"});
  intercept({url: hit.url.replace("G-Z99Z5F09KX", "G-68HNFBDDV7")});
  intercept(hit);
  enabled = false;
  intercept(hit);
  assert.deepEqual(forwarded, [hit.url]);
  await send("bot_created");
  assert.ok(closed);
  assert.doesNotMatch(calls.join(""),/bot_created/);
});

test("local owner and automation exclusions survive packaged launches without disclosing an identity", async t => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = mkdtempSync(join(tmpdir(), "analytics-owner-"));
  t.after(() => rmSync(home, {recursive:true,force:true}));
  for (const key of ["CODEX_THREAD_ID","CODEX_CI","STARTUPBOT_ANALYTICS_EXCLUDE","PLAYWRIGHT_TEST_BASE_URL",
    "PLAYWRIGHT_WORKER_INDEX","TEST_WORKER_INDEX","VITEST","XCTestConfigurationFilePath","XCTestBundlePath"]) {
    assert.equal(analyticsSilenced({packaged:true,env:{[key]:"1"},home}),true);
  }
  for (const key of ["PLAYWRIGHT_WORKER_INDEX", "TEST_WORKER_INDEX", "VITEST", "XCTestConfigurationFilePath", "XCTestBundlePath"]) {
    for (const value of ["", "0"]) {
      assert.equal(analyticsSilenced({ packaged: true, env: { [key]: value }, home }), true, key);
    }
  }
  assert.equal(analyticsSilenced({packaged:true,env:{},home}),false);
  writeFileSync(join(home, ".startupbot-exclude-analytics"), "");
  let reads = 0;
  const send = createDesktopGa({app:{getPath:()=>home,getVersion:()=>"1.0.3",isPackaged:true,on(){}},
    prefs:{analytics(){ reads++; return true; }},env:{}});
  assert.equal(analyticsSilenced({packaged:true,env:{},home}),true);
  await send("app_opened");
  assert.equal(reads, 0);
});

test("one first launch per profile and one update per version even after cache eviction", async t => {
  const {createDesktopPrefs} = await import("./desktop-prefs.mjs");
  const {mkdtempSync,rmSync,writeFileSync,unlinkSync} = await import("node:fs");
  const {tmpdir} = await import("node:os");
  const {join} = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(),"ga4-version-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let record;
  const store = () => createDesktopPrefs({read:()=>record,write:value=>{record=value;}});
  const calls = [];
  class View {
    webContents = {isDestroyed:()=>false, setWindowOpenHandler(){}, on(){},loadURL:async()=>{},executeJavaScript:async js=>calls.push(js)};
  }
  const launch = async version => {
    const prefs = store();
    const send = createDesktopGa({
      app:{getPath:()=>dir,getVersion:()=>version,isPackaged:true,on(){}},
      session:{fromPartition:()=>({setPermissionRequestHandler(){},setPermissionCheckHandler(){},protocol:{handle(){}}})},
      WebContentsView:View, prefs, readConfig:()=>({}),account:()=>null,env:{}
    });
    for (const ms of [-1,0,0.5,60001,Infinity,"1000"]) await send("desktop_engagement",ms);
    await send("app_opened");
    await send("app_opened");
  };
  store().setAnalytics(true);
  for (const version of ["1.0.3","1.0.3","1.0.4","1.0.4"]) await launch(version);
  const all = calls.join("");
  assert.equal(all.match(/app_first_open/g)?.length,1);
  assert.equal(all.match(/app_updated/g)?.length,1);
  assert.equal(all.match(/app_opened/g)?.length,4);
  assert.doesNotMatch(all,/desktop_engagement/);
  assert.equal(store().analyticsVersion(),"1.0.4");
  store().setAnalytics(false);
  assert.equal(store().analyticsVersion(),null);
  assert.equal(store().analyticsId(),null);
  const legacy = join(dir,"last-run-version.json");
  writeFileSync(legacy,JSON.stringify({version:"1.0.2"}));
  calls.length=0;
  store().setAnalytics(true);
  await launch("1.0.3");
  unlinkSync(legacy);
  assert.match(calls.join(""),/app_updated/);
  assert.doesNotMatch(calls.join(""),/app_first_open/);
});

test("only an opted-in private server event reaches the AI report", async () => {
  const calls = [];
  let enabled = false;
  class View {
    webContents = {isDestroyed:()=>false, setWindowOpenHandler(){}, on(){}, loadURL:async()=>{}, executeJavaScript:async js=>calls.push(js)};
  }
  const send = createDesktopGa({
    app:{getPath:()=>"/nonexistent-ga4-test",getVersion:()=>"1.0.3",isPackaged:true,on(){}},
    session:{fromPartition:()=>({setPermissionRequestHandler(){},setPermissionCheckHandler(){},protocol:{handle(){}}})},
    WebContentsView:View, prefs:{analytics:()=>true, analyticsId:()=>id, aiMetrics:()=>enabled},
    readConfig:()=>({}),account:()=>null,env:{}
  });
  await send("app_opened");
  await send("ai_turn", 0, {ai_model:"gpt-5.4"});
  enabled = true;
  const consent = [];
  const port = { postMessage: value => consent.push(value) };
  send.syncAiMetrics(port);
  await send("ai_turn", {prompt:"private"});
  const inFlight = send("ai_turn", 0, {ai_model:"gpt-5.4"});
  enabled = false;
  send.syncAiMetrics(port);
  assert.deepEqual(consent, [true,false].map(enabled => ({type:"startupbot:ai-consent",enabled})));
  await inFlight;
  assert.doesNotMatch(calls.join(""),/ai_turn|private/);
  enabled = true;
  await send("ai_turn", 0, {ai_model:"gpt-5.4"});
  assert.match(calls.join(""),/"ai_model":"gpt-5.4"/);
});

test("forced privacy settings keep AI reporting off in the utility process", () => {
  for (const env of [{DO_NOT_TRACK:"1"}, {OMB_TELEMETRY:"off"}, {OMB_OFF_THE_GRID:"true"}]) {
    const send = createDesktopGa({
      app:{getPath:()=>"/nonexistent-ga4-test", getVersion:()=>"1.0.3", isPackaged:true, on(){}},
      prefs:{analytics:()=>true, aiMetrics:()=>true}, readConfig:()=>({}), env,
    });
    const messages = [];
    send.syncAiMetrics({postMessage: message => messages.push(message)});
    assert.deepEqual(messages, [{type:"startupbot:ai-consent", enabled:false}]);
  }
});
