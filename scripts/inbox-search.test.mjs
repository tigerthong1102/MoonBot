// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { matchingRooms, groupSuggestions } from "../cloudflare/control-plane/inbox/public/inbox-suggestions.js";
import { contactTarget, messageSearch } from "../cloudflare/control-plane/inbox/public/inbox-search.js";

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

function fixture(publicSearch = false) {
  vi.useFakeTimers();
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const button = (text, action) => Object.assign(node("button", text), { onclick: action });
  const api = vi.fn(), openContact = vi.fn(), openPost = vi.fn();
  const room = { id: "team", state: "active", title: "Design team", afterSeq: 0 };
  const openGroup = vi.fn();
  const search = messageSearch({
    openGroup: publicSearch ? openGroup : undefined, api, openContact, openPost, node, button, icon: () => node("i", ""), t: key => key,
    roomName: r => r.title, hidePreview: r => r.hidden,
  });
  const render = (term, rooms = [room], scope = "all") => document.body.replaceChildren(...search.render({id:"a"}, rooms, term, "en", scope));
  return { search, render, api, openContact, openPost, openGroup, room };
}

it("offers an explicit contact action without creating chats or sending invitations while typing", () => {
  const { render, api, openContact } = fixture();
  expect(contactTarget(" Demo_User ")).toBe("@Demo_User");
  expect(contactTarget("@demo@example.test")).toBe("demo@example.test");
  for (const target of ["@sample-1","demo@example.test"]) {
    render(target.startsWith("@") ? target : "@"+target, []);
    expect(api).not.toHaveBeenCalled();
    document.querySelector(".search-contact").click();
    expect(openContact).toHaveBeenLastCalledWith(target);
  }
  render("@sample-1", [{id:"chat", kind:"direct", title:"@sample-1", state:"active"}]);
  expect(document.querySelector(".search-contact")).toBeNull();
  expect(openContact).toHaveBeenCalledTimes(2);
});

it("drops delayed results from another query and clears account-scoped results on logout", async () => {
  const { search, render, api } = fixture();
  const page = { hits: [{ seq: 8, room: "team", created: Date.now(), snippet: "Old response" }] };
  let complete;
  api.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  render("old response");
  await vi.advanceTimersByTimeAsync(350);
  const signal = api.mock.calls[0][2];
  render("new response");
  expect(signal.aborted).toBe(true);
  complete(page);
  await vi.advanceTimersByTimeAsync(0);
  expect(document.querySelector("[data-match]")).toBeNull();
  api.mockResolvedValueOnce({hits:[{...page.hits[0],snippet:"New response"}]});
  await vi.advanceTimersByTimeAsync(350);
  expect(document.querySelector("[data-match]").textContent).toContain("New response");
  search.clear();
  render("");
  expect(document.body.textContent).toBe("");
});

