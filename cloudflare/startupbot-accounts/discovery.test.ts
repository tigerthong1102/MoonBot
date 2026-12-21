import { test } from "node:test";
import assert from "node:assert/strict";
import { database, feed } from "./discovery-fixture.mjs";
import { accountDiscovery, discovery, edition, expireDiscovery, refreshBrief, rank, classify } from "./discovery.mjs";
import { briefing, dashboard } from "../../scripts/discovery/report.mjs";
import { proxyDiscovery } from "../browser-app/discovery-proxy.mjs";
import languages from "../../shared/localization/registry.json" with { type: "json" };

const read = { action: "read", lang: "vi-VN", region: "auto" };
const preferences = { follow: ["coding"], mute: ["robotics"], learn: false, measure: false };
const today = Math.floor(Date.now() / 86400000);
function client(db, owner = "account") {
  db.account(owner);
  return async (body = read, status = 200, day = today) => {
    const response = await discovery(db, owner, body, "VN", feed, day);
    assert.equal(response.status, status, body.action);
    assert.match(response.headers.get("cache-control"), /no-store/);
    return response.json();
  };
}
function session({ owner, revision }) {
  return { owner, revision };
}
const event = { action: "signal", kind: "open", topic: "coding" };
const stored = (db) => db.sql.prepare("SELECT * FROM discovery_preferences").get();

test("69 locale tags and classification, no tracking on read or manual preferences", async () => {
  for (const l of languages) assert.equal(edition(l.tag), l.id);
  assert.equal(edition("zh-Hant-HK"), "zh-tw");
  assert.equal(edition("fr_CA"), "fr");
  assert.equal(edition("iw_IL"), "he");
  assert.equal(edition("tl-PH"), "fil");
  assert.equal(edition("no-NO"), "nb");
  assert.equal(edition("zh_Hant_TW@calendar=roc"), "zh-tw");
  assert.equal(classify({ category: "startupbot:coding", title: "Robot" }), "coding");
  const db = database(),
    desktop = client(db),
    phone = client(db);
  const initial = await desktop();
  assert.equal(initial.topics.coding, "Lập trình");
  assert.equal(initial.settings.enabled, false);
  assert.equal(initial.tip, undefined);
  await desktop({ ...session(initial), ...event }, 409);
  assert.equal(stored(db), undefined);
  await desktop({ ...session(initial), action: "save", preferences });
  const view = await phone();
  assert.equal(view.blog.length, 5);
  assert.match(view.tip, /kiểm thử/);
  assert.equal(view.news[0].title, "Latest");
  assert.equal(view.news[1].title, "Coding");
  assert.ok(!view.news.some((x) => x.title === "Robot"));
  await phone({ ...session(view), ...event }, 409);
  assert.equal(stored(db).signals, "{}");
  assert.equal(stored(db).measured, "{}");
});

test("reject arbitrary properties, overlapping topics and foreign owners; stale devices cannot revive consent", async () => {
  const db = database(),
    a = client(db),
    b = client(db, "other");
  const old = session(await a());
  const save = { ...old, action: "save", preferences: { ...preferences, learn: true } };
  await b(save, 409);
  await a({ ...save, preferences: { ...preferences, mute: ["coding"] } }, 400);
  await a({ ...save, preferences: { ...preferences, follow: ["constructor"] } }, 400);
  await a({ ...save, chat: "text" }, 400);
  await a(save);
  await a(save, 409);
  const current = session(await a());
  await a({ ...current, ...event, href: "https://example.test" }, 400);
  await a({ ...current, ...event, topic: "other" }, 400);
  await a({ ...current, ...event });
  await a({ ...current, ...event });
  assert.equal(stored(db).sequence, 1);
  await a({ ...current, ...event, kind: "use" });
  assert.equal(JSON.parse(stored(db).signals).coding[today], 3);
  assert.equal(stored(db).measured, "{}");
  await a({ ...current, action: "clear" });
  assert.equal(stored(db).signals, "{}");
  await a({ ...current, ...event }, 409);
  const second = session(await a());
  await a({ ...second, action: "disable" });
  await a({ ...second, action: "save", preferences }, 409);
  assert.equal((await a()).settings.enabled, false);
  assert.equal((await b()).settings.dismissed, false);
  db.sql.exec('DELETE FROM "user"');
  assert.equal(stored(db), undefined);
});

