import { SaxesParser } from "saxes";
import languages from "../../shared/localization/registry.json" with { type: "json" };
import regions from "../../shared/browser-regions.json" with { type: "json" };
import markets from "./whats-new-markets.json" with { type: "json" };

const editions = new Map(languages.map(({ id, tag }) => [id, { path: id === "zh" ? "zh-cn" : id, tag }]));
const maxBytes = 384 * 1024;
const clean = (text) =>
  text
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/gu, " ")
    .trim();

// Only a local article in the requested edition can be opened. Some editions
// include English fallback items in their RSS feed.
export function articleUrl(link, base) {
  if (!link.startsWith(base) || link.length > 4096) return;
  try {
    const url = new URL(link);
    if (!url.href.startsWith(base) || url.search || url.hash || url.username || url.password) return;
    const slug = decodeURIComponent(url.href.slice(base.length).replace(/\/$/, ""));
    if (!slug || /[\\/?#%\s\p{Cc}]/u.test(slug) || /^\.{1,2}$/.test(slug)) return;
    return url.href;
  } catch {
    return;
  }
}

export function parseFeed(xml, base) {
  const parser = new SaxesParser();
  const path = [],
    items = [],
    seen = new Set();
  let current,
    field = "";
  parser.on("doctype", () => {
    throw Error("Unexpected DTD");
  });
  parser.on("opentag", ({ name }) => {
    if (path.length > 12) throw Error("Nested feed");
    path.push(name);
    if (path.join("/") === "rss/channel/item") current = {};
    if (current && path.length === 4 && ["title", "link", "description", "category", "pubDate"].includes(name)) {
      field = name;
      current[field] = "";
    }
  });
  const add = (chunk) => {
    if (field) current[field] += chunk;
  };
  parser.on("text", add);
  parser.on("cdata", add);
  parser.on("closetag", () => {
    if (path.length === 4) field = "";
    if (current && path.length === 3) {
      const title = clean(current.title || "");
      const href = articleUrl((current.link || "").trim(), base);
      if (href && title && title.length <= 400 && !seen.has(href) && !seen.has(title) && items.length < 60) {
        seen.add(href);
        seen.add(title);
        items.push({
          title,
          href,
          published: Date.parse(current.pubDate || "") || 0,
          category: clean(current.category || "").slice(0, 64),
          description: clean(current.description || "").slice(0, 500),
        });
      }
      current = undefined;
    }
    path.pop();
  });
  parser.write(xml).close();
  if (!items.length) throw Error("No localized articles");
  return items;
}

async function readFeed(url, fetcher, cache) {
  // Cache unranked public results, never the visitor's country or response.
  const key = "https://app.startupbot.ai/_feed-cache/v2" + new URL(url).pathname;
  let cached;
  try {
    cached = await (await cache?.match(key))?.json();
  } catch {
    /* optional edge cache */
  }
  if (cached && Date.now() - cached.time < 45000) return cached.items;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetcher(url, { redirect: "manual", signal: controller.signal });
    if (res.status !== 200 || !res.body || Number(res.headers.get("content-length")) > maxBytes) {
      throw Error("Feed unavailable");
    }
    const reader = res.body.getReader();
    let size = 0,
      xml = "";
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        controller.abort();
        throw Error("Large feed");
      }
      xml += decoder.decode(value, { stream: true });
    }
    const items = parseFeed(xml + decoder.decode(), url.slice(0, -"feed.xml".length));
    try {
      await cache?.put(
        key,
        Response.json({ time: Date.now(), items }, { headers: { "Cache-Control": "public, max-age=3600" } }),
      );
    } catch {
      /* a cache failure should never hide a working feed */
    }
    return items;
  } catch {
    return cached?.items || [];
  } finally {
    clearTimeout(timeout);
  }
}

export function selectStories(items, region, tag, rules) {
  // The newest story always stays. The other slot can be curated per market.
  const recent = items.slice(1);
  let second;
  if (region && recent.length) {
    const keywords = Array.isArray(rules) ? rules.slice(0, 12) : [];
    const name = new Intl.DisplayNames([tag], { type: "region" }).of(region);
    for (const term of keywords) {
      if (typeof term !== "string" || !term.trim()) continue;
      const needle = term.trim().toLocaleLowerCase(tag);
      second = recent.find((item) => (item.title + " " + item.description).toLocaleLowerCase(tag).includes(needle));
      if (second) break;
    }
    // Match the actual place name in the headline. Lowercasing and searching
    // descriptions would, for example, match France (Pháp) in "liệu pháp".
    if (!second && name && name !== region) {
      second = recent.find((item) => item.title.includes(name));
    }
  }
  const ranked = second ? [items[0], second, ...recent.filter((item) => item !== second)] : items;
  return ranked.slice(0, 5).map(({ href, title }) => ({ href, title }));
}

