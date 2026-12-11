// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { generatedComposerNotice } from "../cloudflare/control-plane/inbox/public/twin-generated-notice.js";
import { groupTwin, groupTwinInviteSuggestion } from "../cloudflare/control-plane/inbox/public/group-twin.js";
import { installExactReview } from "../cloudflare/control-plane/inbox/public/twin-exact.js";

const el = (id) => document.getElementById(id);
const t = (key) => key;
const provider = { name: "Provider", model: "Model", destination: "https://example.test" };
const flush = () => new Promise(setImmediate);

function mountComposer(api) {
  document.body.innerHTML = `
    <p id="generated-notice" hidden></p>
    <div id="group-twin-ask" hidden><button id="ask-group-twin"></button></div>
    <textarea id="draft" maxlength="8000"></textarea>`;
  const me = { id: "owner", generatedAnswer: true };
  let room = "group-a";
  const composer = generatedComposerNotice({ api, me: () => me, room: () => room, el, t });
  const input = (text) => {
    el("draft").value = text;
    el("draft").dispatchEvent(new Event("input", { bubbles: true }));
  };
  return { composer, input, changeRoom: (next) => { composer.reset(); room = next; } };
}

it("opts in to delegated notices and only sends consent for an explicit leading ASCII-space mention", async () => {
  const api = vi.fn().mockResolvedValue({ notice: { id: "group-notice", provider, delegatedGroup: true } });
  const { composer, input } = mountComposer(api);
  await composer.refresh();
  expect(api).toHaveBeenCalledWith("twin-generated?notice=group-a&delegatedGroup=1&mandate=1");
  expect(el("generated-notice").textContent).toBe("personalInbox.groupTwinProviderNotice");

  for (const text of ["Ordinary message", "Try @Twin now", "@Twins why?", "@Twin\twhy?", "@Twin "]) {
    input(text);
    expect(composer.forDraft()).toBeUndefined();
  }
  input("@aI tWiN Why?");
  expect(composer.forDraft()).toBe("group-notice");
});

it("preserves the question and requires the sender to reselect @Twin after the notice changes", async () => {
  const api = vi.fn()
    .mockResolvedValueOnce({ notice: { id: "first", provider, delegatedGroup: true } })
    .mockResolvedValueOnce({ notice: { id: "second", provider, delegatedGroup: true } })
    .mockResolvedValueOnce({ notice: null });
  const { composer, input, changeRoom } = mountComposer(api);
  await composer.refresh();
  input("Where is the synthetic manual?");
  el("ask-group-twin").click();
  expect(el("draft").value).toBe("@Twin Where is the synthetic manual?");
  expect(composer.forDraft()).toBe("first");
  await composer.refresh();
  expect(composer.needsConfirmation(el("draft").value)).toBe(true);
  expect(composer.forDraft()).toBeUndefined();
  el("ask-group-twin").click();
  expect(composer.forDraft()).toBe("second");

  changeRoom("group-b");
  expect(composer.forDraft()).toBeUndefined();
  await composer.refresh();
  expect(el("group-twin-ask").hidden).toBe(true);
});

const mandate = { name: "Route support requests", instructions: "Find the team responsible for this request.", context: "recent", approval: "each-step" };

it.each([
  [undefined, "groupTwinApprovalNotice", "groupTwinApprove", "generated-delegated-group-v6"],
  [mandate, "groupMissionTerms", "groupMissionApprove", "generated-group-mandate-v7"],
])("binds second approval to the stamped group with mission '%j'", async (mission, notice, action, purpose) => {
  document.body.innerHTML = `
    <details id="twin-generated" open><summary>Generated</summary>
      <button id="generated-check"></button><div id="generated-terms"></div><p id="generated-status"></p>
    </details>`;
  const me = { id: "owner", email: "owner@example.test" };
  const grant = { id: "grant", provider: { ...provider, delegatedGroup: true, ...(mission && { mandate: mission }) }, rooms: ["group-a.seat"], expires: 60_000, count: 0, reviewer: true };
  const api = vi.fn(async (path, body) => {
    if (path.endsWith("?rooms=1")) return { owner: me.id, rooms: [{ kind: "group", id: "group-a", ref: "group-a", delegatedRef: "group-a.seat", title: "Synthetic group" }] };
    if (body?.action === "inspect") return { id: grant.id, review: "review" };
    if (body?.action === "approve") grant.enabled = true;
    return { owner: me.id, grant, now: 0 };
  });
  const reset = installExactReview({ api, me: () => me, t, el, generated: true });
  try {
    el("generated-check").click();
    await flush();
    expect(el("generated-terms").textContent).toContain("personalInbox." + notice);
    if (mission) expect(el("generated-terms").textContent).toContain(mission.instructions);
    expect(el("generated-terms").textContent).toContain("Synthetic group");
    const approve = [...el("generated-terms").querySelectorAll("button")].find(button => button.textContent === "personalInbox." + action);
    expect(approve).toBeDefined();
    approve.click();
    await flush();
    expect(api).toHaveBeenCalledWith("twin-generated", { owner: me.id, id: grant.id, action: "approve", review: "review", purpose });
  } finally {
    el("twin-generated").remove();
    reset();
  }
});

