// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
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
  await vi.waitFor(() => expect(panel.querySelector("form")).toBeTruthy());
  const form = panel.querySelector("form");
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