// The identity of a release is its exact localized permalink, never its
// translated title or an ambiguous publication time. Ranking can still mute it.
function prioritize(items, href) {
  const target = href && items.find((item) => item.href === href);
  return target ? [target, ...items.filter((item) => item !== target)] : items;
}

export function headlines(news, blog, pin) {
  const picked = [];
  const seen = new Set();
  function add(item) {
    if (!item || seen.has(item.href) || seen.has(item.title) || picked.length >= 5) return;
    seen.add(item.href);
    seen.add(item.title);
    picked.push(item.href === pin ? { ...item, pinned: true } : item);
  }
  if (pin) add([...news, ...blog].find((item) => item.href === pin));
  for (let i = 0; i < Math.max(news.length, blog.length) && picked.length < 5; i++) {
    add(news[i]);
    add(blog[i]);
  }
  return picked;
}

async function publicPin(env, lang) {
  if (!env.ACCOUNTS) return;
  try {
    const url =
      "https://startupbot-accounts.startupbot-pilot-038904.workers.dev/v1/discovery/pin?lang=" +
      encodeURIComponent(lang);
    // Workers supports manual and follow. A redirect is not a valid pin response.
    const res = await env.ACCOUNTS.fetch(new Request(url, { redirect: "manual", signal: AbortSignal.timeout(2500) }));
    if (res.ok) return (await res.json()).href;
  } catch {
    // The public feeds work without a pin during an issuer rollout.
  }
}

export async function whatsNew(request, env, fetcher = fetch, cache = globalThis.caches?.default) {
  const params = new URL(request.url).searchParams;
  const edition = editions.get(params.get("lang"));
  const choice = params.get("region") ?? "auto";
  if (!edition || !(choice === "auto" || choice === "world" || regions.includes(choice))) {
    return new Response(null, { status: 400 });
  }
  const detected = regions.includes(request.cf?.country) ? request.cf.country : null;
  const region = choice === "auto" ? detected : choice === "world" ? null : choice;
  const pinRequest = publicPin(env, params.get("lang"));
  const rules = env.WHATS_NEW_MARKETS?.[region] ?? markets[region];
  const load = async (site) => {
    const url = "https://" + site + ".startupbot.ai/" + edition.path + "/" + site + "/feed.xml";
    // The sites are Worker routes on the same zone. Construct a fresh public
    // GET rather than forwarding any headers from the app visitor.
    const service = site === "blog" ? env.BLOG_PUBLIC : env.NEWS_PUBLIC;
    const get = service ? (address, init) => service.fetch(new Request(address, init)) : fetcher;
    const items = await readFeed(url, get, cache);
    return selectStories(prioritize(items, await pinRequest), region, edition.tag, rules?.[site]);
  };
  const [blog, news] = await Promise.all([load("blog"), load("news")]);
  return Response.json(
    { detected, blog, news, stories: headlines(news, blog, await pinRequest) },
    {
      headers: {
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

// Translations have distinct slugs, but normally share the source publication
// second. A conflicting timestamp or category leaves the local item untouched.
function uniqueTimes(items) {
  const byTime = new Map();
  for (const item of items) {
    if (item.published > 0) byTime.set(item.published, byTime.has(item.published) ? null : item);
  }
  return byTime;
}

function addReferences(items, english) {
  if (!english.length) return items;
  const originals = uniqueTimes(english);
  const translations = uniqueTimes(items);
  return items.map((item) => {
    const source = originals.get(item.published);
    if (!source || !translations.get(item.published) || source.category !== item.category) return item;
    return { ...item, reference: { title: source.title, description: source.description } };
  });
}

export async function bulletin(lang, choice, country, rank, fetcher = fetch, cache = globalThis.caches?.default, pin) {
  const edition = editions.get(lang);
  if (!edition || !(choice === "auto" || choice === "world" || regions.includes(choice))) return null;
  const detected = regions.includes(country) ? country : null;
  const region = choice === "auto" ? detected : choice === "world" ? null : choice;
  async function load(site) {
    const url = "https://" + site + ".startupbot.ai/" + edition.path + "/" + site + "/feed.xml";
    const [localized, english] = await Promise.all([
      readFeed(url, fetcher, cache),
      lang === "en" ? [] : readFeed("https://" + site + ".startupbot.ai/en/" + site + "/feed.xml", fetcher, cache),
    ]);
    const items = addReferences(localized, english);
    const promoted = selectStories(items, region, edition.tag, markets[region]?.[site])[1];
    const idx = items.findIndex((x) => x.href === promoted?.href);
    const ordered = items.slice();
    if (idx > 1) ordered.splice(1, 0, ...ordered.splice(idx, 1));
    return rank(prioritize(ordered, pin));
  }
  const [news, blog] = await Promise.all([load("news"), load("blog")]);
  return { news, blog, detected, edition: edition.path, stories: headlines(news, blog, pin) };
}
