import test from "node:test";
import assert from "node:assert/strict";
import { newer, notice } from "./desktop-notice.mjs";

test("stable versions only, ordered numerically", () => {
  for (const v of [null, false, {}, "1.0.8", "1.0.9", "1.0.10-rc", "2.0.0\n", "https://example.org"]) {
    assert.equal(newer("1.0.9", v), false);
  }
  assert.equal(newer("1.0.9", "1.0.10"), true);
});
for (const target of ["win32-arm64", "win32-x64", "linux-x64"]) {
  test(target + " reads only its own version and ignores remote URLs", async () => {
    const urls = [];
    const params = {
      target, current: "1.0.1",
      request: async url => { urls.push(url); return Response.json({[target]: "1.0.2", url:"https://example.org"}); },
    };
    assert.equal(await notice({...params, target:"darwin-arm64"}), undefined);
    assert.equal(await notice({...params, request:async () => {throw new Error("offline");}}), undefined);
    assert.equal(await notice(params), "1.0.2");
    assert.deepEqual(urls, ["https://startupbot.ai/updates/desktop.json"]);
    assert.equal(await notice({...params, current:"1.0.2"}), undefined);
  });
}
