import test from "node:test";
import assert from "node:assert/strict";
import { parseFeed, selectStories, whatsNew } from "../browser-app/whats-new.mjs";
import languages from "../../shared/localization/registry.json" with { type: "json" };
import labels from "../../shared/browser-whats-new.json" with { type: "json" };

const base = "https://news.startupbot.ai/vi/news/";
const item = (href, title) => "<item><title>" + title + "</title><link>" + href + "</link></item>";
const xml = (items) => "<rss><channel>" + items + "</channel></rss>";
const fake = (url) =>
  new Response(
    xml(
      ["Latest", "One", "Two", "Three", "Four", "Five"]
        .map((title, n) => item(url.replace("feed.xml", n + "/"), title))
        .join(""),
    ),
  );
const request = (lang, region) => ({
  url: "https://app.startupbot.ai/api/web/whats-new?lang=" + lang + "&region=" + region,
  cf: { country: "VN" },
});

test("RSS text, CDATA, native slugs, duplicate, language and URL filtering", () => {
  const safe = base + "tin-%C4%91%E1%BA%B9p/";
  const unsafe = [
    "javascript:alert(1)",
    base.replace("/vi/", "/en/") + "a/",
    base.replace(".ai/", ".ai.example/") + "abc/",
    base + "../bad/",
    base + "%2Fbad/",
    base + "%2e%2e/",
    base + "post/?q=x",
    base + "bad%5c#x",
    base + "a/b/",
  ];
  const data = parseFeed(
    xml(
      item(safe, " A &amp; B ") +
        item(safe, "Duplicate") +
        item(base + "b/", "A &amp; B") +
        item(base + "c/", "<![CDATA[Q&A]]>") +
        unsafe.map((url) => item(url, "reject")).join(""),
    ),
    base,
  );
  assert.deepEqual(
    data.map((i) => [i.href, i.title]),
    [
      [safe, "A & B"],
      [base + "c/", "Q&A"],
    ],
  );
  assert.throws(() => parseFeed("<!DOCTYPE rss>" + xml(""), base));
  assert.throws(() => parseFeed("not xml", base));
});

test("five distinct local paths per edition, no identity passed upstream", async () => {
  assert.deepEqual(Object.keys(labels).sort(), languages.map((l) => l.id).sort());
  for (const { id } of languages) {
    const path = id === "zh" ? "zh-cn" : id;
    assert.ok(Object.values(labels[id]).every((v) => v.trim()));
    const response = await whatsNew(request(id, "auto"), {}, async (url, init) => {
      assert.equal(init.redirect, "manual");
      assert.equal(init.headers, undefined);
      assert.ok(
        ["news", "blog"].some(
          (site) => url === "https://" + site + ".startupbot.ai/" + path + "/" + site + "/feed.xml",
        ),
      );
      return fake(url);
    });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const data = await response.json();
    for (const site of ["news", "blog"]) {
      assert.equal(data[site].length, 5);
      assert.equal(data[site][0].href, "https://" + site + ".startupbot.ai/" + path + "/" + site + "/0/");
    }
  }
});

test("country ranking remains separate from language and edge cache", async () => {
  const env = { WHATS_NEW_MARKETS: { VN: { news: ["Three"], blog: ["Two"] }, US: { news: ["Two"] } } };
  let calls = 0;
  const entries = new Map(),
    cache = { match: async (key) => entries.get(key)?.clone(), put: async (key, res) => entries.set(key, res) };
  const load = async (region) =>
    (
      await whatsNew(
        request("vi", region),
        env,
        (url) => {
          calls++;
          return fake(url);
        },
        cache,
      )
    ).json();
  const auto = await load("auto");
  assert.deepEqual(
    auto.news.map((i) => i.title),
    ["Latest", "Three", "One", "Two", "Four"],
  );
  assert.equal(auto.blog[1].title, "Two");
  assert.equal((await load("US")).news[1].title, "Two");
  assert.equal((await load("world")).news[1].title, "One");
  assert.equal(calls, 2);
  assert.equal(
    selectStories([{ title: "A", href: base }, { title: "B" }, { title: "Việt Nam" }], "VN", "vi")[1].title,
    "Việt Nam",
  );
  assert.equal(
    selectStories(
      [{ title: "A" }, { title: "B" }, { title: "Liệu pháp mới", description: "liệu pháp tốt" }],
      "FR",
      "vi",
    )[1].title,
    "B",
  );
  assert.equal(selectStories([{ title: "A", href: base }], "US", "vi").length, 1);
});

test("no arbitrary sources, one failed site does not break the other", async () => {
  for (const req of [request("../", "world"), request("en", "XX"), request("en", "a%2Fb")]) {
    assert.equal((await whatsNew(req, {}, () => assert.fail())).status, 400);
  }
  for (const failed of [
    () => new Response("broken"),
    () => new Response("x".repeat(400000)),
    () => Response.redirect(base),
  ]) {
    const result = await (
      await whatsNew(request("en", "world"), {}, (url) => (url.includes("//blog.") ? failed() : fake(url)))
    ).json();
    assert.equal(result.news.length, 5);
    assert.deepEqual(result.blog, []);
  }
});

test("same-zone bindings get independent anonymous requests only to public feeds", async () => {
  const calls = [];
  const bind = (site) => ({
    async fetch(r) {
      calls.push([site, r.url, r.method, [...r.headers.keys()]]);
      return fake(r.url);
    },
  });
  const req = new Request(request("vi", "auto").url, { headers: { authorization: "private", cookie: "s=private" } });
  const data = await (
    await whatsNew(req, { BLOG_PUBLIC: bind("blog"), NEWS_PUBLIC: bind("news") }, () => assert.fail())
  ).json();
  assert.equal(data.blog.length + data.news.length, 10);
  assert.deepEqual(
    calls,
    ["blog", "news"].map((s) => [s, "https://" + s + ".startupbot.ai/vi/" + s + "/feed.xml", "GET", []]),
  );
});

test("one mixed guest list, one localized pin and no visitor headers on the pin request", async () => {
  const pinned = "https://blog.startupbot.ai/vi/blog/7/";
  const source = (url) =>
    new Response(
      xml(
        Array.from({ length: 8 }, (_, i) =>
          item(url.replace("feed.xml", i + "/"), new URL(url).hostname.split(".")[0] + i),
        ).join(""),
      ),
    );
  const env = {
    ACCOUNTS: {
      fetch: async (req) => {
        assert.equal(new URL(req.url).search, "?lang=vi");
        assert.equal(req.method, "GET");
        assert.equal(req.redirect, "manual");
        assert.deepEqual([...req.headers], []);
        return Response.json({ href: pinned });
      },
    },
  };
  const result = await (await whatsNew(request("vi", "US"), env, source)).json();
  assert.deepEqual(
    result.stories.map((r) => r.title),
    ["blog7", "news0", "news1", "blog0", "news2"],
  );
  assert.deepEqual(
    result.stories.filter((r) => r.pinned),
    [{ title: "blog7", href: pinned, pinned: true }],
  );
  for (const href of [null, pinned.replace("/vi/", "/en/"), pinned + "expired/", "https://example.org/"]) {
    const res = await (
      await whatsNew(request("vi", "world"), { ACCOUNTS: { fetch: () => Response.json({ href }) } }, source)
    ).json();
    assert.deepEqual(
      res.stories.map((r) => r.title),
      ["news0", "blog0", "news1", "blog1", "news2"],
    );
    assert.ok(!res.stories.some((r) => r.pinned));
  }
});
