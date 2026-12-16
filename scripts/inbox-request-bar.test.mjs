// @vitest-environment happy-dom
import { afterAll, beforeAll, expect, it, vi } from "vitest";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({ t: key => key }));
let renderRequest;

beforeAll(async () => {
  document.body.innerHTML = '<dialog id="safety-confirm"><a id="safety-download"></a></dialog>';
  ({renderRequest} = await import("../cloudflare/control-plane/inbox/public/inbox-safety.js"));
});
afterAll(() => document.body.replaceChildren());

function setup() {
  const actions = document.createElement("div");
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const button = (label, onclick) => Object.assign(node("button", label), { onclick });
  const hide = vi.fn(), report = vi.fn(), accept = vi.fn();
  const render = (requestBanner, kind = "direct") => renderRequest(actions, { kind, requestBanner, firstText: "Hi" }, {
    node, button, icon: name => node("span", name), hide,
    act: (label, route) => button(label, route === "accept" ? accept : null),
    report: () => button("Report", report),
  });
  return {actions,render,hide,report,accept};
}

it("keeps reporting available after dismissing a new request bar without responding", () => {
  const {actions, render, hide, report, accept} = setup();
  render("normal");
  expect(actions.firstElementChild.className).toBe("request-bar");
  const close = actions.querySelector(".request-dismiss");
  expect(close.getAttribute("aria-label")).toBe("personalInbox.hideReportBar");
  close.click();
  expect(hide).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
  expect(accept).not.toHaveBeenCalled();
  render("hidden");
  expect(actions.querySelector(".request-bar")).toBeNull();
  expect(actions.querySelector("blockquote").textContent).toBe("Hi");
  actions.querySelector("details button:last-child").click();
  expect(report).toHaveBeenCalledOnce();
});

it("surfaces a warning above the message and clears it when the next request is a group", () => {
  const {actions,render,report} = setup();
  render("warning");
  expect(actions.firstElementChild.querySelector('[role="status"]').textContent).toBe("personalInbox.possibleSpam");
  expect(actions.querySelector(".request-dismiss")).toBeNull();
  actions.querySelector(".request-report").click();
  expect(report).toHaveBeenCalledOnce();
  render(null, "group");
  expect(actions.querySelector(".request-bar, .request-options")).toBeNull();
  expect(actions.textContent).toContain("personalInbox.join");
});
