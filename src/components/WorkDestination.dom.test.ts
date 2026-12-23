// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDraft, getDraftAttachments, restoreComposerDraft } from "@/lib/drafts";
import { mentionPicksFor } from "@/lib/mention-picks";
import { initialState, type Bot, type Group } from "@/state/store";
import { StoreContext, type StoreValue } from "@/state/store-context";
import { RoomSkills, ShareLibrarySkill } from "./RoomSkills";
import { MessageActions } from "./MessageActions";
import { SentCitations } from "./CitationUI";
import { workMessageQuote } from "./ForwardWorkMessage";

const requests = vi.hoisted(() => vi.fn());
vi.mock("@/state/api", async importOriginal => ({ ...await importOriginal<typeof import("@/state/api")>(), api: requests }));
vi.mock("@/lib/default-bot", async original => ({ ...await original<typeof import("@/lib/default-bot")>(), useViewerEmail: () => null }));
vi.mock("@/lib/room-panel", async original => ({ ...await original<typeof import("@/lib/room-panel")>(), closeRoomPanel: vi.fn() }));

const link = { name: "weekly-plan", importedAt: "2026-12-21" };
const skill = { ...link, description: "Plan a week", enabled: true, assignedBots: [], source: "local", warnings: [], tags: [], everyBot: false, version: null };
const bot = { id: "lead", name: "Planner", threadId: "brief", messages: [{ id: "draft" }] } as Bot;
const group = { id: "design", name: "Design", memberIds: ["lead"], messages: [], threadId: "today" } as unknown as Group;
const other = { ...group, name: "Research", id: "research", threadId: "ideas" };
const dispatch = vi.fn();
const id = "group:design:today";
const source = { ownerType: "bot" as const, ownerId: "lead", threadId: "brief", messageId: "draft", text: "Review this", files: ["/private/test/report.pdf"] };
let root: Root;
async function render(child: ReactNode, room = group, feed = false) {
  const store = { state: { ...initialState, config: { features: { roomFeed: feed } }, bots: [bot], groups: [room, other] }, dispatch } as unknown as StoreValue;
  await act(async () => root.render(createElement(StoreContext.Provider, {value: store}, child)));
}
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent?.includes(label));
async function click(label: string) {
  expect(button(label), document.body.innerText).toBeTruthy();
  await act(async () => button(label)!.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  dispatch.mockClear();
  requests.mockReset().mockImplementation(async path => {
    if (path === "/api/skills-library") return { skills: [skill] };
    if (path === "/api/bots/lead/skills?threadId=brief") return { skills: [{ ...skill, origin: "library" }] };
    return {};
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  restoreComposerDraft(id, { text: "Keep this text", attachments: [] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  mentionPicksFor(id).clear();
  vi.unstubAllGlobals();
});

it("shares and forwards links without attaching instructions or assigning the skill", async () => {
  await render(createElement(ShareLibrarySkill, {skill, close: vi.fn()}));
  await click("Design");
  expect(requests).toHaveBeenCalledWith("/api/skills-library/rooms/design", {
    method: "POST", body: JSON.stringify({ action: "share", ...link }),
  });
  const shared = { ...group, sharedSkills: [link] };
  await render(createElement(RoomSkills, {group: shared, members: [bot]}), shared);
  await click("Forward");
  expect(button("Design")).toBeUndefined();
  await click("Research");
  expect(requests).toHaveBeenLastCalledWith("/api/skills-library/rooms/research", {
    method: "POST", body: JSON.stringify({ action: "forward", ...link, from: "design" }),
  });
  expect(requests).toHaveBeenCalledTimes(3);
  expect(getDraft(localStorage, id)).toBe("Keep this text");
});

it("does not assign on share, and verifies the chosen member before preparing a draft", async () => {
  const shared = { ...group, sharedSkills: [link] };
  await render(createElement(RoomSkills, {group: shared, members: [bot]}), shared);
  await click("Use skill");
  expect(requests).toHaveBeenCalledTimes(1);
  await click("Planner");
  expect(requests).toHaveBeenCalledWith("/api/bots/lead/skills-library", {
    method: "PATCH", body: JSON.stringify({ name: link.name, assigned: true, sharedIn: { id: group.id, importedAt: link.importedAt } }),
  });
  const text = getDraft(localStorage, id);
  expect(text).toBe("/weekly-plan @Planner \n\nKeep this text");
  expect(mentionPicksFor(id).ids(text)).toEqual(["lead"]);
  expect(dispatch).not.toHaveBeenCalled();
});

it("refuses to use a replacement and keeps unsent text when assignment fails", async () => {
  const shared = { ...group, sharedSkills: [link] };
  await render(createElement(RoomSkills, {group: shared, members: [bot]}), shared);
  requests.mockRejectedValueOnce(new Error());
  await click("Use skill");
  await click("Planner");
  expect(document.querySelector("[role=alert]")).not.toBeNull();
  await render(createElement(RoomSkills, {group: { ...group, sharedSkills: [{ ...link, importedAt: "old" }] }, members: [bot]}));
  expect(button("Use skill")).toBeUndefined();
  expect(getDraft(localStorage, id)).toBe("Keep this text");
});

it("forwards to an editable draft with a bounded preview and opens the original message", async () => {
  expect(workMessageQuote({ ...source, text: "abc".repeat(600) })).toHaveLength(240);
  await render(createElement(MessageActions, {side:"user", forward:source}));
  await act(async () => document.querySelector("button")!.click());
  await click("Forward");
  await act(async () => { await vi.dynamicImportSettled(); });
  await click("Design");
  expect(dispatch.mock.calls).toEqual([[{ type: "select", id: "design" }]]);
  expect(getDraft(localStorage, id)).toBe("Keep this text");
  const [quote] = getDraftAttachments(localStorage, id);
  if (quote?.kind !== "citation") throw Error("missing reference");
  expect(quote.quote).toBe("report.pdf · Review this");
  expect(JSON.stringify(quote)).not.toContain("/private/");
  expect(quote.source).toMatchObject({ ownerId: "lead", messageId: "draft", threadId: "brief" });
  await render(createElement(SentCitations, {citations:[quote], threadId:"today", onNavigate:vi.fn()}));
  await act(async () => document.querySelector("button")!.click());
  await act(async () => { await vi.dynamicImportSettled(); });
  await click("Go to source");
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(requests).not.toHaveBeenCalled();
  expect(dispatch).toHaveBeenCalledWith({ type: "select", id: "lead" });
  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "focusMessage", threadId: "brief", messageId: "draft" }));
});

it("puts skills in the feed composer on wide screens and leaves the current thread draft alone", async () => {
  const shared = { ...group, sharedSkills: [link] };
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  try {
    await render(createElement(RoomSkills, {group: shared, members: [bot]}), shared, true);
    await click("Use skill");
    await click("Planner");
    expect(getDraft(localStorage, "group:design:feed-design")).toBe("/weekly-plan @Planner ");
    expect(getDraft(localStorage, id)).toBe("Keep this text");
  } finally {
    vi.restoreAllMocks();
    mentionPicksFor("group:design:feed-design").clear();
  }
});

it("navigates directly into a forwarded room thread without changing the group's active thread", async () => {
  const { landOnSearchHit } = await import("@/lib/focus-message");
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  try {
    await landOnSearchHit({
      groupId: group.id, threadId: "yesterday", messageId: "original", onActivePath: true,
      snippet: "plan", matchStart: 0, matchLength: 4,
    }, { ...initialState, groups: [group], config: { features: { roomFeed: true } } as StoreValue["state"]["config"] }, dispatch, true);
    expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
      { type: "select", id: "design" },
      { type: "openForkPanel", kind: "group", ownerId: "design", threadId: "yesterday" },
      { type: "focusMessage", threadId: "yesterday", messageId: "original", matchText: "plan" },
    ]);
    expect(requests).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});

