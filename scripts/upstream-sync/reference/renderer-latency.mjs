import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, cpus, loadavg, release, tmpdir, totalmem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { launchVerificationServer } from "../../control-omb.ts";
import { openHeadlessChrome } from "../../testing/headless-chrome.ts";

const { values } = parseArgs({
  options: {
    candidate: { type: "string" },
    reference: { type: "string" },
    out: { type: "string" },
    pairs: { type: "string", default: "7" },
    detail: { type: "boolean" },
    tasks: { type: "boolean" },
    locale: { type: "string" },
  },
});
assert(
  values.candidate && values.reference && values.out,
  "Supply --candidate DIST --reference DIST --out NEW.json [--pairs 7] [--detail] [--tasks] [--locale en-US]",
);
assert(!existsSync(values.out), "Use a new output filename");
const pairs = Number(values.pairs);
assert(Number.isInteger(pairs) && pairs >= 1 && pairs <= 50);
const browserLocale = values.locale && new Intl.Locale(values.locale);
const languages = Object.keys(JSON.parse(readFileSync(new URL("../../../shared/app-language-names.json", import.meta.url), "utf8")));
const appLanguage = browserLocale
  ? languages.find((code) => code === browserLocale.baseName.toLowerCase()) ?? languages.find((code) => {
    const supported = new Intl.Locale(code);
    return supported.language === browserLocale.language && supported.maximize().script === browserLocale.maximize().script;
  })
  : "en";
assert(appLanguage, "Select a locale supported by the app");
const sources = { candidate: resolve(values.candidate), reference: resolve(values.reference) };
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const median = (nums) => {
  const sorted = nums.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};
const expression = (fn, ...args) => "(" + fn.toString() + ")(" + args.map((a) => JSON.stringify(a)).join(",") + ")";
const observedAssets = () =>
  performance.getEntriesByType("resource")
    .filter((entry) => new URL(entry.name).pathname.startsWith("/assets/"))
    .map((entry) => ({ path: new URL(entry.name).pathname, bytes: entry.encodedBodySize, transfer: entry.transferSize }));

async function api(url, route, data) {
  const res = await fetch(url + route, {
    method: data ? "POST" : "GET",
    headers: { origin: url, "content-type": "application/json" },
    body: data && JSON.stringify(data),
  });
  assert(res.ok, route + " returned " + res.status);
  return res.json();
}

async function seed(url) {
  const bots = [];
  for (const name of ["Fixture Starter", "Cedar Fixture"]) {
    const bot = name === "Fixture Starter"
      ? (await api(url, "/api/bots")).bots.find((b) => b.name === name)
      : (await api(url, "/api/bots", { name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } })).bot;
    assert(bot);
    bots.push(bot);
    bot.marker = "Latency receipt for " + bot.name;
    await api(url, "/api/bots/" + bot.id + "/messages", { text: bot.marker });
    const deadline = Date.now() + 30_000;
    while (true) {
      const row = (await api(url, "/api/bots")).bots.find((b) => b.id === bot.id);
      if (!row?.busy && row?.messages?.some((m) => m.role === "bot" && m.text?.includes("hello from fake claude"))) break;
      assert(Date.now() < deadline, "Fake provider did not settle");
      await delay(50);
    }
  }
  return bots;
}

function readyPoint(name, marker) {
  const field = [...document.querySelectorAll("textarea")].find((e) => e.getAttribute("aria-label")?.includes(name));
  if (
    !field || field.disabled || field.readOnly || field.getAttribute("aria-busy") === "true" ||
    !document.body.innerText.includes(marker)
  ) return null;
  const r = field.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  return r.width && r.height && document.elementFromPoint(x, y) === field ? { x, y } : null;
}