it("offers a separate invitation after typing @Twin and preserves the draft across denied or stale room access", async () => {
  document.body.innerHTML = `<textarea id="draft"></textarea><button id="invite" hidden>Invite</button>`;
  const pending = Promise.withResolvers();
  const api = vi.fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ canInvite: false, twin: null })
    .mockResolvedValueOnce({ canInvite: true, twin: null })
    .mockResolvedValueOnce({});
  const draft = el("draft"), control = el("invite");
  let target = { id: "old-group", account: "owner" };
  groupTwinInviteSuggestion({
    draft, control, group: () => target, api, refresh: vi.fn(), status: vi.fn(), fail: vi.fn(), t,
  });
  const input = (text) => { draft.value = text; draft.dispatchEvent(new Event("input")); };
  input("@");
  target = { ...target, id: "group" };
  pending.resolve({ canInvite: true, twin: null });
  await flush();
  expect(control.hidden).toBe(true);

  input("@t");
  await flush();
  expect(control.hidden).toBe(true);
  input("@Twin");
  await flush();
  expect(control.hidden).toBe(false);
  expect(api).toHaveBeenCalledTimes(3);
  control.click();
  await flush();
  expect(api).toHaveBeenLastCalledWith("rooms/group/twin", { action: "invite", actor: "owner" });
  expect(draft.value).toBe("");
  expect(control.hidden).toBe(true);
});

it("removes only the invited Twin seat rendered in group details", async () => {
  const api = vi.fn().mockResolvedValue({ twin: { email: "qa@example.test", stamp: "first-seat" }, canRemove: true });
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const panel = groupTwin({
    room: { id: "group" }, actor: "owner", node, api, refresh: vi.fn(), active: () => true, status: vi.fn(), t,
    button: (text, onclick) => Object.assign(node("button", text), { onclick }),
  });
  document.body.replaceChildren(panel);
  panel.open = true;
  panel.ontoggle();
  await flush();
  panel.querySelector("button").click();
  await flush();
  expect(api).toHaveBeenLastCalledWith("rooms/group/twin", { action: "remove", actor: "owner", stamp: "first-seat" });
});

it("lets a member grant or withdraw only their own history for the displayed mission", async () => {
  const mission = { ...mandate, id: "mission", provider, historyAllowed: false };
  const api = vi.fn(async (_route, body) => {
    if (body?.action === "history") mission.historyAllowed = body.enabled;
    return { twin: { email: "qa@example.test", stamp: "first-seat" }, canRemove: false, mandate: mission };
  });
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const panel = groupTwin({
    room: { id: "group" }, actor: "member", node, api, refresh: vi.fn(), active: () => true, status: vi.fn(), t,
    button: (text, onclick) => Object.assign(node("button", text), { onclick }),
  });
  document.body.replaceChildren(panel);
  panel.open = true;
  panel.ontoggle();
  await flush();
  expect(panel.textContent).toContain(mission.instructions);
  expect(panel.textContent).toContain("personalInbox.groupMissionContextRecent");
  const control = () => panel.querySelector("button");
  expect(control().textContent).toBe("personalInbox.groupMissionHistoryAllow");
  control().click();
  await flush();
  expect(api).toHaveBeenCalledWith("rooms/group/twin", { action: "history", actor: "member", grant: "mission", enabled: true });
  expect(control().textContent).toBe("personalInbox.groupMissionHistoryStop");
  control().click();
  await flush();
  expect(api).toHaveBeenCalledWith("rooms/group/twin", { action: "history", actor: "member", grant: "mission", enabled: false });
});

