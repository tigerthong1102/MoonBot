// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { groupControls } from "../cloudflare/control-plane/inbox/public/group-controls.js";
import { groupBots } from "../cloudflare/control-plane/inbox/public/group-bots.js";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({ language: "en", t: key => key }));
vi.mock("../cloudflare/control-plane/inbox/public/inbox-select.js", () => ({
  inboxSelect: () => {
    const select = document.createElement("select");
    return { select, wrapper: select };
  },
}));

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("reviews a draft before sharing just the edited topic with two distinct bots", async () => {
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  vi.stubGlobal("Option", function Option(text, value) { return Object.assign(node("option", text), { value }); });
  const draft = node("textarea", "");
  draft.id = "draft";
  draft.value = "Private working notes";
  const api = vi.fn().mockResolvedValue({ bots: [{ id: "one" }, { id: "two" }] });
  const panel = groupBots({
    room: { id: "project" }, me: { id: "owner" }, writable: true, api, node,
    button: (text, onclick) => Object.assign(node("button", text), { type: "button", onclick }),
    refresh: vi.fn(), status: vi.fn(),
  });
  document.body.append(draft, panel);
  panel.open = true;
  await vi.waitFor(() => expect(panel.querySelector("form:not(.bot-create)")).toBeTruthy());
  const form = panel.querySelector("form:not(.bot-create)");
  const [use, start] = form.querySelectorAll("button");
  const topic = form.querySelector("textarea");
  expect(start.disabled).toBe(true);
  use.click();
  expect(topic.value).toBe(draft.value);
  topic.value = "When should we launch?";
  topic.dispatchEvent(new Event("input"));
  const second = form.querySelectorAll("select")[1];
  second.value = "one";
  form.dispatchEvent(new Event("change"));
  expect(start.disabled).toBe(true);
  second.value = "two";
  form.dispatchEvent(new Event("change"));
  expect(start.disabled).toBe(false);
  expect(api).toHaveBeenCalledTimes(1);
  start.click();
  start.click();
  expect(api).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenLastCalledWith("rooms/project/bots", {
    action: "start", round: expect.any(String), first: "one", second: "two", topic: topic.value, locale: "en",
  });
  expect(draft.value).toBe("Private working notes");
});

it("keeps the intended participant menu open across a poll and rechecks moderation rights", () => {
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const detail = {
    group: { owner: "owner" }, requests: [], bans: [],
    members: [{ id: "one", email: "member@example.test" }],
    bots: [{ id: "one", name: "Planner", owner: "member@example.test" }],
  };
  const render = (admin, expanded) => groupControls({
    room: { id: "team", admin }, detail, me: { id: "moderator" }, expanded, node,
    button: text => node("button", text),
  }).list;
  const first = render(true);
  const participant = first.querySelector("details");
  participant.open = true;
  const expanded = new Set([participant.dataset.participant]);
  detail.members.unshift({ id: "two", email: "second@example.test" });
  const next = render(true, expanded);
  expect([...next.querySelectorAll("details")].map(menu => menu.open)).toEqual([false, true, false]);
  expect(render(false, expanded).querySelector("details")).toBeNull();
});