async function runPaletteTasks(page, nextFrame, click, ready, first, second) {
  const clock = () => page.evaluate("performance.now()");
  const key = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
    for (const type of ["keyDown", "keyUp"]) {
      await page.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode, modifiers });
    }
  };
  const openPalette = async () => {
    await key("k", "KeyK", 75, 4);
    await nextFrame("document.activeElement?.matches('[role=dialog] input')");
  };
  let started = await clock();
  await openPalette();
  const paletteReadyMs = (await clock()) - started;

  started = await clock();
  await page.send("Input.insertText", { text: second.name });
  await nextFrame(expression((name) =>
    [...document.querySelectorAll("[role=dialog] button")].some((button) => button.textContent.includes(name)), second.name));
  await key("Enter", "Enter", 13);
  await ready(second);
  const findBotMs = (await clock()) - started;

  await openPalette();
  started = await clock();
  await page.send("Input.insertText", { text: first.marker });
  const point = await nextFrame(expression((marker) => {
    const hit = [...document.querySelectorAll("[role=dialog] button mark")].find((el) => el.textContent.toLowerCase() === marker.toLowerCase());
    if (!hit) return null;
    const bounds = hit.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  }, first.marker));
  const findMessageMs = (await clock()) - started;

  started = await clock();
  await click(point);
  await ready(first);
  const openSearchResultMs = (await clock()) - started;
  return { paletteReadyMs, findBotMs, findMessageMs, openSearchResultMs };
}

