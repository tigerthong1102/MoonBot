// Read the upstream web catalog as data. Never run code from the downloaded page.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { runInNewContext } from "node:vm";

const upstream = "dkaraush/tinyasr";
const assets = fileURLToPath(new URL("../public/tinyasr/", import.meta.url));
const catalogPath = join(assets, "tinyasr-catalog.json");
const digest = (data, algo = "sha256") => createHash(algo).update(data).digest("hex");
const blob = data => digest(Buffer.concat([Buffer.from(`blob ${data.length}\0`), data]), "sha1");

// Keys are stable across model upgrades. Preserve the exact spelling of the decoder ID separately.
const variants = {
  "zh-Hans": ["zh", "简体中文"], "zh-Hant": ["zh-tw", "繁體中文"],
  "uz-Latn": ["uz", "Oʻzbekcha"], "uz-Cyrl": ["uz-cyrl", "Ўзбекча"],
  "uz-Latin-Russian": ["uz-x-ru", "Oʻzbekcha + Русский"],
  "no-Bokmål": ["nb", "Norsk bokmål"], "no-Nynorsk": ["nn", "Norsk nynorsk"],
  "ku-Kurmanji": ["kmr", "Kurdî (Kurmancî)"], "ku-Sorani": ["ckb", "کوردی (سۆرانی)"],
  "hi-Deva": ["hi-deva", "हिन्दी (देवनागरी)"], "mr-Deva": ["mr-deva", "मराठी (देवनागरी)"],
  "ja-Hira": ["ja-hira", "日本語（ひらがな）"], "ja-Kana": ["ja-kana", "日本語（カタカナ）"],
  sr_latn: ["sr-latn", "Srpski (latinica)"], pt: ["pt-br", "Português"],
  "ar-Levantine": ["ar-x-levant", "العربية الشامية"], "ar-Gulf": ["ar-x-gulf", "العربية الخليجية"],
  yue: ["yue", "粵語"],
};

function choice(lang) {
  if (Object.hasOwn(variants, lang)) return variants[lang];
  if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(lang)) throw Error("Map the new decoder variant " + lang);
  const label = new Intl.DisplayNames([lang], { type: "language", fallback: "none" }).of(lang);
  if (!label) throw Error("Provide a language name for " + lang);
  return [lang.toLowerCase(), label];
}

