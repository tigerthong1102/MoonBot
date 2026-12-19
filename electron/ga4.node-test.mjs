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