async function observe(side, detail = false) {
  const server = await launchVerificationServer(
    {},
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [],
    undefined,
    sources[side],
    (cfg) => {
      cfg.language = detail ? "vi" : appLanguage;
      cfg.onboarding = {
        ...cfg.onboarding,
        hintsSeen: [...(cfg.onboarding?.hintsSeen ?? []), "grok-move-2026-11", "whats-new-2026-12", "teams-2026-11b"],
      };
      if (detail) cfg.features = { ...cfg.features, skillsLibrary: true };
    },
  );
  const url = server.info.url, profile = mkdtempSync(join(tmpdir(), "renderer-latency-"));
  const errors = [], external = new Set(), requests = new Map(), traces = new Map(), encodings = new Map();
  function onEvent({ method, params }) {
    if (method === "Runtime.exceptionThrown") errors.push(params.exceptionDetails.text);
    if (method === "Network.requestWillBeSent") {
      const u = new URL(params.request.url);
      requests.set(params.requestId, u);
      if (u.origin !== url && ["https:", "http:"].includes(u.protocol)) external.add(u.origin + u.pathname);
      if (u.origin === url && u.pathname.startsWith("/assets/") && !traces.has(u.pathname)) {
        const init = params.initiator, caller = init.url || init.stack?.callFrames?.find((f) => f.url)?.url;
        traces.set(u.pathname, { type: init.type, caller: caller?.startsWith(url) ? new URL(caller).pathname : caller });
      }
    }
    if (method === "Network.responseReceived") {
      const u = new URL(params.response.url), headers = params.response.headers;
      if (u.origin === url && params.response.status >= 400) errors.push([u.pathname, params.response.status]);
      encodings.set(u.pathname, headers["content-encoding"] ?? headers["Content-Encoding"] ?? "identity");
    }
    if (
      method === "Network.loadingFailed" && requests.get(params.requestId)?.origin === url &&
      requests.get(params.requestId).pathname.startsWith("/assets/")
    ) {
      errors.push([requests.get(params.requestId).pathname, params.errorText]);
    }
  }
  let page;
  try {
    const [first, second] = await seed(url);
    if (detail) {
      const text = readFileSync("skills/catalog/dataviz/SKILL.md", "utf8");
      if (!(await api(url, "/api/skills-library")).skills.some((s) => s.name === "dataviz")) {
        await api(url, "/api/skills-library", { text });
      }
      assert.equal((await api(url, "/api/skills-library/dataviz")).text, text);
    }
    page = await openHeadlessChrome(profile, {
      onEvent,
      args: [
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--disable-extensions",
        "--disable-default-apps",
        "--lang=en-US",
        "--window-size=1440,900",
        "--force-device-scale-factor=1",
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
      ],
    });
    const { send, evaluate } = page;
    await Promise.all(["Page.enable", "Network.enable", "Runtime.enable", "Performance.enable"].map((m) => send(m)));
    if (browserLocale) {
      const language = browserLocale.toString();
      await send("Network.setUserAgentOverride", { userAgent: (await send("Browser.getVersion")).userAgent, acceptLanguage: language });
      await send("Emulation.setLocaleOverride", { locale: language });
    }
    await send("Network.setBlockedURLs", { urls: ["https://*", "http://www.*"] });
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "performance.setResourceTimingBufferSize(2500)" });
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const navigate = (to) => send("Page.navigate", { url: to });
    const click = async ({ x, y }) => {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", {
          type,
          button: "left",
          buttons: Number(type === "mousePressed"),
          clickCount: 1,
          x,
          y,
        });
      }
    };
    async function nextFrame(expr) {
      const end = Date.now() + 12_000;
      do {
        const result = await evaluate(
          `new Promise(r=>{const start=performance.now();function frame(){const v=(${expr});if(v||performance.now()-start>800)r(v);else requestAnimationFrame(frame)}frame()})`,
        ).catch(() => undefined);
        if (result) return result;
      } while (Date.now() < end);
      throw Error("Timed out waiting for the expected conversation control");
    }
    const ready = (bot) => nextFrame(expression(readyPoint, bot.name, bot.marker));
    async function type(bot) {
      for (let i = 0; i < 8; i++) {
        await click(await ready(bot));
        if (
          !(await evaluate(expression((name) =>
            document.activeElement?.tagName === "TEXTAREA" &&
            document.activeElement.getAttribute("aria-label")?.includes(name), bot.name)))
        ) continue;
        if (await evaluate("Boolean(document.activeElement.value)")) await evaluate("document.activeElement.select()");
        await send("Input.insertText", { text: "fixture draft" });
        const when = await evaluate(expression((name) =>
          new Promise((resolve) =>
            requestAnimationFrame(() => {
              const e = document.activeElement;
              resolve(
                e?.tagName === "TEXTAREA" && e.getAttribute("aria-label")?.includes(name) && e.value === "fixture draft"
                  ? performance.now()
                  : null,
              );
            })
          ), bot.name));
        if (!when) continue;
        await evaluate("document.activeElement.select()");
        for (const type of ["keyDown", "keyUp"]) {
          await send("Input.dispatchKeyEvent", { type, key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
        }
        assert.equal(await evaluate("document.activeElement.value"), "");
        return when;
      }
      throw Error("Composer did not retain the typed draft");
    }
    async function switchTo(bot) {
      const point = await evaluate(expression((id) => {
        for (const row of document.querySelectorAll("[data-sidebar-bot-row]")) {
          if (row.dataset.sidebarBotRow !== id) continue;
          const r = row.getBoundingClientRect(), x = r.x + r.width * .35, y = r.y + r.height * .42;
          if (r.width && r.height && document.elementFromPoint(x, y)?.closest("[data-sidebar-bot-row]") === row) {
            return { x, y };
          }
        }
      }, bot.id));
      assert(point);
      await evaluate("performance.mark('bench-switch')");
      await click(point);
      await ready(bot);
      return evaluate("performance.now()-performance.getEntriesByName('bench-switch').at(-1).startTime");
    }
    await navigate(url + "/");
    const coldComposerMs = await type(first);
    const paints = await evaluate("Object.fromEntries(performance.getEntriesByType('paint').map(e=>[e.name,e.startTime]))");
    assert(Number.isFinite(paints["first-contentful-paint"]), "Chrome did not record first contentful paint");
    const cold = await evaluate(expression(observedAssets));
    assert(cold.length > 0 && cold.every((r) => r.transfer > 0));
    if (detail) {
      const named = (rows) => rows.map((r) => r.path).filter((s) => /\/skill-(original|localized)-/.test(s));
      assert.deepEqual(named(cold), []);
      const button = (label) =>
        nextFrame(expression((name) => {
          for (const e of document.querySelectorAll("button")) {
            if (e.textContent.trim() !== name && e.getAttribute("aria-label") !== name) continue;
            e.scrollIntoView({ block: "center" });
            const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
            if (e.contains(document.elementFromPoint(x, y))) return { x, y };
          }
        }, label)).then(click);
      const fullText = (file) =>
        page.until(
          expression((text) => document.querySelector("pre[aria-label]")?.textContent === text, readFileSync(file, "utf8")),
        );
      await button("Thư viện kỹ năng");
      await button("Xem dataviz");
      await fullText("skills/catalog-locales/vi/dataviz.md");
      await button("Xem bản gốc");
      await fullText("skills/catalog/dataviz/SKILL.md");
      await button("Xem bản dịch");
      await fullText("skills/catalog-locales/vi/dataviz.md");
      const loaded = named(await evaluate(expression(observedAssets))).sort();
      assert.equal(loaded.length, 2);
      assert.match(loaded[0], /skill-localized-vi-dataviz-/);
      assert.match(loaded[1], /skill-original-dataviz-/);
      assert.deepEqual(errors, []);
      return { skill: "dataviz", locale: "vi", readbacks: ["translation", "original", "translation"], loaded };
    }
    const switchMs = [await switchTo(second), await switchTo(first)];
    const start = await evaluate("performance.timeOrigin");
    await navigate(url + "/");
    const warmComposerMs = await type(first);
    assert.notEqual(await evaluate("performance.timeOrigin"), start);
    assert((await evaluate(expression(observedAssets))).some((r) => r.transfer === 0));
    await page.until(expression((lang) => document.documentElement.lang === lang, new Intl.Locale(appLanguage).toString()), 5000);
    const tasks = values.tasks ? await runPaletteTasks(page, nextFrame, click, ready, first, second) : {};
    await navigate("about:blank");
    await send("Network.clearBrowserCache");
    await send("Storage.clearDataForOrigin", { origin: url, storageTypes: "all" });
    const deep = new URL(url);
    deep.searchParams.set("thread", second.threadId);
    deep.searchParams.set("bot", second.id);
    await navigate(deep.href);
    const deadline = Date.now() + 9_000;
    let firstFieldAt, seenTarget = false, finalTarget = false;
    while (Date.now() < deadline) {
      const field = await evaluate(expression((marker) => {
        const e = document.querySelector("textarea[aria-label]");
        if (e && !e.disabled && !e.readOnly) {
          return { label: e.getAttribute("aria-label"), transcript: document.body.innerText.includes(marker) };
        }
      }, second.marker)).catch(() => null);
      if (field) {
        firstFieldAt ??= Date.now();
        finalTarget = field.label.includes(second.name) && field.transcript;
        seenTarget ||= finalTarget;
        if (Date.now() - firstFieldAt > 2200) break;
      }
      await delay(35);
    }
    assert(seenTarget && finalTarget && Date.now() - firstFieldAt >= 2200, "Expected deep link did not hold");
    assert.deepEqual(errors, []);
    return {
      side,
      ...tasks,
      browser: (await send("Browser.getVersion")).product,
      browserLanguage: await evaluate("navigator.language"),
      loadAverage: loadavg(),
      firstContentfulPaintMs: paints["first-contentful-paint"],
      coldComposerMs,
      warmComposerMs,
      switchMs,
      deepLinkHeld: true,
      coldAssetRequests: cold.length,
      coldAssetBodyBytes: cold.reduce((n, r) => n + r.bytes, 0),
      coldAssetTransferBytes: cold.reduce((n, r) => n + r.transfer, 0),
      externalAttempts: [...external],
      assets: cold.map((r) => ({ ...r, initiator: traces.get(r.path), encoding: encodings.get(r.path) })),
    };
  } finally {
    page?.close();
    if (page) await page.exited(3000);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    } finally {
      await server.close();
    }
  }
}