it("asks for only the selected handle and never reuses a different provider notice", async () => {
  const firstLookup = Promise.withResolvers();
  const api = vi.fn()
    .mockResolvedValueOnce({ notice: null })
    .mockReturnValueOnce(firstLookup.promise)
    .mockResolvedValueOnce({ notice: { id: "second-token", provider, delegatedGroup: true, handle: "second" } });
  const { composer, input } = mountComposer(api);
  await composer.refresh();

  input("@Twin.TigerThong Question?");
  expect(composer.forDraft()).toBeUndefined();
  expect(api).toHaveBeenLastCalledWith("twin-generated?notice=group-a&delegatedGroup=1&mandate=1&handle=tigerthong");
  input("@Twin.SECOND Other question?");
  firstLookup.resolve({ notice: { id: "stale-token", provider, delegatedGroup: true, handle: "tigerthong" } });
  await flush();
  expect(api).toHaveBeenLastCalledWith("twin-generated?notice=group-a&delegatedGroup=1&mandate=1&handle=second");
  expect(el("ask-group-twin").textContent).toBe("personalInbox.groupTwinAskNamed");
  expect(composer.forDraft()).toBeUndefined();
  el("ask-group-twin").click();
  expect(el("draft").value).toBe("@Twin.SECOND Other question?");
  expect(composer.forDraft()).toBe("second-token");
});

it("lists matching Twin handles to a regular group member and inserts the selected token", async () => {
  document.body.innerHTML = `<textarea id="draft"></textarea><div id="choices"></div><button id="invite" hidden>Invite</button>`;
  const draft = el("draft"), control = el("invite"), choices = el("choices");
  const api = vi.fn().mockResolvedValue({ twins: [
    { owner: "first-owner", handle: "tigerthong" },
    { owner: "second-owner", handle: "second" },
  ], canInviteMyTwin: false });
  const suggest = groupTwinInviteSuggestion({
    draft, control, choices, group: () => ({ id: "group", account: "member" }), api, refresh: vi.fn(),
    status: vi.fn(), fail: vi.fn(), t,
  });
  const input = (text) => { draft.value = text; draft.dispatchEvent(new Event("input")); };
  input("@");
  await flush();
  expect([...choices.children].map(node => node.textContent)).toEqual(["@Twin.tigerthong", "@Twin.second"]);
  expect(control.hidden).toBe(true);
  input("@Twin.se");
  await flush();
  expect(choices.children).toHaveLength(1);
  expect(suggest.focusSuggestion()).toBe(true);
  expect(document.activeElement.textContent).toBe("@Twin.second");
  document.activeElement.click();
  expect(draft.value).toBe("@Twin.second ");
  expect(choices.children).toHaveLength(0);
});

it("asks a manager to claim their handle from the composer and submits it with their identity", async () => {
  document.body.innerHTML = `<textarea id="draft"></textarea><button id="invite" hidden>Invite</button>`;
  const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const api = vi.fn().mockResolvedValue({ twins: [], canInviteMyTwin: true, ownHandle: null });
  const panel = groupTwin({
    room: { id: "group" }, actor: "owner", node, api, refresh: vi.fn(), active: () => true, status: vi.fn(), fail: vi.fn(), t,
    button: (text, onclick) => Object.assign(node("button", text), { onclick }),
  });
  document.body.append(panel);
  const draft = el("draft"), control = el("invite");
  groupTwinInviteSuggestion({
    draft, control, group: () => ({ id: "group", account: "owner" }), api, refresh: vi.fn(),
    status: vi.fn(), fail: vi.fn(), openInvite: () => panel.focusInvite(), t,
  });
  draft.value = "@Twin";
  draft.dispatchEvent(new Event("input"));
  await flush();
  control.click();
  panel.ontoggle();
  await flush();
  expect(api.mock.calls.every(([,body]) => body === undefined)).toBe(true);
  const handle = panel.querySelector("input");
  expect(document.activeElement).toBe(handle);
  handle.value = "TigerThong";
  panel.querySelector("form").requestSubmit();
  await flush();
  expect(api).toHaveBeenLastCalledWith("rooms/group/twin", { action:"invite", actor:"owner", handle:"tigerthong" });
});
