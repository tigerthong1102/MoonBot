import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { searchFile, searchPolicy } from "./search.mjs";

const root = "https://app.startupbot.ai/";
const html = {"content-type":"text/html; charset=utf-8"};
test("private app states stay out of the index", () => {
  for (const [suffix, request, response, status, allowed] of [
    ["", {}, html, 200, true],
    ["", {cookie:"example=fixture"}, html, 200, false],
    ["", {authorization:"Bearer example"}, html, 200, false],
    ["", {}, {...html, "set-cookie":"fixture=one"}, 200, false],
    ["", {}, html, 503, false],
    ["?code=fixture", {}, html, 200, false],
    ["fr/", {}, html, 200, false], ["fr/", {cookie:"fixture=yes"}, html, 200, false],
    ["fr/?code=fixture", {}, html, 200, false], ["zz/", {}, html, 200, false],
    ...["home", "sign-in", "pair", "connect", "index.html"].map(p=>[p, {}, html, 200, false]),
  ]) {
    const req = new Request(root+suffix, {method:"HEAD",headers:request});
    const r = searchPolicy(req, new Response(null, {headers:response,status}));
    assert.equal(r.headers.get("x-robots-tag"), allowed ? "index, follow" : "noindex, nofollow");
    assert.equal(r.headers.get("cache-control"), "private, no-store, no-transform");
  }
});
test("only the HTML media type receives the public home page policy", () => {
  for (const [type, allowed] of [
    ["Text/HTML; charset=UTF-8", true], ["text/html ; charset=utf-8", true],
    ["text/html-extra", false], ["text/plain; note=text/html", false],
  ]) {
    const response = new Response(null, { headers: { "content-type": type } });
    const res = searchPolicy(new Request(root, { method: "HEAD" }), response);
    assert.equal(res.headers.get("x-robots-tag"), allowed ? "index, follow" : "noindex, nofollow", type);
  }
});
test("public HEAD omits validators and length for the unmodified HTML asset", () => {
  const headers = { ...html, etag: '"asset"', "last-modified": "Wed, 30 Dec 2026 01:00:00 GMT", "content-length": "1024" };
  const req = new Request(root, { method: "HEAD" });
  const res = searchPolicy(req, new Response(null, { headers }));
  assert.equal(res.body, null);
  assert.equal(res.headers.get("x-robots-tag"), "index, follow");
  for (const key of ["etag", "last-modified", "content-length"]) assert.equal(res.headers.get(key), null, key);
});
test("private API and workspace data override cacheable upstream headers", async () => {
  for (const path of ["api/bots", "api/web/poll", ".well-known/openmausbot/environment"]) {
    for (const status of [200, 401, 503]) {
      const req=new Request(root+path);
      const res=searchPolicy(req, new Response("fixture", {status, headers:{"cache-control":"public, max-age=3600"}}));
      assert.equal(res.status,status);
      assert.equal(await res.text(),"fixture");
      assert.equal(res.headers.get("cache-control"),"private, no-store");
      assert.equal(res.headers.get("x-robots-tag"),"noindex, nofollow");
      assert.equal(res.headers.get("x-content-type-options"),"nosniff");
      assert.equal(res.headers.get("referrer-policy"),"no-referrer");
      assert.equal(res.headers.get("strict-transport-security"),"max-age=31536000");
    }
  }
});
test("discovery stays public without exposing any account routes", async () => {
  const req = new Request(root);
  const robots = await searchFile(req,"/robots.txt").text();
  const lines = robots.trimEnd().split("\n");
  const proof = lines.pop();
  assert.deepEqual(lines.filter(Boolean), ["User-agent: *", "Disallow: /api/", "Sitemap: "+root+"sitemap.xml"]);
  assert.match(proof, /^#DaumWebMasterTool:/);
  assert.equal(createHash("sha256").update(proof).digest("hex"), "225bb1ff4ea302e48df80b61b0ecff91afde2243de61fe5284fba2ec9c4f7009");
  const head = searchFile(new Request(root, { method: "HEAD" }), "/robots.txt");
  assert.equal(head.body, null);
  assert.match(head.headers.get("content-type"), /^text\/plain/);
  const xml=await searchFile(req,"/sitemap.xml").text();
  assert.deepEqual([...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map(m=>m[1]),[root]);
});
