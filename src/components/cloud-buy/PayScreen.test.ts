import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { PayScreen } from "./PayScreen";

const pay = (trialDays?: number) => renderToStaticMarkup(createElement(PayScreen, {
  plan: "team", offer: { plans: [{ tier: "team", label: "Team", amount: 4000, ...(trialDays ? { trialDays } : {}) }], recommended: "team" }, browser: "checkout", late: false, link: false,
  email: null, busy: false, copied: false, failed: false, onReopen: vi.fn(), onCopy: vi.fn(), onChangePlan: vi.fn(),
}));

it("says a 1-day trial in the singular, and other lengths as they read", () => {
  expect(pay(1)).toContain("Team · free for 1 day · $0.00 due now · monthly billing starts unless you cancel before the trial ends");
  expect(pay(3)).toContain("Team · free for 3 days · $0.00 due now · monthly billing starts unless you cancel before the trial ends");
  for (const days of [1, 3, undefined]) expect(pay(days)).toContain("Team · $40/month + tax");
  expect(pay()).not.toContain("free for");
});
