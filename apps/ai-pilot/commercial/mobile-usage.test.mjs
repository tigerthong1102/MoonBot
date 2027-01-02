import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Window } from "happy-dom";
import { startMobileFixture } from "../../../scripts/testing/mobile-chat-fixture.mjs";
import { mobileCatalog, renderMobilePage } from "../mobile-catalog.mjs";
import { showAccountUsage } from "../usage-view.js";

const checkedAt = Date.UTC(2032, 1, 3, 20, 30);
const resetsAt = Date.UTC(2032, 1, 4);

test("the detailed mobile report scopes live daily headroom to its verified owner", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: checkedAt });
  const f = await startMobileFixture();
  t.after(() => f.close());
  const alice = await f.login("alice"), bob = await f.login("bob");
  const insert = f.ledger.db.prepare(`INSERT INTO mobile_byok_usage(owner,id,created,model,keyHash,reserved,cost,provider)
    VALUES ('alice',?,?,'example-model','private-key',?,?,?)`);
  insert.run("prior", checkedAt - 86400000, 50000, null, "openrouter");
  insert.run("today", checkedAt, 150000, 100000, "openrouter");
  insert.run("pending", checkedAt, 25000, null, "openrouter");
  insert.run("direct", checkedAt, 250000, 250000, "openai-direct");
  const read = (cookie, account) => f.call("/account-usage", cookie, { account, details: "models-v1" });
  const response = await read(alice, "alice");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const report = await response.json();
  assert.deepEqual(report.apiQuota, { checkedAt, engines: [
    { engine: "openrouter", cap: 250000, available: 75000, resetsAt },
    { engine: "openai-direct", cap: 250000, available: 0, resetsAt },
  ] });
  assert.equal(report.breakdown.find(row => row.source === "openrouter").cost, 100000);
  assert.equal(report.byokPendingBeforeTodayUTC, 50000);
  assert.equal(report.byokTodayUTC.pending, 25000);
  assert.doesNotMatch(JSON.stringify(report), /private-key/);
  const legacy = await (await f.call("/account-usage", alice, { account: "alice" })).json();
  assert.equal(Object.hasOwn(legacy, "apiQuota"), false);
  assert.equal(legacy.available, report.available);
  assert.equal((await read(bob, "alice")).status, 409);
  assert.deepEqual((await (await read(bob, "bob")).json()).apiQuota.engines, []);
  for (const option of ["commercialOnly", "reviewAccounts"]) {
    f.settings[option] = true;
    assert.deepEqual((await (await read(alice, "alice")).json()).apiQuota.engines, []);
    delete f.settings[option];
  }
});

test("one Settings entry shows StartupBot usage and distinct API caps without opening model details", t => {
  const win = new Window({ settings: { disableCSSFileLoading: true, disableJavaScriptFileLoading: true, disableJavaScriptEvaluation: true } });
  t.after(() => win.close());
  const catalog = mobileCatalog("vi"), text = key => catalog.messages[key];
  const html = readFileSync(new URL("../mobile.html", import.meta.url), "utf8");
  win.document.write(renderMobilePage(html, catalog));
  const entries = win.document.querySelectorAll('#tools > #usage > summary[data-t="usageTitle"]');
  assert.equal(entries.length, 1);
  assert.equal(text("usageTitle"), "Mức sử dụng và giới hạn");
  const root = win.document.getElementById("usageText");
  const report = {
    available: 2000000, byokTodayUTC: { settled: 0, pending: 0 }, byokPendingBeforeTodayUTC: 0,
    breakdown: [{ source: "wallet", cost: 125000, input: 1, output: 2, tokens: 3, models: [] }],
    apiQuota: { checkedAt, engines: [
      { engine: "openrouter", cap: 250000, available: 75000, resetsAt },
      { engine: "openai-direct", cap: 250000, available: 0, resetsAt },
    ] },
  };
  showAccountUsage(root, report, text, "vi");
  const sections = [...root.children];
  assert.equal(sections[0].querySelector("h3").textContent, "StartupBot · " + text("reportTitle"));
  assert.equal(sections[0].querySelector("bdi").textContent, "USD 2");
  assert.equal(sections[1].querySelector("bdi").textContent, "USD 0,125");
  const quota = sections[2];
  assert.ok(quota.querySelector("h3").textContent.includes(text("reportApi")));
  assert.deepEqual([...quota.querySelectorAll("h4")].map(el => el.textContent), ["OpenRouter", "OpenAI"]);
  const amounts = key => [...quota.querySelectorAll(".usage-figure")].filter(el => el.firstChild.textContent === text(key))
    .map(el => el.querySelector("bdi").textContent);
  assert.ok(text("reportCaps")?.trim());
  assert.deepEqual(amounts("reportCaps"), ["USD 0,25", "USD 0,25"]);
  assert.deepEqual(amounts("commercialRemaining"), ["USD 0,075", "USD 0"]);
  assert.equal(amounts("reportReset").length, 2);
  assert.match(amounts("reportReset")[0], /2032/);
  assert.equal(quota.querySelector("details"), null);
  showAccountUsage(root, { ...report, apiQuota: { checkedAt, engines: [] } }, text, "vi");
  assert.ok(root.textContent.includes(text("reportNoQuota")));
  assert.doesNotMatch(root.textContent, /0,075/);
});