function assetAudit(dir, entries) {
  const chunks = entries.map((r) => {
    assert.match(r.path, /^\/assets\/[^/]+$/);
    const bytes = readFileSync(join(dir, "assets", basename(r.path)));
    return { name: r.path, bytes, text: r.path.endsWith(".js") ? bytes.toString("utf8") : "" };
  });
  const matched = [];
  for (const [base, original] of [["skills/catalog", true], ["skills/catalog-locales", false]]) {
    for (const folder of readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
      const subdir = join(base, folder.name);
      const files = original ? ["SKILL.md"] : readdirSync(subdir).filter((n) => n.endsWith(".md"));
      for (const file of files) {
        const source = join(subdir, file);
        if (!existsSync(source)) continue;
        const text = readFileSync(source, "utf8").replaceAll("\r\n", "\n");
        const tick = String.fromCharCode(96);
        const template = tick + text.replaceAll("\\", "\\\\").replaceAll(tick, "\\" + tick).replaceAll("${", "\\${") + tick;
        for (const chunk of chunks) {
          const literal = [template, JSON.stringify(text)].find((value) => chunk.text.includes(value));
          if (literal) {
            matched.push({ source, chunk: chunk.name, bytes: Buffer.byteLength(literal) });
            break;
          }
        }
      }
    }
  }
  return {
    estimatedGzip6Bytes: chunks.reduce((n, c) => n + gzipSync(c.bytes, { level: 6 }).length, 0),
    matchedSkillDocuments: matched,
  };
}

