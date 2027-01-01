import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { parseMenu, systemChoices, verifyFile } from "../scripts/update-tinyasr.mjs";
import { runInNewContext } from "node:vm";

const root = new URL("../public/tinyasr/", import.meta.url);
const read = file => readFileSync(new URL(file, root));
const catalog = JSON.parse(read("tinyasr-catalog.json"));
const registry = JSON.parse(read("../../shared/localization/registry.json"));
const unsupported = registry.filter(row => !Object.hasOwn(catalog.routes, row.id)).map(row => row.id);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

function fixture() {
  const events = [];
  const context = { TextDecoder, TextEncoder, Response, Blob, DecompressionStream, AbortSignal,
    performance, atob, crypto: webcrypto, importScripts() {}, postMessage: event => events.push(event) };
  context.self = context;
  runInNewContext(read("engine.js").toString(), context);
  runInNewContext(read("worker.js").toString(), context);
  return { context, events };
}

test("dictation drops a redundant stop after Japanese and Bengali punctuation only", () => {
  const { formatTranscript } = fixture().context.TinyASR;
  assert.equal(formatTranscript("終わり。. はい。"), "終わり。 はい。");
  assert.equal(formatTranscript("বলে।."), "বলে।");
  const original = "StartupBot 1.2.3, example.com. こんにちは。... 例。.com ১২।.৫ ...";
  assert.equal(formatTranscript(original), original);
});

test("Android merges the TinyASR asset root without shadowing existing assets", () => {
  const bundled = new Set(readdirSync(root));
  for (const folder of ["../animals/", "../../shared/animal-library/"]) {
    for (const name of readdirSync(new URL(folder, root))) {
      assert.ok(!bundled.has(name), "Duplicate Android asset " + name);
    }
  }
  assert.ok(bundled.has("tinyasr-catalog.json"));
});

test("the offline runtime matches the pinned candidate inputs", () => {
  assert.equal(digest(read("tinyasr.wasm")), "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7");
  assert.equal(digest(read("vad.bin")), "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13");
  assert.equal(digest(read("Apache-2.0.txt")), "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30");
  assert.match(read("NOTICE.txt").toString(), new RegExp(catalog.revision));
  assert.match(read("Silero-MIT.txt").toString(), /Silero Team/);
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(read("tinyasr.wasm")), { env: { now: () => 0 } });
  assert.equal(wasm.exports.tinyasr_version(), 10);
});

test("all catalog routes resolve, missing languages never get the English model", async () => {
  const { context, events } = fixture();
  const requests = [];
  context.fetch = async path => { requests.push(path); return new Response(read("tinyasr-catalog.json")); };
  assert.deepEqual(catalog.system, systemChoices(catalog.routes));
  const models = new Set();
  const languages = new Set();
  for (const row of registry) {
    const id = context.TinyASR.route(row.tag);
    assert.equal(id, row.id);
    if (unsupported.includes(id)) {
      assert.equal(catalog.routes[id], undefined);
      await context.onmessage({ data: { tag: row.tag } });
      assert.equal(events.pop().failed, true);
      continue;
    }
    const { model, language } = catalog.routes[id];
    assert.ok(language && catalog.models[model].bytes > 0);
    assert.match(catalog.models[model].sha256, /^[a-f0-9]{64}$/);
  }
  for (const [id, { model, language, label }] of Object.entries(catalog.routes)) {
    assert.equal(context.TinyASR.route(id), id);
    assert.ok(label.trim() && catalog.models[model]?.bytes > 0);
    assert.match(catalog.models[model].sha256, /^[a-f0-9]{64}$/);
    languages.add(language);
    models.add(model);
  }
  assert.deepEqual([...models].sort(), Object.keys(catalog.models).sort());
  assert.equal(languages.size, Object.keys(catalog.routes).length);
  assert.ok(languages.size >= 94 && models.size >= 37);
  assert.deepEqual(requests, unsupported.map(() => "tinyasr-catalog.json"));
  for (const [tag, key] of Object.entries({ "zh_HK": "zh-tw", "zh-Hans-TW": "zh", "pt-PT": "pt-br", "vi-VN": "vi", "no": "nb", "pa-PK": "", "uz-Cyrl": "uz-cyrl",
    "ar-LB": "ar-x-levant", "ar-AE": "ar-x-gulf", "ar-MA": "ar-ma", "ar-Arab-EG": "ar-eg",
    "no-Nynorsk": "nn", "sr_Latn_RS": "sr-latn", "ku-Arab-IQ": "ckb", "ku-TR": "kmr",
    "zh-yue-HK": "yue", "yue-Hant": "yue", "pa-Arab-PK": "", "mn-Mong-CN": "", "zh-CN-u-rg-hant": "zh" })) {
    assert.equal(context.TinyASR.route(tag), key);
  }
});

test("corrupt cached and downloaded models are rejected before audio", async () => {
  const { context, events } = fixture();
  let deleted = 0, stored = 0;
  context.caches = { open: async () => ({
    match: async () => new Response("bad"),
    delete: async () => deleted++,
    put: async () => stored++,
  }) };
  context.fetch = async path => new Response(path.startsWith("https:") ? "bad" : read(path));
  await context.onmessage({ data: { tag: "vi" } });
  assert.equal(events[0].failed, true);
  assert.equal(deleted, 1);
  assert.equal(stored, 0);
});


test("catalog tooling discovers new languages and stops on unreviewed mappings or changed bytes", () => {
  const line = (id, lang) => `  { file: "${id}.tzf", name: "Test", langs: ["${lang}"], mb: 31.2 },`;
  const menu = (...rows) => `const MODELS = [\n${rows.join("\n")}\n];`;
  const one = line("test", "sw");
  assert.equal(parseMenu(menu(one)).sw.model, "test");
  assert.equal(systemChoices({}).sw, "Kiswahili");
  assert.equal(systemChoices(parseMenu(menu(one))).sw, undefined);
  assert.throws(() => parseMenu(menu(one, line("two", "sw"))), /Ambiguous/);
  assert.throws(() => parseMenu(menu(line("new", "xx-unknown"))), /Map the new/);
  assert.throws(() => parseMenu(menu(line("new", "en-GB"))), /Update the local route/);
  assert.throws(() => parseMenu(menu("fetch('untrusted')")), /format/);
  assert.throws(() => verifyFile({ type: "blob", sha: "0".repeat(40), size: 3 }, Buffer.from("bad")), /Mismatch/);
});

test("the current session still uses verified model bytes without cache access or quota", async () => {
  for (const writable of [false, true]) {
    const { context, events } = fixture();
    const bytes = Buffer.from("fixture");
    const menu = { ...catalog, models: { vi: { bytes: bytes.length, sha256: digest(bytes) } } };
    context.caches = { open: async () => {
      if (!writable) throw Error("private");
      return { match: async () => undefined, put: async () => { throw Error("quota"); } };
    } };
    context.fetch = async path => path === "tinyasr-catalog.json" ? Response.json(menu)
      : new Response(path.startsWith("https:") ? bytes : read(path));
    context.TinyASR = { ...context.TinyASR, create: async (_wasm, _vad, pack) => {
      assert.deepEqual(Buffer.from(pack), bytes);
      return {};
    } };
    await context.onmessage({ data: { tag: "vi" } });
    assert.equal(events[0].ready, true);
  }
});
