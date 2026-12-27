import assert from "node:assert/strict";
import test from "node:test";
import { mobileCheck } from "./mobile-check.ts";

test("only the isolated web verification widget allows the production app parent", async () => {
  const native = mobileCheck("qa");
  const web = mobileCheck("qa", true);
  assert.equal(native.headers.get("x-frame-options"), "DENY");
  assert.match(native.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
  assert.doesNotMatch(await native.text(), /postMessage/);
  assert.match(web.headers.get("content-security-policy")!, /frame-ancestors https:\/\/app\.startupbot\.ai;/);
  assert.match(web.headers.get("cache-control")!, /no-store/);
  assert.ok((await web.text()).includes('window.parent.postMessage({accountCheck:value}, "https://app.startupbot.ai")'));
});