const report = {
  capturedAt: new Date().toISOString(),
  ...(browserLocale ? { requestedLocale: browserLocale.toString(), appLanguage } : {}),
  fixtureCommit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  builds: {},
  host: {
    os: release(),
    arch: arch(),
    cpu: cpus()[0].model,
    logicalCpus: cpus().length,
    ramBytes: totalmem(),
    node: process.version,
  },
  pairs,
  samples: [],
};
for (const [side, dir] of Object.entries(sources)) {
  const indexHtmlSha256 = hash(readFileSync(join(dir, "index.html")));
  const manifest = join(dirname(dir), "builds.json");
  const entry = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8"))[basename(dir)] : undefined;
  if (entry) assert.equal(entry.htmlSha256, indexHtmlSha256, "Renderer entry differs from its build manifest");
  report.builds[side] = { commit: entry?.commit, indexHtmlSha256 };
}
for (let i = 0; i < pairs; i++) {
  for (const side of i % 2 === 0 ? ["candidate", "reference"] : ["reference", "candidate"]) {
    const row = await observe(side);
    report.samples.push(row);
    console.log(`${i + 1}/${pairs} ${side} cold ${row.coldComposerMs.toFixed(1)} ms`);
  }
}
const keys = [
  "firstContentfulPaintMs",
  "coldComposerMs",
  "warmComposerMs",
  "switchMs",
  ...(values.tasks ? ["paletteReadyMs", "findBotMs", "findMessageMs", "openSearchResultMs"] : []),
  "coldAssetRequests",
  "coldAssetBodyBytes",
  "coldAssetTransferBytes",
];
const metric = (r, key) => key === "switchMs" ? (r.switchMs[0] + r.switchMs[1]) / 2 : r[key];
const grouped = Object.fromEntries(Object.keys(sources).map((s) => [s, report.samples.filter((r) => r.side === s)]));
report.medians = {};
report.assetAudit = {};
for (const [side, rows] of Object.entries(grouped)) {
  report.medians[side] = Object.fromEntries(keys.map((k) => [k, median(rows.map((r) => metric(r, k)))]));
  report.assetAudit[side] = assetAudit(sources[side], rows.at(-1).assets);
  for (const row of rows.slice(0, -1)) delete row.assets;
}
report.medianOfPairedCandidateMinusReference = Object.fromEntries(
  keys.map((k) => [k, median(grouped.candidate.map((c, i) => metric(c, k) - metric(grouped.reference[i], k)))]),
);
if (values.detail) {
  assert.equal(report.assetAudit.candidate.matchedSkillDocuments.length, 0, "Candidate cold chat fetched skill documents");
  report.localizedDetail = await observe("candidate", true);
}
writeFileSync(values.out, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