it("restores a forwarded bot reply on an inactive branch before focusing the reply", async () => {
  const messages = [
    { id: "first" }, { id: "hidden", parentId: "first" }, { id: "replacement", parentId: "first" },
  ];
  const branched = { ...bot, messages, activeLeafId: "replacement" };
  const store = { state: { ...initialState, bots: [branched], groups: [group] }, dispatch } as unknown as StoreValue;
  const { citationAttachment } = await import("@/lib/citations");
  const quote = citationAttachment({ ownerType: "bot", ownerId: "lead", threadId: "brief", messageId: "hidden" },
    { text: "Original answer", start: 0, end: 15, prefix: "", suffix: "" });
  requests.mockResolvedValueOnce({ activeLeafId: "hidden" });
  await act(async () => root.render(createElement(StoreContext.Provider, { value: store },
    createElement(SentCitations, { citations: [quote], threadId: "today", onNavigate: vi.fn() }))));
  await click("Original answer");
  await click("Go to source");
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(requests).toHaveBeenCalledWith("/api/bots/lead/active-branch", {
    method: "POST", body: JSON.stringify({ messageId: "hidden", threadId: "brief", onlyIfHidden: true }),
  });
  expect(dispatch.mock.calls.map(([action]) => action)).toEqual([
    { type: "select", id: "lead" },
    { type: "threadActive", threadId: "brief", activeLeafId: "hidden" },
    { type: "focusMessage", threadId: "brief", messageId: "hidden", matchText: "" },
  ]);
});