export function parseMenu(page) {
  const menu = page.match(/const\s+MODELS\s*=\s*\[([\s\S]*?)\n\s*\];/u)?.[1];
  if (!menu) throw Error("Unrecognized TinyASR model list");
  const routes = {};
  const seen = new Set();
  for (const line of menu.split("\n").map(s => s.trim())) {
    if (!line || line.startsWith("//")) continue;
    const row = line.match(/^\{\s*file:\s*"([a-z0-9-]+)\.tzf",\s*name:\s*"[^"]+",\s*langs:\s*(\[[^\]]+\]),\s*mb:\s*[\d.]+\s*\},?$/u);
    if (!row || seen.has(row[1])) throw Error("Review the upstream model format");
    const model = row[1];
    seen.add(model);
    for (const language of JSON.parse(row[2])) {
      if (typeof language !== "string") throw Error("Expected a decoder ID");
      const [key, label] = choice(language);
      if (Object.hasOwn(routes, key)) {
        // Bengali also occurs in a shared pack. Prefer its dedicated recognizer.
        if (key !== "bn" || routes[key].language !== "bn" || ![model, routes[key].model].includes("bn")) {
          throw Error("Ambiguous decoder " + key);
        }
        if (model !== "bn") continue;
      }
      routes[key] = { model, language, label };
    }
  }
  if (!seen.size || new Set(Object.values(routes).map(r => r.model)).size !== seen.size) {
    throw Error("Unmapped TinyASR model");
  }
  const local = { TextEncoder, TextDecoder };
  runInNewContext(readFileSync(join(assets, "engine.js"), "utf8"), local);
  for (const id of Object.keys(routes)) {
    if (local.TinyASR.route(id) !== id) throw Error("Update the local route before adding " + id);
  }
  return Object.fromEntries(Object.keys(routes).sort().map(key => [key, routes[key]]));
}

function fetchFile(url, limit) {
  return execFileSync("curl", ["--fail", "--silent", "--show-error", "--proto", "=https",
    "--max-filesize", String(limit), "--max-time", "180", url], { maxBuffer: limit });
}

export function verifyFile(entry, bytes) {
  if (!entry || entry.type !== "blob" || entry.size !== bytes.length || entry.sha !== blob(bytes)) {
    throw Error("Mismatch with upstream Git tree for " + (entry?.path ?? "missing file"));
  }
}

// Keep manual system-only choices available until a matching TinyASR pack ships.
export function systemChoices(routes) {
  const registry = JSON.parse(readFileSync(new URL("../shared/localization/registry.json", import.meta.url)));
  return Object.fromEntries(registry.filter(row => !Object.hasOwn(routes, row.id))
    .map(row => [row.id, row.native]).sort(([a], [b]) => a.localeCompare(b, "en")));
}

function main(args) {
  const [mode = "--check", pin, cache] = args;
  if (!["--check", "--write"].includes(mode) || args.length > 3 || (mode === "--write" && !pin)) {
    throw Error("Use --check [SHA] or --write SHA [directory of .tzf.gz files]");
  }
  const revision = pin ?? execFileSync("git", ["ls-remote", "https://github.com/" + upstream + ".git", "HEAD"], { encoding: "utf8" }).split(/\s/)[0];
  if (!/^[a-f0-9]{40}$/.test(revision)) throw Error("Provide a full Git commit ID");
  const tree = JSON.parse(fetchFile(`https://api.github.com/repos/${upstream}/git/trees/${revision}?recursive=1`, 4_000_000));
  if (tree.truncated || tree.sha !== revision) throw Error("Expected the complete pinned Git tree");
  const entries = new Map(tree.tree.map(e => [e.path, e]));
  const raw = (file, limit) => {
    const bytes = fetchFile(`https://raw.githubusercontent.com/${upstream}/${revision}/${file}`, limit);
    verifyFile(entries.get(file), bytes);
    return bytes;
  };
  const previous = JSON.parse(readFileSync(catalogPath));
  const routes = parseMenu(raw("web/index.html", 2_000_000).toString());
  const system = systemChoices(routes);
  const names = [...new Set(Object.values(routes).map(r => r.model))].sort();
  const added = Object.keys(routes).filter(k => !Object.hasOwn(previous.routes, k));
  const removed = Object.keys(previous.routes).filter(k => !Object.hasOwn(routes, k));
  const changed = Object.keys(routes).filter(k => previous.routes[k] && JSON.stringify(routes[k]) !== JSON.stringify(previous.routes[k]));
  const unlisted = [...entries.keys()].filter(p => /^models\/.*\.tzf\.gz$/.test(p) && !names.some(m => p === "models/" + m + ".tzf.gz"));
  console.log(JSON.stringify({ revision, languagesAndVariants: Object.keys(routes).length, packs: names.length, systemOnly: Object.keys(system), added, removed, changed, unlisted }));
  if (removed.length) throw Error("Review removed language choices before updating");
  for (const [source, local] of [["LICENSE", "Apache-2.0.txt"], ["web/tinyasr.wasm", "tinyasr.wasm"], ["models/silero_vad.onnx.gz", "vad.bin"]]) {
    verifyFile(entries.get(source), readFileSync(join(assets, local)));
  }
  if (mode === "--check") {
    if (revision !== previous.revision || added.length || changed.length
        || JSON.stringify(previous.system) !== JSON.stringify(system)) process.exitCode = 1;
    return;
  }
  const models = {};
  for (const name of names) {
    const file = "models/" + name + ".tzf.gz";
    const bytes = cache ? readFileSync(join(cache, name + ".tzf.gz")) : raw(file, 64_000_000);
    verifyFile(entries.get(file), bytes);
    models[name] = { bytes: bytes.length, sha256: digest(bytes) };
  }
  const notice = join(assets, "NOTICE.txt");
  const text = readFileSync(notice, "utf8");
  if (!text.includes("Revision " + previous.revision)) throw Error("Review the current notice first");
  writeFileSync(catalogPath, JSON.stringify({ revision, models, routes, system }, null, 2) + "\n");
  if (revision !== previous.revision) {
    writeFileSync(notice, text.replace("Revision " + previous.revision, "Revision " + revision));
    console.log("Review rights and the new notice in a separate policy PR before integrating.");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