test("concurrent choices and activity are guarded by revision and sequence", async () => {
  const db = database(),
    a = client(db);
  const save = { ...session(await a()), action: "save", preferences: { ...preferences, learn: true } };
  const result = await Promise.all([save, save].map((body) => discovery(db, "account", body, "VN", feed)));
  assert.deepEqual(result.map((r) => r.status).sort(), [200, 409]);
  const version = session(await a());
  await Promise.all(["open", "use"].map((kind) => a({ ...version, ...event, kind })));
  assert.equal(JSON.parse(stored(db).signals).coding[today], 3);
});

test("30 day expiry, separate editorial consent, threshold per metric and renewal of daily brief", async () => {
  const db = database();
  for (let i = 0; i < 10; i++) {
    const run = client(db, "reader" + i);
    await run({ ...session(await run()), action: "save", preferences: { ...preferences, measure: true } });
    const auth = session(await run());
    await run({ ...auth, ...event }, 200, today - 30);
    await run({ ...auth, ...event }, 200, today - 1);
    if (i < 9) await run({ ...auth, ...event, kind: "use" });
    if (i === 8) {
      await refreshBrief(db);
      assert.equal(db.sql.prepare("SELECT count(*) as n FROM discovery_brief").get().n, 0);
    }
  }
  assert.equal(stored(db).signals, "{}");
  await expireDiscovery(db);
  assert.deepEqual(Object.keys(JSON.parse(stored(db).measured).coding), [String(today - 1), String(today)]);
  await refreshBrief(db);
  const rows = db.sql.prepare("SELECT * FROM discovery_brief").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].opens, 10);
  assert.equal(rows[0].visits, null);
  assert.equal(rows[0].repeat_days, null);
  const report = dashboard(briefing([...rows, { ...rows[0], topic: "<script>" }, { ...rows[0], opens: 2 }]));
  assert.ok(report.includes("Coding") && !report.includes("reader0") && !report.includes("<script>"));
  const run = client(db, "reader0");
  await run({ ...session(await run()), action: "disable" });
  await refreshBrief(db);
  assert.equal(db.sql.prepare("SELECT count(*) AS n FROM discovery_brief").get().n, 0);
  await expireDiscovery(db, today + 30);
  assert.equal(db.sql.prepare("SELECT count(*) AS n FROM discovery_preferences WHERE measured!='{}'").get().n, 0);
});

test("activity promotes a matching tip, expired activity does not affect order", () => {
  const items = ["Latest", "Robots", "Budget", "Models", "Funding", "Coding"].map((title) => ({ title, href: title }));
  const prefs = { follow: [], mute: [] };
  assert.equal(rank(items, prefs, { coding: { [today]: 2 } }, today)[1].reason, "activity");
  assert.equal(rank(items, prefs, { coding: { [today - 30]: 2 } }, today)[1].title, "Robots");
});
test("browser proxy rejects temporary access and forwards only a session token to the fixed route", async () => {
  const json = (data, status = 200) => Response.json(data, { status });
  const call = async (url, body, token) => {
    assert.equal(url, "/v1/discovery");
    assert.equal(token, "test");
    assert.equal(body, read);
    return new Response(null, { status: 409 });
  };
  assert.equal((await proxyDiscovery(call, { temporary: true }, read, json)).status, 403);
  assert.equal((await proxyDiscovery(call, { token: "test" }, read, json)).status, 409);
});

