import { runInNewContext } from "node:vm";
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


test("background errors, interaction requests and late callbacks cannot yield a proof", async () => {
  for (const web of [true, false]) {
    const html = await mobileCheck("fixture", web).text();
    const source = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1];
    for (const outcome of ["callback", "error-callback", "before-interactive-callback", "timeout", "unsupported-callback"]) {
      const sent: unknown[] = [];
      const win = {
        addEventListener() {},
        parent: { postMessage(value: unknown, origin: string) {
          assert.equal(origin, "https://app.startupbot.ai");
          sent.push(JSON.parse(JSON.stringify(value)));
        } },
        turnstile: { render(_: string, options: Record<string, unknown>) {
          assert.equal(options.action, "account");
          assert.equal(options.retry, "never");
          assert.equal(options.appearance, "interaction-only");
          if (outcome !== "timeout") (options[outcome] as (token: string) => void)("first");
        } },
      };
      let timeout!: () => void;
      const context = { window: win, setTimeout(cb: () => void) { timeout = cb; } };
      runInNewContext(source + "\nready();", context);
      timeout();
      runInNewContext("ready();", context);
      const ok = outcome === "callback";
      if (web) assert.deepEqual(sent, [ok ? {accountCheck:"first"} : {accountCheckFailed:true}]);
      else {
        assert.equal(Reflect.get(win, "accountCheck"), ok ? "first" : undefined);
        assert.equal(Reflect.get(win, "accountCheckFailed"), ok ? undefined : true);
      }
    }
  }
});
