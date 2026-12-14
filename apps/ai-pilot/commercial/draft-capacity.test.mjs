import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inferenceFixture, routeFixture } from "./inference-fixture.mjs";
import { models, canonical } from "./model-routes.mjs";

const model = models[0];
const text = JSON.stringify(Array(2280).fill("ab"));
const draft = (ai) => ai.draft("a", { id: randomUUID(), model, text }, async () => {});

test("a fixed route with room for an escaped draft reserves the complete provider input", async () => {
  const { ai, s, calls } = inferenceFixture();
  assert.equal((await draft(ai)).cost, 4);
  const { held } = s.get("SELECT held FROM allocations WHERE owner='a'");
  assert.ok(held > 15000 + 2 * 768);
  assert.equal(calls.length, 1);
  assert.equal(s.current("a").spent, 4);
  assert.equal(s.current("a").pending, 0);
});

for (const limit of ["model context", "provider context", "prompt cap"]) {
  test("an escaped draft respects the " + limit + " before provisioning or billing", async () => {
    const { ai, s, calls, options, keys } = inferenceFixture();
    options.endpoint = routeFixture(model);
    const endpoint = options.endpoint.endpoints[0];
    if (limit === "provider context") endpoint.context_length = 16384;
    if (limit === "prompt cap") endpoint.max_prompt_tokens = 15000;
    if (limit === "model context")
      options.rows = [
        { id: model, canonical_slug: canonical(model), context_length: 16384, pricing: endpoint.pricing },
      ];
    await assert.rejects(draft(ai), /invalid_work/);
    assert.equal(keys.length, 0);
    assert.equal(calls.length, 0);
    assert.equal(s.current("a").spent, 0);
    assert.equal(s.current("a").pending, 0);
  });
}