test("alerts require followed topics, skip old articles, and only one active device wins", async () => {
  const db = database(),
    run = client(db),
    next = { action: "next", lang: "en" };
  const initial = session(await run());
  assert.equal((await run(next)).subscribed, false);
  await run({ ...initial, action: "save", preferences: { ...preferences, follow: [], alerts: true } }, 400);
  await run({ ...initial, action: "save", preferences: { ...preferences, alerts: true } });
  const start = stored(db).alert_after;
  const sample = async (_lang, _region, _country, ranked) => ({
    news: ranked([
      { title: "Old coding", published: start - 1000, href: "old" },
      { title: "Future coding", published: start + 3600000, href: "future" },
      { title: "New robots", published: start + 1, href: "wrong" },
      { title: "Coding", published: start + 1, href: "right" },
    ]),
    blog: [],
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const poll = async () => (await discovery(db, "account", next, null, sample)).json();
  const results = await Promise.all([poll(), poll(), poll()]);
  assert.deepEqual(
    results.flatMap((r) => (r.story ? [r.story.href] : [])),
    ["right"],
  );
  assert.equal(stored(db).signals, "{}");
  assert.equal(stored(db).measured, "{}");
  assert.equal((await poll()).story, undefined);
  await run({ ...session(await run()), action: "disable" });
  assert.equal(stored(db).alert_after, null);
  assert.equal((await poll()).subscribed, false);
});

test("translations inherit only unambiguous topic hints, keeping local titles and links", async () => {
  const { bulletin } = await import("../browser-app/whats-new.mjs");
  const render = async (options = {}) => {
    const request = async (url) => {
      const source = url.includes("/en/");
      if (options.outage && source) return new Response(null, { status: 503 });
      const title = source ? (url.includes("/blog/") ? "Video" : "OpenCode") : "جديد";
      const category = source && options.mismatch ? "Robotics" : "AI";
      const entry = (id) =>
        `<item><category>${category}</category><title>${title} ${id}</title><link>${url.replace("feed.xml", id + "/")}</link><pubDate>Tue, 09 Dec 2025 10:55:30 GMT</pubDate></item>`;
      return new Response(
        "<rss><channel>" + entry("a") + (options.duplicate === source ? entry("b") : "") + "</channel></rss>",
      );
    };
    return bulletin("ar", "world", null, (items) => rank(items, { follow: ["coding"], mute: [] }, {}, today), request);
  };
  const { news, blog } = await render();
  assert.deepEqual(news, [
    { title: "جديد a", href: "https://news.startupbot.ai/ar/news/a/", topic: "coding", reason: "recent" },
  ]);
  assert.equal(blog[0].topic, "creative");
  for (const options of [{ outage: true }, { duplicate: true }, { duplicate: false }, { mismatch: true }]) {
    assert.equal((await render(options)).news[0].topic, "other");
  }
});

test("issuer sends only anonymous public GETs and never forwards reader preferences", async () => {
  const DB = database();
  const viewer = client(DB);
  await viewer({ action: "save", ...session(await viewer()), preferences });
  const calls = [];
  const bind = (site) => ({
    async fetch(req) {
      calls.push([site, req.method, req.url, [...req.headers.keys()]]);
      return new Response(
        `<rss><channel><item><title>OpenCode</title><link>${req.url.replace("feed.xml", "a/")}</link></item></channel></rss>`,
      );
    },
  });
  const env = { DB, NEWS_PUBLIC: bind("news"), BLOG_PUBLIC: bind("blog") };
  const data = await (await accountDiscovery(env, "account", read, "VN")).json();
  assert.equal(data.news[0].href, "https://news.startupbot.ai/vi/news/a/");
  assert.equal(data.blog[0].href, "https://blog.startupbot.ai/vi/blog/a/");
  assert.deepEqual(
    calls.sort(),
    ["blog", "news"].flatMap((site) =>
      ["en", "vi"].map((lang) => [site, "GET", `https://${site}.startupbot.ai/${lang}/${site}/feed.xml`, []]),
    ),
  );
  calls.length = 0;
  await accountDiscovery(env, "account", { action: "next", lang: "vi" }, "VN");
  assert.equal(calls.length, 0);
});

test("all seven timely tips, repeat actions across days, dismissal and expiry", async () => {
  const { timely, recordPulse } = await import("./timely.mjs");
  for (const [expected, action, n] of [
    ["switch", "switch", 3],
    ["bot", "bot", 2],
    ["image", "image", 3],
    ["api", "api", 4],
    ["local", "local", 1],
    ["repeat", "skill.coding", 5],
    ["firstSkill", "active", 3],
  ]) {
    const signals = {};
    const settings = { enabled: true, learn: true, mute: [], follow: [] };
    for (let i = 0; i < n; i++)
      recordPulse(signals, action, today - (["active", "skill.coding"].includes(action) ? i : 0), false);
    const tip = timely(settings, signals, today, "vi");
    assert.equal(tip?.id, expected);
    assert.notEqual(tip.text, timely(settings, signals, today, "en").text);
    assert.equal(timely({ ...settings, learn: false }, signals, today, "vi"), undefined);
    assert.equal(timely({ ...settings, mute: [tip.topic] }, signals, today, "vi"), undefined);
    assert.equal(timely(settings, signals, today + 30, "vi"), undefined);
    if (expected === "firstSkill") {
      recordPulse(signals, "skill.creative", today, false);
      assert.equal(timely(settings, signals, today, "vi"), undefined);
    }
  }
});

test("real trigger selects a relevant Blog guide, ignores private inputs and resets activity", async () => {
  const db = database(),
    run = client(db);
  await run({ ...session(await run()), action: "save", preferences: { ...preferences, follow: [], learn: true } });
  const pulse = { ...session(await run()), action: "pulse", key: "image" };
  for (const key of ["model.customer-project", "skill.sensitive", "__proto__", "toString"])
    await run({ ...pulse, key }, 400);
  await run({ ...pulse, prompt: "no" }, 400);
  for (let i = 0; i < 3; i++) await run(pulse);
  const result = await run();
  assert.equal(result.tipKind, "image");
  assert.equal(result.blog[1].title, "Video");
  assert.equal(stored(db).measured, "{}");
  await run({ ...session(result), action: "clear" });
  assert.equal((await run()).tip, undefined);
  await run(pulse, 409);
  assert.equal(stored(db).signals, "{}");
});

test("topic controls demote, exclude related tags and preserve alerts consent", async () => {
  const db = database(),
    run = client(db);
  await run({ ...session(await run()), action: "save", preferences: { ...preferences, less: ["models"] } });
  const view = await run();
  assert.equal(
    view.news.some((x) => x.topic === "models"),
    false,
  );
  assert.deepEqual(view.settings.less, ["models"]);
  await run({ ...session(view), action: "save", preferences: { ...preferences, less: ["coding"] } }, 400);
  const visible = rank(
    [
      { title: "New", href: "a" },
      { title: "Coding with a robot", href: "b" },
    ],
    preferences,
    {},
    today,
  );
  assert.equal(visible.length, 1);
});

test("staff access requires an explicit short-lived code, allowlisted account and logged purpose", async () => {
  const db = database(),
    run = client(db);
  await run({ ...session(await run()), action: "save", preferences });
  const owner = session(await run());
  const help = { ...owner, action: "help", grant: true };
  const env = { DB: db, DISCOVERY_SUPPORT_IDS: "staff,account" };
  const assist = (ticket, actor = "staff", reason = "topics") =>
    accountDiscovery(env, actor, { action: "assist", ticket, reason });
  const { ticket } = await run(help);
  assert.equal((await assist(ticket, "outsider")).status, 403);
  assert.equal((await assist(ticket, "staff", "export")).status, 400);
  assert.equal((await assist(ticket, "account")).status, 404);
  const result = await (await assist(ticket)).json();
  assert.deepEqual(result.follow, ["coding"]);
  for (const key of ["owner", "signals", "market", "measured"]) assert.equal(result[key], undefined);
  assert.equal((await assist(ticket)).status, 404);
  const replacement = await run(help);
  await run({ ...help, grant: false });
  assert.equal((await assist(replacement.ticket)).status, 404);
  const expired = await run(help);
  db.sql.exec("UPDATE discovery_help SET expires=0");
  assert.equal((await assist(expired.ticket)).status, 404);
  const removed = await run(help);
  await run({ ...owner, action: "disable" });
  assert.equal((await assist(removed.ticket)).status, 404);
  assert.deepEqual(
    db.sql
      .prepare("SELECT operator,reason FROM discovery_access_log")
      .all()
      .map((x) => ({ ...x })),
    [{ operator: "staff", reason: "topics" }],
  );
});

test("editorial rollups measure guide adoption, model families, skills and mature cohorts with independent thresholds", async () => {
  const { metrics } = await import("../../scripts/discovery/report.mjs");
  const db = database();
  const stamp = Date.now() - 30000;
  const tagged = async (_lang, _region, _market, ranked) => ({
    blog: ranked([{ title: "Create a video", published: stamp, href: "https://blog.startupbot.ai/en/blog/test/" }]),
    news: [],
  });
  for (let i = 0; i < 40; i++) {
    const id = "reader" + i,
      run = client(db, id);
    await run(
      { ...session(await run()), action: "save", preferences: { ...preferences, measure: true } },
      200,
      today - (i < 20 ? 8 : 31),
    );
    const auth = session(await run());
    const pulse = (key, d = today) => run({ ...auth, action: "pulse", key }, 200, d);
    await pulse("start.creative");
    await pulse("model.gpt");
    await pulse("skill.coding");
    assert.equal((await discovery(db, id, { ...auth, action: "guide", lang: "en", stamp }, null, tagged)).status, 200);
    if (i % 2 === 0) {
      await pulse("image");
      await pulse("active", today - 1);
    }
    if (i < 9) await pulse("model.grok");
  }
  await refreshBrief(db);
  const rows = db.sql.prepare("SELECT * FROM discovery_metrics").all();
  const output = metrics(rows);
  assert.equal(output.filter((x) => x.dimension === "retention" && x.rate === 50).length, 2);
  assert.equal(output.find((x) => x.dimension === "guides").rate, 50);
  assert.equal(output.find((x) => x.dimension === "features").rate, 50);
  assert.equal(output.find((x) => x.dimension === "models").label, "gpt");
  assert.equal(
    output.some((x) => x.label === "grok"),
    false,
  );
  assert.equal(output.find((x) => x.dimension === "skills").label, "coding");
  assert.ok(output.some((x) => x.label === "VN / creative"));
  const html = dashboard([], rows);
  assert.ok(html.includes("50%") && !html.includes("reader0"));
  assert.equal(stored(db).signals, "{}");
});

test("private question topics require separate consent, repeat, expire and never enter reports or another account", async () => {
  const db = database(),
    a = client(db),
    b = client(db, "other");
  const pulse = { action: "pulse", key: "q.margin" };
  const configure = async (fields) =>
    a({
      ...session(await a()),
      action: "save",
      preferences: { ...preferences, learn: true, measure: true, ...fields },
    });
  await configure({});
  await a({ ...session(await a()), ...pulse }, 409);
  await configure({ questions: true, learn: false });
  const token = session(await a());
  await a({ ...token, ...pulse, key: "q.customer@email.test" }, 400);
  await a({ ...token, ...pulse, raw: "no" }, 400);
  await a({ ...token, ...pulse });
  assert.deepEqual((await a()).ideas, []);
  await a({ ...token, ...pulse });
  assert.equal((await a()).ideas[0].topic, "sales");
  assert.deepEqual(await a({ action: "ideas" }), { ids: ["margin"] });
  assert.deepEqual(await b({ action: "ideas" }), { ids: [] });
  assert.deepEqual(await a({ action: "ideas" }, 200, today + 7), { ids: [] });
  assert.equal(stored(db).measured, "{}");
  assert.deepEqual(Object.keys(JSON.parse(stored(db).signals)), ["$q.margin"]);
  await configure({ questions: true, mute: ["sales"] });
  assert.equal(stored(db).signals, "{}");
  await a({ ...session(await a()), ...pulse });
  assert.equal(stored(db).signals, "{}");
  await configure({ questions: true });
  await a({ ...session(await a()), action: "pulse", key: "switch" });
  await a({ ...session(await a()), ...pulse });
  await configure({ questions: false });
  assert.ok(JSON.parse(stored(db).signals).$switch);
  assert.ok(!stored(db).signals.includes("margin"));
  await a({ ...token, ...pulse }, 409);
  assert.deepEqual(await a({ action: "ideas" }), { ids: [] });
});

test("related shopping turns establish interest without assigning the reader a seller profile", async () => {
  const db = database(),
    a = client(db);
  await a({ ...session(await a()), action: "save", preferences: { ...preferences, questions: true } });
  const state = session(await a());
  const pulse = (key) => a({ ...state, action: "pulse", key: "q." + key });
  await pulse("sale");
  await pulse("margin");
  assert.deepEqual((await a()).ideas, []);
  await pulse("coupon");
  const view = await a();
  assert.deepEqual(
    view.ideas.map((i) => i.id),
    ["sale", "coupon"],
  );
  assert.ok(view.ideas.every((i) => i.topic === "shopping"));
  assert.ok(view.ideas.some((i) => i.text === view.tip));
  await a({ ...state, action: "clear" });
  assert.equal(stored(db).signals, "{}");
  assert.deepEqual((await a()).ideas, []);
});

test("a release maps native slugs, respects a muted topic and never fills missing editions in English", async () => {
  const { alternates, pinStatement } = await import("../../scripts/discovery/pin.mjs");
  const en = "https://blog.startupbot.ai/en/blog/robots/";
  const vi = "https://blog.startupbot.ai/vi/blog/nguoi-may/";
  const link = (lang, url) => '<link rel="alternate" hreflang="' + lang + '" href="' + url + '">';
  const page = link("en", en) + link("vi", vi);
  const links = alternates(en, page + "</head>" + link("fr", en));
  assert.deepEqual(links, { en, vi });
  assert.throws(() => alternates(en, page + link("vi", vi + "another/")));
  assert.throws(() => alternates(en, page + link("fr", "https://example.org/fr/blog/robots/")));
  assert.throws(() => pinStatement(links, "2000-01-01T00:00:00Z"));
  const db = database();
  const clientRead = client(db);
  db.sql.exec(pinStatement(links, "2099-02-10T12:00:00Z"));
  const pub = {
    fetch: async (req) => {
      const prefix = req.url.replace(/feed.xml$/, "");
      const site = new URL(req.url).hostname.split(".")[0];
      const posts = Array.from(
        { length: 8 },
        (_, i) => "<item><link>" + prefix + i + "/</link><title>" + site + i + "</title></item>",
      );
      if (site === "blog")
        posts.push("<item><link>" + (prefix.includes("/vi/") ? vi : en) + "</link><title>Robot</title></item>");
      return new Response("<rss><channel>" + posts.join("") + "</channel></rss>");
    },
  };
  const load = async (lang) =>
    (await accountDiscovery({ DB: db, BLOG_PUBLIC: pub, NEWS_PUBLIC: pub }, "account", { ...read, lang }, "US")).json();
  const initial = await load("vi_VN");
  assert.equal(initial.edition, "vi");
  assert.equal(initial.stories.length, 5);
  assert.equal(initial.stories[0].href, vi);
  assert.equal(initial.stories[0].pinned, true);
  assert.equal((await load("en-US")).stories[0].href, en);
  assert.ok((await load("fr-FR")).stories.every((x) => !x.pinned && x.href.includes("/fr/")));
  await clientRead({ action: "save", ...session(initial), preferences });
  const muted = await load("vi");
  assert.equal(muted.stories.length, 5);
  assert.ok(muted.stories.every((x) => x.href !== vi && !x.pinned));
});
