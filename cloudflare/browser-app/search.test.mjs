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
  assert.match(robots,/Disallow: \/api\//);
  assert.ok(robots.includes("Sitemap: "+root+"sitemap.xml"));
  const xml=await searchFile(req,"/sitemap.xml").text();
  assert.deepEqual([...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map(m=>m[1]),[root]);
});
