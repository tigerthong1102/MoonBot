import test from "node:test";
import assert from "node:assert/strict";
import nativeText from "./native-text.cjs";
import { newer, notice } from "./desktop-notice.mjs";

test("stable versions only, ordered numerically", () => {
  for (const v of [null, false, {}, "1.0.8", "1.0.9", "1.0.10-rc", "2.0.0\n", "https://example.org"]) {
    assert.equal(newer("1.0.9", v), false);
  }
  assert.equal(newer("1.0.9", "1.0.10"), true);
});
for (const target of ["win32-arm64", "win32-x64", "linux-x64"]) {
  test(target + " opens only the fixed website after explicit choice", async () => {
    const calls = [];
    const params = {
      target, t: nativeText.createNativeText({ saved: "vi", system: () => "en-US" }).t, enabled: () => true, current: "1.0.1",
      request: async url => { calls.push(url); return Response.json({[target]: "1.0.2", url:"https://example.org"}); },
      prompt: async options => { calls.push(options.title, ...options.buttons); return {response:0}; },
      open: url => calls.push(url),
    };
    await notice({...params, enabled: () => false});
    await notice({...params, target:"darwin-arm64"});
    await notice({...params, request:async () => {throw new Error("offline");}});
    assert.deepEqual(calls, []);
    await notice(params);
    assert.deepEqual(calls, ["https://startupbot.ai/updates/desktop.json", "Có bản cập nhật mới", "Mở trong trình duyệt", "Để sau", "https://startupbot.ai/download/"]);
    calls.length = 0;
    await notice({...params, prompt: async () => ({response:1})});
    assert.equal(calls.length, 1);
  });
}
