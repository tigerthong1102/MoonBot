import test from "node:test";
import assert from "node:assert/strict";
import { pilotAccountOrigin } from "../pilot-account-origin.mjs";

test("the pilot never defaults to the upstream operator or shares an account outside the configured HTTPS origin", () => {
  for (const value of [
    undefined, "", "http://localhost", "https://accounts.openmausbot.com", "https://OPENMAUSBOT.COM.",
    "https://account.mausbot.cloud:8443", "https://mausbot.com", "https://demo.mausbot.page",
    "https://a:b@accounts.example.org", "https://accounts.example.org/pilot", "https://accounts.example.org/?v=1",
  ]) assert.equal(pilotAccountOrigin(value), "", value);
  assert.equal(pilotAccountOrigin("https://accounts.example.org/"), "https://accounts.example.org");
});
