import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

it("rejects media domains resolving to private addresses and redirects to loopback", () => {
  const moduleUrl = pathToFileURL(resolve("skills/catalog/media-use/scripts/lib/media-fetch.mjs")).href;
  const script = `
    import assert from 'node:assert/strict';
    import dns from 'node:dns';
    import { fetchMedia } from ${JSON.stringify(moduleUrl)};
    for (const address of ['127.0.0.1', '10.20.30.40', '169.254.169.254', '::1']) {
      dns.lookup = (_name, _options, callback) => queueMicrotask(() => callback(null, [{ address, family: address.includes(':') ? 6 : 4 }]));
      await assert.rejects(fetchMedia('http://public.example/resource'), /non-public address/);
    }
    let calls = 0;
    await assert.rejects(fetchMedia('https://public.example/a', { fetchImpl: async () => {
      calls++; return new Response(null, {status: 302, headers: {location: 'http://127.0.0.1/private'}});
    } }), /URL is not public/);
    assert.equal(calls, 1);
    console.log('private DNS and redirect refused');
  `;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 10_000 });
  expect(output).toContain("private DNS and redirect refused");
});

it("ships no media telemetry sender or calls to the upstream collector", () => {
  const scripts = resolve("skills/catalog/media-use/scripts");
  expect(existsSync(join(scripts, "lib/telemetry.mjs"))).toBe(false);
  const files = readdirSync(scripts, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".mjs"));
  expect(files.length).toBeGreaterThan(0);
  for (const name of files) {
    expect(readFileSync(join(scripts, name), "utf8"), name).not.toMatch(/posthog\.com|telemetry\.mjs|phc_[a-z0-9]{16,}/i);
  }
});
