// Regression gate for route drift, using actual companion deny-by-default policy.
// Run under Node >=24. It proves route policy, not production readiness.
import fs from "node:fs";
import assert from "node:assert/strict";
import { denyReason } from "../companion/src/routes.ts";

const {schemaVersion, default: fallback, actions} = JSON.parse(fs.readFileSync(new URL("../shared/mobile-capabilities.json", import.meta.url)));
assert.equal(schemaVersion, 1);
assert.equal(fallback, "deny");
assert.equal(new Set(actions.map(a => a.id)).size, actions.length, "duplicate action ID");
for (const action of actions) {
  for (const field of ["id", "permission", "account", "paired", "cloud", "device"]) assert.ok(action[field], action.id + " missing " + field);
  for (const route of action.routes) {
    assert.equal(denyReason({...route, authenticated: true}) === null, route.pairedAllowed, action.id + ": route drift " + route.path);
    assert.notEqual(denyReason({...route, authenticated: false}), null, action.id + ": unpaired access " + route.path);
  }
  if (action.paired === "patch") assert.ok(action.nativeEntry && action.routes.length);
}
console.log("Mobile capability policy checks passed:", actions.length, "actions");
