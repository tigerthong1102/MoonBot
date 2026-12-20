import assert from "node:assert/strict";
import test from "node:test";
import {
  checkoutActionLabel,
  checkoutDestination,
  checkoutPendingCopy,
  checkoutProviderName,
  checkoutResumeLabel,
} from "./dodo-checkout-ui.js";

test("Dodo Test hosted checkout accepts only its exact HTTPS sandbox session URL", () => {
  assert.equal(
    checkoutDestination("https://test.checkout.dodopayments.com/session/cks_test_abc-123", "dodo", "sandbox"),
    "https://test.checkout.dodopayments.com/session/cks_test_abc-123",
  );
  for (const url of [
    "http://test.checkout.dodopayments.com/session/cks_test_abc",
    "https://test.checkout.dodopayments.com.evil.example/session/cks_test_abc",
    "https://test.checkout.dodopayments.com@evil.example/session/cks_test_abc",
    "https://user@test.checkout.dodopayments.com/session/cks_test_abc",
    "https://checkout.dodopayments.com/session/cks_live_abc",
    "https://test.checkout.dodopayments.com/session/not-cks_abc",
    "https://test.checkout.dodopayments.com/session/cks_test_abc?next=elsewhere",
    "javascript:alert(1)",
  ]) {
    assert.throws(() => checkoutDestination(url, "dodo", "sandbox"), /Checkout could not open/);
  }
});

test("live Dodo uses its separate exact HTTPS checkout origin", () => {
  const url = "https://checkout.dodopayments.com/session/cks_live_abc-123";
  assert.equal(checkoutDestination(url, "dodo", "live"), url);
  assert.throws(
    () => checkoutDestination("https://test.checkout.dodopayments.com/session/cks_test_abc", "dodo", "live"),
    /Checkout could not open/,
  );
});

test("Paddle checkout destinations retain the existing response URL", () => {
  const url = "https://checkout.paddle.com/session/abc";
  assert.equal(checkoutDestination(url, "paddle", "live"), url);
});

test("isolated pricing action fixture identifies Dodo Test and live Dodo separately", () => {
  const english = (_vi, en) => en;
  assert.equal(checkoutProviderName("dodo", "sandbox"), "Dodo Test");
  assert.equal(checkoutProviderName("dodo", "live"), "Dodo");
  assert.equal(checkoutActionLabel({ billingProvider: "dodo", environment: "sandbox", restart: false, t: english }), "Choose plan with Dodo Test");
  assert.equal(checkoutActionLabel({ billingProvider: "dodo", environment: "live", restart: false, t: english }), "Choose plan with Dodo");
  assert.equal(checkoutActionLabel({ billingProvider: "dodo", environment: "live", restart: true, t: english }), "Resubscribe with Dodo");
  assert.equal(checkoutActionLabel({ billingProvider: "paddle", restart: false, t: english }), "Choose plan via Paddle");
  assert.equal(checkoutActionLabel({ billingProvider: "dodo", environment: "sandbox", restart: false, t: (vi) => vi }), "Chọn gói qua Dodo Test");
  assert.equal(checkoutResumeLabel({ billingProvider: "dodo", environment: "sandbox", t: english }), "Continue with Dodo Test only if unpaid");
});

test("Dodo pending and returned checkout copy prevents repeat payment and offers refresh guidance", () => {
  const pending = checkoutPendingCopy({
    billingProvider: "dodo",
    environment: "sandbox",
    plan: "Starter",
    t: (_vi, en) => en,
  });
  assert.match(pending.title, /Starter · Dodo Test/);
  assert.match(pending.waiting, /refresh automatically/);
  assert.match(pending.waiting, /Do not pay again/);
  assert.match(pending.advice, /Select Refresh/);
  assert.match(pending.advice, /do not pay again/);
});