it("respects membership, private previews, history revisions, selected post and expiry", async () => {
  const { render, api, openPost, room } = fixture();
  const hit = { seq: 12, room: "team", created: Date.now(), expiresAt: Date.now()+800, snippet: "Private text" };
  api.mockResolvedValue({hits:[hit, {...hit, room:"left"}]});
  render("Private text", [{...room, hidden:true},{id:"left",state:"pending"}]);
  await vi.advanceTimersByTimeAsync(350);
  expect(document.querySelectorAll("[data-match]")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("Private text");
  document.querySelector("[data-match]").click();
  expect(openPost).toHaveBeenCalledWith("team",12,"Private text");
  render("Private text", [{...room, historyRevision:1}]);
  expect(document.querySelector("[data-match]")).toBeNull();
  await vi.advanceTimersByTimeAsync(350);
  expect(document.body.textContent).toContain("Private text");
  await vi.advanceTimersByTimeAsync(120);
  expect(document.querySelector("[data-match]")).toBeNull();
});

it("continues past a page of nonmatching Unicode messages without losing the cursor", async () => {
  const { render, api } = fixture();
  api.mockResolvedValueOnce({ hits: [], more: true, nextBefore: 42 })
    .mockResolvedValueOnce({ hits: [{ room: "team", seq: 21, created: Date.now(), snippet: "ÉTÉ.pdf" }] });
  render("été");
  await vi.advanceTimersByTimeAsync(350);
  await document.querySelector(".post-results button").onclick();
  expect(api.mock.calls[1][1]).toEqual({ query: "été", before: 42 });
  expect(document.querySelector("[data-match]").textContent).toContain("ÉTÉ.pdf");
});

it("keeps the contact action clear when there is no matching message", async () => {
  const { render, api, openContact } = fixture();
  api.mockResolvedValue({ hits: [] });
  render("@new@example.test");
  await vi.advanceTimersByTimeAsync(350);
  expect(document.querySelector(".post-results")).toBeNull();
  expect(document.body.textContent).not.toContain("chat.find.noResults");
  document.querySelector(".search-contact").click();
  expect(openContact).toHaveBeenCalledWith("new@example.test");
  render("unrelated words");
  await vi.advanceTimersByTimeAsync(350);
  expect(document.body.textContent).toContain("chat.find.noResults");
});

it("keeps older pages reachable when the last visible result expires", async () => {
  const { render, api, openPost } = fixture();
  const hit = { seq: 42, room: "team", created: Date.now(), snippet: "Release" };
  api.mockResolvedValueOnce({ hits: [{ ...hit, expiresAt: Date.now() + 500 }], more: true });
  api.mockResolvedValueOnce({ hits: [{ ...hit, seq: 25 }] });
  render("release");
  await vi.advanceTimersByTimeAsync(510);
  expect(document.querySelector(".post-results").hidden).toBe(false);
  await document.querySelector(".post-results button").onclick();
  expect(api.mock.calls[1][1]).toEqual({query: "release", before: 42});
  document.querySelector("[data-match]").click();
  expect(openPost).toHaveBeenCalledWith("team", 25, "release");
});

it("only searches identities with a leading @ and keeps group names separate", () => {
  const person = {id:"person",kind:"direct",name:"River",chatHandle:"@river123"};
  const twin = {id:"twin",kind:"direct",name:"Riverside",chatHandle:"@AITwin.river123"};
  const group = {id:"team",kind:"group",name:"River"};
  const search = (q,scope="all") => matchingRooms([group,twin,person],q,scope,r=>r.name);
  expect(search("river")).toEqual([group]);
  expect(search("river","messages")).toEqual([]);
  expect(search("@river")).toEqual([person,twin]);
  expect(search("@river123","people")).toEqual([person]);
  expect(search("@river123","bots")).toEqual([twin]);
  expect(search("@AITwin.ri")).toEqual([twin]);
  const member = {kind:"person",name:"Đức",room:"team",address:"@account"};
  const contacts = [member, {...member,room:"left"}, {...member,address:"@river123"}];
  expect(groupSuggestions(contacts,[group,person],"people","@duc",r=>r.name)).toEqual([member]);
});

it("never sends @ searches to message history or the public group directory", async () => {
  const {api,render,room} = fixture();
  api.mockResolvedValue({contacts:[]});
  render("@alice",[{...room,kind:"group"}]);
  await vi.advanceTimersByTimeAsync(400);
  expect(api).toHaveBeenCalledExactlyOnceWith("rooms/contacts",undefined,expect.any(AbortSignal));
  render("alice",[room]);
  expect(document.querySelector(".search-contact")).toBeNull();
  render("alice@example.test",[room]);
  expect(document.querySelector(".search-contact")).toBeNull();
});

it("shows public matches even before a first chat and previews only on selection", async () => {
  const {api,openGroup,render} = fixture(true);
  api.mockResolvedValue({groups:[{title:"Launch club",token:"invite",members:2}]});
  render("Launch",[]);
  await vi.advanceTimersByTimeAsync(350);
  expect(api).toHaveBeenCalledExactlyOnceWith("groups",{search:"Launch"},expect.any(AbortSignal));
  expect(document.body.textContent).not.toContain("personalInbox.noMatches");
  expect(openGroup).not.toHaveBeenCalled();
  const row = document.querySelector(".post-results button");
  expect(row.textContent).toContain("Launch club");
  row.click();
  expect(openGroup).toHaveBeenCalledExactlyOnceWith("invite");
  render("@Launch",[]);
  row.click();
  expect(openGroup).toHaveBeenCalledTimes(1);
});

it("only queries the selected source and drops late directory results", async () => {
  const {api,render,room} = fixture(true);
  let finish;
  api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  render("Launch",[room],"groups");
  await vi.advanceTimersByTimeAsync(350);
  expect(api).toHaveBeenCalledExactlyOnceWith("groups",{search:"Launch"},expect.any(AbortSignal));
  render("Launch",[room],"messages");
  expect(api.mock.calls[0][2].aborted).toBe(true);
  finish({groups:[{title:"Launch club",token:"invite",members:2}]});
  api.mockResolvedValueOnce({hits:[]});
  await vi.advanceTimersByTimeAsync(350);
  expect(api).toHaveBeenCalledTimes(2);
  expect(api.mock.calls[1][0]).toBe("rooms/search");
  expect(document.body.textContent).not.toContain("Launch club");
});
