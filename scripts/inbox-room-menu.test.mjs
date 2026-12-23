// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { roomMenu } from "../cloudflare/control-plane/inbox/public/inbox-room-menu.js";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({ language: "en", t: key => key }));
vi.mock("../cloudflare/control-plane/inbox/public/inbox-select.js", () => ({ inboxSelect: vi.fn() }));

it("keeps the group action under the pointer on join and closes it when admin access changes", () => {
  document.body.innerHTML = `
    <div><span id="title">Design team</span></div><span id="room-meta"></span>
    <details id="room-options"><summary><svg><use></use></svg></summary><span class="retention"></span></details>
    <div id="room-avatar"></div><div id="info-avatar"></div><div id="info-title"></div>
    <div id="info-count"></div><div id="room-tabs"></div><div id="room-results"></div>
    <div id="members"></div><input id="member-filter"><button id="room-find"></button>
    <button id="invite-bot"></button><button id="open-group-bots"></button>`;
  const el = id => document.getElementById(id);
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const button = (text, onclick) => Object.assign(node("button", text), { onclick });
  const actions = roomMenu({ el, node, button, icon: () => node("span", ""), current: () => "team", senders: () => [] });
  const update = (revision, admin, members) => actions.update(
    { id: "team", kind: "group", admin, revision },
    { group: { ttlDays: 30 }, members, posts: [] }, { id: "me" },
  );
  const more = document.querySelector("summary");
  update(1, true, ["me", "alex"]);
  const entry = node("li", "Renée · Remove");
  entry.dataset.search = "Renée @alex";
  el("members").append(entry);
  const filter = el("member-filter");
  for (const [term,hidden] of [["alex",true], ["@alex",false], ["@renee",false], ["@remove",true], ["",false]]) {
    filter.value = term;
    filter.oninput();
    expect(entry.hidden).toBe(hidden);
  }
  more.click();
  const menu = document.querySelector("dialog");
  const bots = [...menu.querySelectorAll("button")].find(b => b.textContent === "personalInbox.bots");
  update(2, true, ["me", "alex", "lee"]);
  expect(menu.open).toBe(true);
  expect(bots.isConnected).toBe(true);
  const showBots = vi.fn();
  el("open-group-bots").onclick = showBots;
  bots.click();
  expect(showBots).toHaveBeenCalledOnce();
  el("room-options").open = false;
  more.click();
  expect(menu.textContent).toContain("personalInbox.edit");
  update(3, false, ["me", "alex", "lee"]);
  expect(menu.open).toBe(false);
  more.click();
  expect(menu.textContent).not.toContain("personalInbox.edit");
  actions.reset();
  document.body.replaceChildren();
});
