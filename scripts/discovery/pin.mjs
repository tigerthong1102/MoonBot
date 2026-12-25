import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { articleUrl } from "../../cloudflare/browser-app/whats-new.mjs";
import registry from "../../shared/localization/registry.json" with { type: "json" };

const editionPath = (id) => (id === "zh" ? "zh-cn" : id);
const base = (site, id) => "https://" + site + ".startupbot.ai/" + editionPath(id) + "/" + site + "/";

function publication(input) {
  const site = ["news", "blog"].find((name) => articleUrl(input, base(name, "en")));
  if (!site) throw Error("Expected an English StartupBot News or Blog article URL");
  return site;
}

// A single release should only point at published alternate pages. Feed membership
// and the reader's topic filters are checked again when serving the list.
export function alternates(input, html) {
  const site = publication(input);
  const links = {};
  const head = html
    .split(/<\/head\s*>/i, 1)[0]
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  for (const [element] of head.matchAll(/<link\b[^<>]*>/gi)) {
    const attr = Object.fromEntries(
      Array.from(element.matchAll(/\s(rel|hreflang|href)\s*=\s*(["'])(.*?)\2/gi), ([, key, , value]) => [
        key.toLowerCase(),
        value,
      ]),
    );
    if (attr.rel !== "alternate" || !attr.hreflang || !attr.href || attr.hreflang === "x-default") continue;
    const code = attr.hreflang.toLowerCase();
    const lang = registry.find(({ id, tag }) => [id, editionPath(id), tag.toLowerCase()].includes(code));
    if (!lang) continue;
    const url = articleUrl(attr.href, base(site, lang.id));
    if (!url || (links[lang.id] && links[lang.id] !== url))
      throw Error("Invalid or ambiguous alternate for " + lang.id);
    links[lang.id] = url;
  }
  if (links.en !== new URL(input).href) throw Error("The English alternate does not match this article");
  return links;
}

export function pinStatement(links, until, now = Date.now()) {
  const end = Date.parse(until);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(until) ||
    !Number.isFinite(end) ||
    end <= now ||
    new Date(end).toISOString() !== until.replace("Z", ".000Z")
  )
    throw Error("Supply a future expiration in UTC (YYYY-MM-DDTHH:mm:ssZ)");
  const hex = Buffer.from(JSON.stringify(links)).toString("hex");
  if (hex.length > 96000) throw Error("Alternate list too large for D1");
  return (
    "INSERT OR REPLACE INTO discovery_pin(singleton,links,expires) VALUES(1,CAST(X'" +
    hex +
    "' AS TEXT)," +
    Math.floor(end / 1000) +
    ")"
  );
}

async function main(args) {
  const live = args.at(-1) === "--remote";
  if (live) args.pop();
  let command;
  if (args.length === 1 && args[0] === "clear") command = "DELETE FROM discovery_pin WHERE singleton=1";
  else if (args.length === 3 && args[0] === "set") {
    const [, url, until] = args;
    publication(url);
    const html = execFileSync(
      "curl",
      [
        "--disable",
        "--globoff",
        "--silent",
        "--show-error",
        "--fail",
        "--proto",
        "=https",
        "--max-time",
        "15",
        "--max-filesize",
        "3000000",
        "--url",
        url,
      ],
      { encoding: "utf8", maxBuffer: 3000000 },
    );
    const links = alternates(url, html);
    command = pinStatement(links, until);
    console.log("Editions", Object.keys(links).length, "of", registry.length, "until", until);
    console.log("English", links.en);
    if (links.vi) console.log("Vietnamese", links.vi);
    const skipped = registry.filter(({ id }) => !links[id]).map(({ id }) => id);
    if (skipped.length) console.log("No local pin", skipped.join(", "));
  } else throw Error("Use set ENGLISH_ARTICLE_URL UTC_EXPIRATION or clear. Append --remote to apply.");
  if (!live) return console.log("Preview only. No changes saved.");
  const local = (path) => fileURLToPath(new URL("../../cloudflare/" + path, import.meta.url));
  execFileSync(
    local("control-plane/node_modules/.bin/wrangler"),
    [
      "d1",
      "execute",
      "startupbot-accounts",
      "--config",
      local("startupbot-accounts/wrangler.json"),
      "--remote",
      "--command",
      command,
    ],
    { stdio: "inherit" },
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
