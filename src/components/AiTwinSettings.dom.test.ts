// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError } from "@/state/api";
import { t } from "@/lib/i18n";
import { AiTwinSettings } from "./AiTwinSettings";

vi.mock("@/state/api", async (load) => ({ ...await load<object>(), api: vi.fn() }));

const apiMock = vi.mocked(api);
const renders: Array<ReturnType<typeof createRoot>> = [];
afterEach(async () => {
  await act(async () => { for (const root of renders.splice(0)) root.unmount(); });
  document.body.replaceChildren();
  apiMock.mockReset();
  vi.unstubAllGlobals();
});

async function mount(localWorkspace = true) {
  const target = document.createElement("div");
  document.body.append(target);
  const root = createRoot(target);
  renders.push(root);
  await act(async () => root.render(createElement(AiTwinSettings, { localWorkspace })));
  return target;
}

function button(scope: ParentNode, text: string) {
  const found = Array.from(scope.querySelectorAll("button")).find((node) => node.textContent?.trim() === text);
  if (!found) throw new Error(`Button absent: ${text}`);
  return found;
}

function fill(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("is absent when the desktop does not enable the feature", async () => {
  apiMock.mockRejectedValueOnce(new ApiError("not_found", 404));
  expect((await mount()).textContent).toBe("");
});

it.each([true, false])("limits the installation notice to a local workspace (local=%s)", async local => {
  apiMock.mockResolvedValueOnce({ twin: null, creationEpoch: "initial" });
  const profile = await mount(local);
  expect(profile.textContent).toContain(t("settings.aiTwin.title"));
  expect(profile.textContent?.includes(t("localMemory.workspace"))).toBe(local);
});

it("explains why a lesson containing a recognized credential was not saved", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, lessons: [], creationEpoch: "initial", controls: { sourceIds: [], delegations: [], phone: false } });
  const profile = await mount();
  await act(async () => button(profile, "Private lessons").click());
  await act(async () => button(profile, "Teach a lesson").click());
  await act(async () => {
    fill(profile.querySelector("input")!, "What should I remember?");
    fill(profile.querySelector("textarea")!, "A private value.");
  });
  apiMock.mockRejectedValueOnce(new ApiError("twin_lesson_sensitive", 409, { error: "twin_lesson_sensitive" }));
  await act(async () => button(profile, "Save lesson").click());
  expect(profile.querySelector('[role="alert"]')?.textContent).toContain("Remove passwords");
  expect(profile.querySelector("textarea")?.value).toBe("A private value.");
});

it("retries a transient profile load in place and disables retry while loading", async () => {
  apiMock.mockRejectedValueOnce(new ApiError("temporary", 503));
  const profile = await mount();
  expect(profile.querySelector('[role="alert"]')?.textContent).toBe("Couldn’t load AI Twin.");
  let finish: (view: { twin: null; creationEpoch: string }) => void = () => {};
  apiMock.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  await act(async () => button(profile, "Try again").click());
  expect(button(profile, "Try again").disabled).toBe(true);
  expect(profile.querySelector('[aria-busy="true"]')).not.toBeNull();
  await act(async () => button(profile, "Try again").click());
  expect(apiMock).toHaveBeenCalledTimes(2);
  await act(async () => finish({ twin: null, creationEpoch: "initial" }));
  expect(profile.querySelector('[role="alert"]')).toBeNull();
  expect(button(profile, "Create AI Twin").disabled).toBe(false);
});

it("keeps setup opt-in without crypto.randomUUID, updates the profile on acknowledgment, and cancels deletion", async () => {
  apiMock.mockResolvedValueOnce({ twin: null, creationEpoch: "initial" });
  const profile = await mount();
  expect(apiMock.mock.calls.map((call) => call[1]?.method ?? "GET")).toEqual(["GET"]);
  await act(async () => button(profile, "Create AI Twin").click());
  expect(apiMock).toHaveBeenCalledTimes(1);
  const input = profile.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Thông AI");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  apiMock.mockResolvedValueOnce({ creationEpoch: "initial", twin: {
    id: "fake", name: "Thông AI", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1,
  } });
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  await act(async () => button(profile, "Create AI Twin").click());
  expect(JSON.parse(String(apiMock.mock.calls[1]![1]?.body))).toMatchObject({
    name: "Thông AI", createConsent: true, creationEpoch: "initial",
    creationId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
  });
  expect(profile.textContent).toContain("Thông AI");
  await act(async () => button(profile, "Delete AI Twin").click());
  const dialog = document.querySelector("[role=alertdialog], [role=dialog]");
  expect(dialog).not.toBeNull();
  await act(async () => button(dialog!, "Cancel").click());
  expect(apiMock).toHaveBeenCalledTimes(2);
});

it("shows the latest profile after a conflicting save before another edit is allowed", async () => {
  const previous = { id: "same", name: "Original AI", style: "Use lists.", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin: previous, creationEpoch: "initial" });
  const profile = await mount();
  await act(async () => button(profile, "Edit profile").click());
  const input = profile.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Stale edit");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  apiMock.mockRejectedValueOnce(new ApiError("twin_changed", 409, { error: "twin_changed" }));
  apiMock.mockResolvedValueOnce({ twin: { ...previous, name: "Latest AI", style: "Use short paragraphs.", revision: 2 }, creationEpoch: "initial" });
  await act(async () => button(profile, "Save").click());
  expect(profile.querySelector("input")).toBeNull();
  expect(profile.textContent).toContain("Latest AI");
  expect(profile.textContent).not.toContain("Stale edit");
  await act(async () => button(profile, "Edit profile").click());
  expect(profile.querySelector("input")?.value).toBe("Latest AI");
  expect(profile.querySelector("textarea")?.value).toBe("Use short paragraphs.");
});

it("retains both profile fields after the owner cancels or times out during review", async () => {
  const twin = { id: "same", name: "Original", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, creationEpoch: "initial" });
  const profile = await mount();
  await act(async () => button(profile, "Edit profile").click());
  await act(async () => {
    fill(profile.querySelector("input")!, "New name");
    fill(profile.querySelector("textarea")!, "New style");
  });
  apiMock.mockRejectedValueOnce(new ApiError("twin_review_declined", 409, { error: "twin_review_declined" }));
  await act(async () => button(profile, "Save").click());
  expect(profile.querySelector("input")?.value).toBe("New name");
  expect(profile.querySelector("textarea")?.value).toBe("New style");
  expect(apiMock).toHaveBeenCalledTimes(2);
});

it("keeps a saving editor mounted when the native review returns focus to the same profile", async () => {
  const twin = { id: "same", name: "Original", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  vi.stubGlobal("ogb", { isReturningFromTwinReview: () => true });
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  await act(async () => button(profile, "Edit profile").click());
  const name = profile.querySelector("input")!;
  await act(async () => fill(name, "New name"));
  let finish!: (result: typeof view) => void;
  apiMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => button(profile, "Save").click());
  apiMock.mockResolvedValueOnce(view);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(profile.querySelector("input")).toBe(name);
  await act(async () => finish({ ...view, twin: { ...twin, name: "New name", revision: 2 } }));
  expect(profile.textContent).toContain("New name");
});

it("shows a failed deletion inside the confirmation and allows another attempt", async () => {
  const twin = { id: "same", name: "Thông AI", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, creationEpoch: "initial" });
  const profile = await mount();
  await act(async () => button(profile, "Delete AI Twin").click());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("Export each source first");
  expect(dialog.textContent).toContain("Ken and personal sources are kept");
  apiMock.mockRejectedValueOnce(new ApiError("temporary", 503));
  await act(async () => button(dialog, "Delete AI Twin").click());
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Couldn’t save your changes. Try again.");
  expect(profile.querySelector('[role="alert"]')).toBeNull();
  apiMock.mockResolvedValueOnce({ twin: null, creationEpoch: "next" });
  await act(async () => button(dialog, "Delete AI Twin").click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(button(profile, "Create AI Twin").disabled).toBe(false);
});

it("exposes a keyboard-button disclosure linked to the preview panel", async () => {
  apiMock.mockResolvedValueOnce({ creationEpoch: "initial", twin: {
    id: "test", name: "Example AI", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1,
  } });
  const profile = await mount();
  const toggle = button(profile, "Try a reply");
  const panel = document.getElementById(toggle.getAttribute("aria-controls")!);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(panel?.hidden).toBe(true);
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(panel?.hidden).toBe(false);
  await act(async () => toggle.click());
  expect(panel?.hidden).toBe(true);
});

it("links the private lessons disclosure to its hidden panel", async () => {
  apiMock.mockResolvedValueOnce({ creationEpoch: "initial", twin: {
    id: "twin", name: "Example AI", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1,
  } });
  const profile = await mount();
  const toggle = button(profile, "Private lessons");
  const panel = document.getElementById(toggle.getAttribute("aria-controls")!);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(panel?.hidden).toBe(true);
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(panel?.hidden).toBe(false);
  expect(button(panel!, "Teach a lesson")).toBeDefined();
  await act(async () => toggle.click());
  expect(panel?.hidden).toBe(true);
});

it("keeps one lesson editor when saving changes the revision and remounts the preview", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", paused: false, revision: 1, createdAt: 1, updatedAt: 1 };
  const controls = { sourceIds: [], delegations: [], phone: false };
  const initial = { twin, creationEpoch: "initial", controls, lessons: [] };
  apiMock.mockResolvedValueOnce(initial);
  const profile = await mount();
  await act(async () => button(profile, "Private lessons").click());
  await act(async () => button(profile, "Teach a lesson").click());
  await act(async () => {
    fill(profile.querySelector("input")!, "What is the policy?");
    fill(profile.querySelector("textarea")!, "The approved answer.");
  });
  apiMock.mockResolvedValueOnce({
    ...initial, twin: { ...twin, revision: 2 },
    lessons: [{ id: "lesson", question: "What is the policy?", answer: "The approved answer.", source: "owner", updatedAt: 2 }],
  });
  await act(async () => button(profile, "Save lesson").click());
  expect([...profile.querySelectorAll("button")].filter((node) => node.textContent?.trim() === "Private lessons")).toHaveLength(1);
  expect(profile.textContent).toContain("The approved answer.");
  expect(profile.textContent).not.toContain("Saving…");
});

it("drops a cached editor and late mutation response after refocusing on a revoked source", async () => {
  const twin = { id: "same", name: "Fixture", style: "", revision: 2, paused: false, createdAt: 1, updatedAt: 1 };
  const lesson = { id: "test", question: "Private fixture question", answer: "Private fixture answer", origin: "conversation", source: "owner", updatedAt: 1 };
  const previous = { twin, creationEpoch: "initial", lessons: [lesson], controls: { sourceIds: [], delegations: [], phone: false } };
  apiMock.mockResolvedValueOnce(previous);
  const profile = await mount();
  await act(async () => button(profile, "Private lessons").click());
  await act(async () => button(profile, "Edit lesson").click());
  expect(profile.querySelector("textarea")?.value).toBe(lesson.answer);
  let finish!: (view: typeof previous) => void;
  apiMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => button(profile, "Save lesson").click());
  apiMock.mockResolvedValueOnce({ ...previous, lessons: [], unavailableLessonIds: [lesson.id] });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await act(async () => { finish(previous); });
  expect(profile.querySelector("textarea")).toBeNull();
  expect(profile.textContent).not.toContain(lesson.answer);
  expect(profile.textContent).not.toContain(lesson.question);
  expect(apiMock.mock.calls.at(-1)?.[1]).toMatchObject({ background: true });
});

it.each(["focus", "visibilitychange"])("refreshes the profile after an interrupted write on %s settles", async (event) => {
  const twin = { id: "fixture", name: "Original AI", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const initial = { twin, creationEpoch: "initial" };
  const fresh = { ...initial, twin: { ...twin, name: "Current AI", revision: 3, paused: true } };
  apiMock.mockResolvedValueOnce(initial);
  const profile = await mount();

  let finishOld!: (view: typeof initial) => void;
  apiMock.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
  await act(async () => button(profile, "Pause").click());
  expect(button(profile, "Pause").disabled).toBe(true);
  expect(profile.textContent).toContain("Saving…");

  let finishRefresh!: (view: typeof fresh) => void;
  apiMock.mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }));
  await act(async () => { (event === "focus" ? window : document).dispatchEvent(new Event(event)); });
  expect(profile.textContent).toBe("");
  expect(apiMock).toHaveBeenCalledTimes(2);

  await act(async () => finishOld({ ...initial, twin: { ...twin, revision: 2, paused: true } }));
  expect(profile.textContent).toBe("");
  expect(apiMock.mock.calls.at(-1)?.[1]).toMatchObject({ background: true });
  await act(async () => finishRefresh(fresh));
  expect(profile.textContent).toContain("Current AI");
  expect(profile.textContent).not.toContain("Original AI");
  expect(button(profile, "Resume").disabled).toBe(false);
  expect(profile.textContent).not.toContain("Saving…");

  let finishNew!: (view: typeof fresh) => void;
  apiMock.mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  await act(async () => button(profile, "Resume").click());
  expect(JSON.parse(String(apiMock.mock.calls.at(-1)?.[1]?.body))).toMatchObject({ revision: 3, paused: false });
  expect(button(profile, "Resume").disabled).toBe(true);
  expect(profile.textContent).toContain("Saving…");

  await act(async () => finishNew({ ...fresh, twin: { ...fresh.twin, revision: 4, paused: false } }));
  expect(button(profile, "Pause").disabled).toBe(false);
  expect(profile.textContent).not.toContain("Saving…");
});

it("keeps a profile draft across refocus only while its revision is current", async () => {
  const twin = { id: "fixture", name: "Original AI", style: "Original style", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const initial = { twin, creationEpoch: "initial" };
  apiMock.mockResolvedValueOnce(initial);
  const profile = await mount();
  await act(async () => button(profile, "Edit profile").click());
  await act(async () => fill(profile.querySelector("textarea")!, "My unsaved style"));

  apiMock.mockResolvedValueOnce(initial);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(profile.querySelector("textarea")?.value).toBe("My unsaved style");

  apiMock.mockRejectedValueOnce(new ApiError("temporary", 503));
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(profile.querySelector('[role="alert"]')?.textContent).toBe("Couldn’t load AI Twin.");
  expect(profile.querySelector("textarea")).toBeNull();

  const fresh = { ...initial, twin: { ...twin, revision: 2, name: "Current AI", style: "Current style" } };
  apiMock.mockResolvedValueOnce(fresh);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(profile.querySelector("textarea")).toBeNull();
  expect(profile.textContent).toContain("Current AI");
  expect(profile.textContent).toContain("Current style");
  await act(async () => button(profile, "Edit profile").click());
  expect(profile.querySelector("input")?.value).toBe("Current AI");
  expect(profile.querySelector("textarea")?.value).toBe("Current style");
});

it("requires a new delete confirmation after refocus finds a replacement profile", async () => {
  const twin = { id: "original", name: "Original AI", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, creationEpoch: "initial" });
  const profile = await mount();
  await act(async () => button(profile, "Delete AI Twin").click());
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();

  apiMock.mockResolvedValueOnce({ twin: { ...twin, id: "replacement", name: "Replacement AI" }, creationEpoch: "next" });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(profile.textContent).toContain("Replacement AI");
  expect(apiMock.mock.calls.map((call) => call[1]?.method ?? "GET")).toEqual(["GET", "GET"]);

  await act(async () => button(profile, "Delete AI Twin").click());
  apiMock.mockResolvedValueOnce({ twin: null, creationEpoch: "final" });
  await act(async () => button(document.querySelector('[role="alertdialog"]')!, "Delete AI Twin").click());
  expect(JSON.parse(String(apiMock.mock.calls.at(-1)?.[1]?.body))).toEqual({ id: "replacement", revision: 1 });
});

it("requires a new setup draft after refocus finds a different creation epoch", async () => {
  apiMock.mockResolvedValueOnce({ twin: null, creationEpoch: "initial" });
  const profile = await mount();
  await act(async () => button(profile, "Create AI Twin").click());
  await act(async () => fill(profile.querySelector("input")!, "My unsaved name"));
  apiMock.mockResolvedValueOnce({ twin: null, creationEpoch: "replacement" });
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(profile.querySelector("input")).toBeNull();
  await act(async () => button(profile, "Create AI Twin").click());
  expect(profile.querySelector("input")?.value).toBe("");
});

it("continues the same desktop key confirmation after reviewing it in the Inbox", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  const ticket = { id: "pair-code", fingerprint: "pair-fingerprint", origin: "https://inbox.example", expires: 100 };
  const startTwinPairing = vi.fn().mockResolvedValue(ticket);
  const confirmTwinPairing = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("ogb", { personalInbox: { startTwinPairing, confirmTwinPairing } });
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  await act(async () => profile.querySelector<HTMLElement>("details summary")!.click());
  await act(async () => button(profile, "Get desktop code").click());
  expect(profile.textContent).toContain(ticket.fingerprint);

  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(profile.textContent).toBe("");

    let refresh!: (current: typeof view) => void;
    apiMock.mockImplementationOnce(() => new Promise(resolve => { refresh = resolve; }));
    visibility.mockReturnValue("visible");
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(profile.textContent).toBe("");
    expect(confirmTwinPairing).not.toHaveBeenCalled();
    await act(async () => refresh(view));

    expect(profile.querySelector("details")?.open).toBe(true);
    expect(profile.textContent).toContain(ticket.fingerprint);
    expect(startTwinPairing).toHaveBeenCalledTimes(1);
    await act(async () => button(profile, "Fingerprints match").click());
    expect(confirmTwinPairing).toHaveBeenCalledWith(ticket.id, ticket.fingerprint);
    expect(profile.textContent).not.toContain(ticket.fingerprint);
  } finally {
    visibility.mockRestore();
  }
});

it.each(["hidden", "refocused"] as const)("keeps a pending desktop code through refocus when it arrives while %s", async (settles) => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  const ticket = { id: "pair-code", fingerprint: "pair-fingerprint", origin: "https://inbox.example", expires: 100 };
  const issued = Promise.withResolvers<typeof ticket>();
  const startTwinPairing = vi.fn(() => issued.promise);
  vi.stubGlobal("ogb", { personalInbox: { startTwinPairing, confirmTwinPairing: vi.fn() } });
  apiMock.mockResolvedValue(view);
  const profile = await mount();
  await act(async () => profile.querySelector<HTMLElement>("details summary")!.click());
  await act(async () => button(profile, "Get desktop code").click());
  expect(button(profile, "Get desktop code").disabled).toBe(true);

  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(profile.textContent).toBe("");
    if (settles === "hidden") await act(async () => issued.resolve(ticket));

    visibility.mockReturnValue("visible");
    await act(async () => window.dispatchEvent(new Event("focus")));
    if (settles === "refocused") {
      expect(button(profile, "Get desktop code").disabled).toBe(true);
      await act(async () => button(profile, "Get desktop code").click());
      expect(startTwinPairing).toHaveBeenCalledTimes(1);
      await act(async () => issued.resolve(ticket));
    }

    expect(profile.querySelector("details")?.open).toBe(true);
    expect(profile.textContent).toContain(ticket.fingerprint);
    expect(button(profile, "Get desktop code").disabled).toBe(false);
    expect(startTwinPairing).toHaveBeenCalledTimes(1);
  } finally {
    visibility.mockRestore();
  }
});

it("shows a desktop code failure after refocus and clears it on retry", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  const ticket = { id: "pair-code", fingerprint: "pair-fingerprint", origin: "https://inbox.example", expires: 100 };
  const first = Promise.withResolvers<typeof ticket>();
  const startTwinPairing = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(ticket);
  vi.stubGlobal("ogb", { personalInbox: { startTwinPairing, confirmTwinPairing: vi.fn() } });
  apiMock.mockResolvedValue(view);
  const profile = await mount();
  await act(async () => profile.querySelector<HTMLElement>("details summary")!.click());
  await act(async () => button(profile, "Get desktop code").click());

  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => first.reject(new Error("Pairing service unavailable")));
  expect(profile.querySelector('details [role="status"]')?.textContent).toContain("Pairing unavailable.");
  expect(button(profile, "Get desktop code").disabled).toBe(false);

  await act(async () => button(profile, "Get desktop code").click());
  expect(profile.querySelector('details [role="status"]')?.textContent).toBe("");
  expect(profile.textContent).toContain(ticket.fingerprint);
  expect(startTwinPairing).toHaveBeenCalledTimes(2);
});

it("drops a late desktop code after the profile becomes unavailable even if the same profile returns", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  const ticket = { id: "pair-code", fingerprint: "old-fingerprint", origin: "https://inbox.example", expires: 100 };
  const oldRequest = Promise.withResolvers<typeof ticket>();
  const newRequest = Promise.withResolvers<typeof ticket>();
  const startTwinPairing = vi.fn().mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
  vi.stubGlobal("ogb", { personalInbox: { startTwinPairing, confirmTwinPairing: vi.fn() } });
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  await act(async () => profile.querySelector<HTMLElement>("details summary")!.click());
  await act(async () => button(profile, "Get desktop code").click());

  apiMock.mockRejectedValueOnce(new ApiError("not_found", 404));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(profile.textContent).toBe("");
  apiMock.mockResolvedValueOnce(view);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => profile.querySelector<HTMLElement>("details summary")!.click());
  await act(async () => button(profile, "Get desktop code").click());
  await act(async () => oldRequest.resolve(ticket));
  expect(profile.textContent).not.toContain(ticket.fingerprint);
  expect(button(profile, "Get desktop code").disabled).toBe(true);

  await act(async () => newRequest.resolve({ ...ticket, id: "new-code", fingerprint: "new-fingerprint" }));
  expect(profile.textContent).toContain("new-fingerprint");
  expect(button(profile, "Get desktop code").disabled).toBe(false);
  expect(startTwinPairing).toHaveBeenCalledTimes(2);
});

it("discards a pending key review when refocus reads a different Twin revision", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  const startTwinPairing = vi.fn().mockResolvedValue({ id: "pair-code", fingerprint: "pair-fingerprint", origin: "https://inbox.example", expires: 100 });
  const signed = Promise.withResolvers<boolean>();
  const confirmTwinPairing = vi.fn(() => signed.promise);
  vi.stubGlobal("ogb", { personalInbox: { startTwinPairing, confirmTwinPairing } });
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  await act(async () => profile.querySelector<HTMLElement>("details summary")!.click());
  await act(async () => button(profile, "Get desktop code").click());
  expect(profile.textContent).toContain("pair-fingerprint");
  await act(async () => button(profile, "Fingerprints match").click());

  apiMock.mockResolvedValueOnce({ ...view, twin: { ...twin, revision: 2 } });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(profile.textContent).not.toContain("pair-fingerprint");
  expect(profile.querySelector("details")?.open).toBe(false);
  await act(async () => signed.resolve(true));
  expect(profile.textContent).not.toContain("Desktop confirmed");
  expect(confirmTwinPairing).toHaveBeenCalledExactlyOnceWith("pair-code", "pair-fingerprint");
});

it.each(["hidden", "refocused"])("keeps the one-shot key confirmation across focus changes when it settles %s", async (when) => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  const ticket = { id: "pair-code", fingerprint: "pair-fingerprint", origin: "https://inbox.example", expires: 100 };
  const signed = Promise.withResolvers<boolean>();
  const startTwinPairing = vi.fn().mockResolvedValue(ticket);
  const confirmTwinPairing = vi.fn(() => signed.promise);
  vi.stubGlobal("ogb", { personalInbox: { startTwinPairing, confirmTwinPairing } });
  apiMock.mockResolvedValue(view);
  const profile = await mount();
  await act(async () => profile.querySelector<HTMLElement>("details summary")!.click());
  await act(async () => button(profile, "Get desktop code").click());
  await act(async () => button(profile, "Fingerprints match").click());

  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  try {
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(profile.textContent).toBe("");
    if (when === "hidden") await act(async () => signed.resolve(true));
    expect(profile.textContent).toBe("");

    visibility.mockReturnValue("visible");
    await act(async () => window.dispatchEvent(new Event("focus")));
    if (when === "refocused") {
      expect(button(profile, "Fingerprints match").disabled).toBe(true);
      expect(button(profile, "Get desktop code").disabled).toBe(true);
      await act(async () => signed.resolve(true));
    }
    expect(profile.textContent).toContain("Desktop confirmed");
    expect(profile.textContent).not.toContain(ticket.fingerprint);
    expect(confirmTwinPairing).toHaveBeenCalledExactlyOnceWith(ticket.id, ticket.fingerprint);
    expect(button(profile, "Get desktop code").disabled).toBe(false);
  } finally {
    visibility.mockRestore();
  }
});

it.each([["twin_source_review_needed", false], ["twin_source_review_needed", true], ["twin_source_unavailable", false], ["twin_source_incomplete", false]] as const)("refreshes conflicting questions for %s (automatic learning=%s)", async (code, automatic) => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial", lessons: [], canEnableAllPersonal: automatic, controls: { allPersonal: automatic, sourceIds: automatic ? [] : ["personal"], delegations: [], phone: false } };
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  apiMock.mockResolvedValueOnce({ conversations: [{ id: "personal", label: "Personal" }], rooms: [],
    examples: [{ thread: "personal", message: "message", question: "Hạn thanh toán?", text: "Ba mươi ngày.", digest: "a".repeat(64) }] });
  await act(async () => button(profile, "Sources and access").click());
  await act(async () => button(profile, "Review as a lesson").click());
  expect(profile.querySelector("form")).not.toBeNull();
  const answer = profile.querySelector("form textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(answer, "Keep my edited answer.");
    answer.dispatchEvent(new Event("input", { bubbles: true }));
  });
  apiMock.mockImplementation(async (path) => {
    if (path === "/api/ai-twin/lessons") throw new ApiError(code, 409, { error: code });
    if (path === "/api/ai-twin/learning") return { conversations: [{ id: "personal", label: "Personal" }], rooms: [], examples: [], conflictingQuestions: ["Hạn thanh toán?"] };
    return view;
  });
  await act(async () => profile.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(profile.textContent).toContain("The source suggestion is no longer available or has conflicting answers.");
  expect(document.activeElement?.textContent).toContain("The source suggestion is no longer available or has conflicting answers.");
  expect(apiMock.mock.calls.filter(([path]) => path === "/api/ai-twin")).toHaveLength(code === "twin_source_review_needed" ? 1 : 2);
  if (code === "twin_source_review_needed") {
    expect(profile.querySelector<HTMLTextAreaElement>("form textarea")?.value).toBe("Keep my edited answer.");
  }
  expect(profile.querySelector('[role="status"]')?.textContent).toContain("Hạn thanh toán?");
  expect([...profile.querySelectorAll("button")].some(node => node.textContent?.trim() === "Review as a lesson")).toBe(false);
});

it("keeps the rejection notice when a revoked lesson remounts the panels", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const controls = { sourceIds: ["personal"], delegations: [], phone: false };
  const view = { twin, creationEpoch: "initial", lessons: [{ id: "old", question: "Old?", answer: "Old answer.", allowProvider: false }], controls };
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  apiMock.mockResolvedValueOnce({ conversations: [{ id: "personal", label: "Personal" }], rooms: [], examples: [{ thread: "personal", message: "message", question: "Due?", text: "Thirty days.", digest: "a".repeat(64) }] });
  await act(async () => button(profile, "Sources and access").click());
  await act(async () => button(profile, "Review as a lesson").click());
  apiMock.mockImplementation(async path => {
    if (path === "/api/ai-twin/lessons") throw new ApiError("twin_source_unavailable", 409, { error: "twin_source_unavailable" });
    if (path === "/api/ai-twin/learning") return { conversations: [], rooms: [], examples: [] };
    return { ...view, lessons: [], unavailableLessonIds: ["old"] };
  });
  await act(async () => profile.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(profile.querySelector('[role="alert"]')?.textContent).toContain("The source suggestion is no longer available");
  expect(document.activeElement?.getAttribute("role")).toBe("alert");
  expect(profile.textContent).not.toContain("Old answer.");
});

it.each(["twin_source_review_needed", "twin_source_unavailable"])("does not let an old %s rejection disturb a new review after refocus", async code => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial", lessons: [], controls: { sourceIds: ["personal"], delegations: [], phone: false } };
  let learningCalls = 0;
  let rejectOld: (reason: unknown) => void = () => {};
  apiMock.mockImplementation(async (path) => {
    if (path === "/api/ai-twin/learning") {
      learningCalls++;
      return { conversations: [{ id: "personal", label: "Personal" }], rooms: [], examples: [{ thread: "personal", message: String(learningCalls),
        question: learningCalls === 1 ? "Old question?" : "New question?", text: "A sufficiently long answer.", digest: "a".repeat(64) }] };
    }
    if (path === "/api/ai-twin/lessons") return await new Promise((_resolve, reject) => { rejectOld = reject; });
    return view;
  });
  const profile = await mount();
  await act(async () => button(profile, "Sources and access").click());
  await act(async () => button(profile, "Review as a lesson").click());
  await act(async () => { profile.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(button(profile, "Review as a lesson").disabled).toBe(true);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => button(profile, "Sources and access").click());
  await act(async () => button(profile, "Review as a lesson").click());
  expect([...profile.querySelectorAll("input")].some(input => input.value === "New question?")).toBe(true);
  await act(async () => rejectOld(new ApiError(code, 409, { error: code })));
  expect([...profile.querySelectorAll("input")].some(input => input.value === "New question?")).toBe(true);
  expect(profile.querySelector('[role="alert"]')).toBeNull();
});

it("keeps a pending lesson save visible until its result arrives", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial", lessons: [], controls: { sourceIds: ["personal"], delegations: [], phone: false } };
  let learningCalls = 0;
  let rejectOld: (reason: unknown) => void = () => {};
  apiMock.mockImplementation(async (path) => {
    if (path === "/api/ai-twin/learning") {
      learningCalls++;
      return { conversations: [{ id: "personal", label: "Personal" }], rooms: [], examples: [{ thread: "personal", message: String(learningCalls),
        question: learningCalls === 1 ? "Old question?" : "New question?", text: "A sufficiently long answer.", digest: "a".repeat(64) }] };
    }
    if (path === "/api/ai-twin/lessons") return await new Promise((_resolve, reject) => { rejectOld = reject; });
    return view;
  });
  const profile = await mount();
  await act(async () => button(profile, "Sources and access").click());
  await act(async () => button(profile, "Review as a lesson").click());
  await act(async () => { profile.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(button(profile, "Edit profile").disabled).toBe(true);
  expect(button(profile, "Review as a lesson").disabled).toBe(true);
  await act(async () => rejectOld(new ApiError("twin_source_review_needed", 409, { error: "twin_source_review_needed" })));
  expect(button(profile, "Review as a lesson").disabled).toBe(false);
  expect(profile.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => button(profile, "Review as a lesson").click());
  expect([...profile.querySelectorAll("input")].some(input => input.value === "New question?")).toBe(true);
});

it.each([false, true])("honors the host capability when reviewing a broad grant (available=%s)", async available => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, creationEpoch: "initial", lessons: [], canEnableAllPersonal: available, controls: { sourceIds: [], delegations: [], phone: false, allPersonal: true } });
  const profile = await mount();
  apiMock.mockResolvedValueOnce({ conversations: [{ id: "personal", label: "Personal" }], rooms: [],
    examples: [{ thread: "personal", message: "message", question: "Hạn thanh toán?", text: "Ba mươi ngày.", digest: "a".repeat(64) }] });
  await act(async () => button(profile, "Sources and access").click());
  expect(profile.textContent?.includes("Automatic learning from all personal conversations is currently unavailable.")).toBe(!available);
  await act(async () => button(profile, "Review as a lesson").click());
  expect([...profile.querySelectorAll("input")].some(input => input.value === "Hạn thanh toán?")).toBe(available);
});

it("shows the limits of future desktop conversations when the host can verify them", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, creationEpoch: "initial", lessons: [], canEnableAllPersonal: true, desktopForwardOnly: true,
    controls: { sourceIds: [], delegations: [], phone: false } });
  const profile = await mount();
  apiMock.mockResolvedValueOnce({ conversations: [], rooms: [], examples: [] });
  await act(async () => button(profile, "Sources and access").click());
  expect(button(profile, "Allow learning from new desktop conversations").disabled).toBe(false);
  expect(profile.textContent).toContain("enable AI Twin for each phone whose new messages you want to use");
  expect(profile.textContent).toContain("Earlier, imported and queued messages are excluded.");
  expect(profile.textContent).toContain("A long conversation with no branches can qualify");
  expect(profile.textContent).toContain("fit within 2,000 rows and the memory limit");
  expect(profile.textContent).toContain("Each pass checks up to 4,000 messages. You can continue a paused scan.");
});

it("keeps successful phone access after the owner closes the subsequent history review", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view={ twin, canEnablePhone:true, creationEpoch:"initial", lessons:[], controls:{sourceIds:[],delegations:[],phone:false} };
  apiMock.mockResolvedValueOnce(view).mockResolvedValueOnce({conversations:[],rooms:[],examples:[]});
  const profile=await mount();
  await act(async()=>button(profile,"Sources and access").click());
  apiMock.mockResolvedValueOnce({...view,twin:{...twin,revision:2},controls:{...view.controls,phone:true}})
    .mockRejectedValueOnce(new ApiError("twin_review_declined",409,{error:"twin_review_declined"}));
  await act(async()=>button(profile,"Allow phone access").click());
  expect(profile.textContent).toContain("Revoke phone access");
  expect(profile.textContent).toContain("Cancelled");
  expect(profile.textContent).not.toContain("Couldn’t save");
  apiMock.mockResolvedValueOnce({conversations:[],rooms:[],examples:[]});
  await act(async()=>button(profile,"Try again").click());
  expect(profile.textContent).not.toContain("Cancelled");
});

it("does not claim to retain a draft when the first lookup is declined",async()=>{
  const twin = { id:"fixture",name:"Twin",style:"",revision:1,paused:false,createdAt:1,updatedAt:1 };
  apiMock.mockResolvedValueOnce({twin,creationEpoch:"initial",lessons:[],controls:{sourceIds:[],delegations:[],phone:false}});
  const profile=await mount();
  await act(async()=>button(profile,"Try a reply").click());
  const input=profile.querySelector("textarea")!;
  await act(async()=>fill(input,"When do packages ship?"));
  apiMock.mockRejectedValueOnce(new ApiError("twin_review_declined",409,{error:"twin_review_declined"}));
  await act(async()=>button(profile,"Look up a lesson").click());
  expect(input.value).toBe("When do packages ship?");
  expect(profile.textContent).toContain("Cancelled");
  expect(profile.textContent).not.toContain("Your draft is still here");
});

it("continues a partial scan when the owner requests the next batch", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, canEnableAllPersonal: true, creationEpoch: "initial", lessons: [], controls: { sourceIds: [], delegations: [], phone: false, allPersonal: true } });
  const profile = await mount();
  apiMock.mockResolvedValueOnce({ conversations: [], rooms: [], examples: [], personalDiscovery: "scanning" });
  await act(async () => button(profile, "Sources and access").click());
  expect(profile.textContent).toContain("Checking which personal conversations are eligible");
  apiMock.mockResolvedValueOnce({ conversations: [], rooms: [], examples: [], personalDiscovery: "too_large" });
  await act(async () => button(profile, "Continue checking conversations").click());
  expect(profile.textContent).toContain("exceeds the current verification limit");
});

it("pauses long-running checks and lets the owner continue", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, canEnableAllPersonal: true, creationEpoch: "initial", lessons: [], controls: { sourceIds: [], delegations: [], phone: false, allPersonal: true } });
  const profile = await mount();
  apiMock.mockResolvedValueOnce({ conversations: [], rooms: [], examples: [], personalDiscovery: "scanning" });
  await act(async () => button(profile, "Sources and access").click());
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 46_000);
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
    const calls = apiMock.mock.calls.length;
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
    expect(apiMock.mock.calls).toHaveLength(calls);
    apiMock.mockResolvedValueOnce({ conversations: [], rooms: [], examples: [] });
    await act(async () => button(profile, "Continue checking conversations").click());
    expect(apiMock.mock.calls).toHaveLength(calls + 1);
  } finally { now.mockRestore(); }
});

it("waits for an explicit retry when workspace changes interrupt verification", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, canEnableAllPersonal: true, creationEpoch: "initial", lessons: [], controls: { sourceIds: [], delegations: [], phone: false, allPersonal: true } });
  const profile = await mount();
  apiMock.mockResolvedValueOnce({ conversations: [], rooms: [], examples: [], personalDiscovery: "workspace_changed" });
  await act(async () => button(profile, "Sources and access").click());
  expect(profile.textContent).toContain("Verification paused because saved data kept changing");
  const calls = apiMock.mock.calls.length;
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 650)); });
  expect(apiMock.mock.calls).toHaveLength(calls);
  apiMock.mockResolvedValueOnce({ conversations: [], rooms: [], examples: [] });
  await act(async () => button(profile, "Continue checking conversations").click());
  expect(apiMock.mock.calls).toHaveLength(calls + 1);
  expect(profile.textContent).not.toContain("Verification paused");
});

it("shows approved lessons when an automatic cold profile check finishes", async () => {
  vi.useFakeTimers();
  try {
    const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
    const base = { twin, creationEpoch: "initial", controls: { sourceIds: [], delegations: [], phone: false } };
    apiMock.mockResolvedValueOnce({ ...base, lessons: [], savedVerification: "scanning" });
    apiMock.mockResolvedValueOnce({ ...base, lessons: [{ id: "lesson", origin: "conversation", source: "owner", question: "When do we ship?", answer: "Friday.", allowProvider: true, updatedAt: 1 }] });
    const profile = await mount();
    await act(async () => button(profile, "Try a reply").click());
    const draft = profile.querySelector("textarea")!;
    await act(async () => fill(draft, "Keep this draft while checking approved lessons."));
    await act(async () => { await vi.advanceTimersByTimeAsync(520); });
    expect(profile.querySelector("textarea")?.value).toBe("Keep this draft while checking approved lessons.");
    expect(apiMock).toHaveBeenCalledTimes(2);
    expect(apiMock.mock.calls[1]).toMatchObject(["/api/ai-twin", { background: true }]);
    await act(async () => button(profile, "Private lessons").click());
    expect(profile.textContent).toContain("When do we ship?");
    expect(profile.textContent).not.toContain("Some saved lessons still need verification");
  } finally { vi.useRealTimers(); }
});

it("resumes a cold saved profile, limits background reads and offers an explicit retry", async () => {
  vi.useFakeTimers();
  try {
    const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
    const base = { twin, creationEpoch: "initial", lessons: [], controls: { sourceIds: [], delegations: [], phone: false } };
    let status: string | undefined = "scanning";
    apiMock.mockImplementation(async () => ({ ...base, ...(status && { savedVerification: status }) }));
    const profile = await mount();
    for (let i = 0; i < 10; i++) await act(async () => { await vi.advanceTimersByTimeAsync(520); });
    expect(apiMock).toHaveBeenCalledTimes(9);
    expect(profile.textContent).toContain("Verification paused");
    status = "workspace_changed";
    await act(async () => button(profile, "Continue checking conversations").click());
    await act(async () => { await vi.advanceTimersByTimeAsync(25); });
    expect(profile.textContent).toContain("saved data kept changing");
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(apiMock).toHaveBeenCalledTimes(10);
    status = undefined;
    await act(async () => button(profile, "Continue checking conversations").click());
    await act(async () => { await vi.advanceTimersByTimeAsync(25); });
    expect(apiMock).toHaveBeenCalledTimes(11);
    expect(apiMock.mock.calls.every(([path, options]) => path === "/api/ai-twin" && !options?.method)).toBe(true);
    expect(profile.textContent).not.toContain("Continue checking conversations");
  } finally { vi.useRealTimers(); }
});

it("shows verification while an exact lookup warms, pauses on workspace changes and retries locally", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, creationEpoch: "initial", lessons: [], controls: { sourceIds: [], delegations: [], phone: false } });
  const profile = await mount();
  await act(async () => button(profile, "Try a reply").click());
  const input = profile.querySelector("textarea")!;
  await act(async () => fill(input, "When do packages ship?"));
  apiMock.mockResolvedValueOnce({ lesson: null, verification: "scanning" });
  apiMock.mockResolvedValueOnce({ lesson: null, verification: "workspace_changed" });
  await act(async () => button(profile, "Look up a lesson").click());
  expect(profile.textContent).toContain("Checking the saved lesson’s source");
  expect(profile.textContent).not.toContain("There’s no saved lesson");
  await act(async () => button(profile, "Continue checking the lesson").click());
  expect(profile.textContent).toContain("Verification paused because saved data kept changing");
  const requests = apiMock.mock.calls.length;
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
  expect(apiMock.mock.calls).toHaveLength(requests);
  apiMock.mockResolvedValueOnce({ lesson: { question: "When do packages ship?", answer: "Friday at noon." } });
  await act(async () => button(profile, "Continue checking the lesson").click());
  expect(profile.textContent).toContain("Friday at noon.");
  expect(apiMock.mock.calls.slice(1).every(([path, init]) => path === "/api/ai-twin/lookup" && !JSON.parse(String(init?.body)).useProvider)).toBe(true);
});

it("checks the local document lesson store only after an exact lookup confirms absence", async () => {
  const source = await import("./knowledge/twin-source-lessons");
  const local = vi.spyOn(source, "lookupSourceLesson").mockResolvedValue(null);
  try {
    const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
    apiMock.mockResolvedValueOnce({ twin, desktopForwardOnly: true, canReviewOwnerStyle: true, creationEpoch: "initial", lessons: [], controls: { sourceIds: [], delegations: [], phone: false } });
    const profile = await mount();
    await act(async () => button(profile, "Try a reply").click());
    const input = profile.querySelector("textarea")!;
    await act(async () => fill(input, "When do packages ship?"));
    apiMock.mockResolvedValueOnce({ lesson: null, verification: "scanning" });
    apiMock.mockResolvedValueOnce({ lesson: null, verification: "incomplete" });
    await act(async () => button(profile, "Look up a lesson").click());
    expect(local).not.toHaveBeenCalled();
    await act(async () => button(profile, "Continue checking the lesson").click());
    expect(local).not.toHaveBeenCalled();
    expect(profile.textContent).not.toContain("There’s no saved lesson");
    apiMock.mockResolvedValueOnce({ lesson: null });
    await act(async () => button(profile, "Continue checking the lesson").click());
    expect(local).toHaveBeenCalledTimes(1);
  } finally { local.mockRestore(); }
});

it("labels the confirmation of an older desktop answer and sends it with the reviewed digest", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial", desktopForwardOnly: true, lessons: [], controls: { sourceIds: ["older"], delegations: [], phone: false } };
  const digest = "a".repeat(64);
  apiMock.mockImplementation(async path => path === "/api/ai-twin/learning"
    ? { conversations: [{ id: "older", label: "Previous chat" }], rooms: [], examples: [{ thread: "older", message: "reply", digest,
      question: "When do we open?", text: "Every weekday morning.", needsOwnerConfirmation: true }] } : view);
  const profile = await mount();
  await act(async () => button(profile, "Sources and access").click());
  await act(async () => button(profile, "Review as a lesson").click());
  expect(button(profile, "Confirm this is my answer and save").disabled).toBe(false);
  await act(async () => { profile.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  const request = apiMock.mock.calls.find(([path]) => path === "/api/ai-twin/lessons");
  expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({ example: { thread: "older", message: "reply", digest, confirmMyAnswer: true }, allowProvider: false });
});

it("retains both profile fields after the owner cancels or times out during review", async () => {
  const twin = { id: "same", name: "Original", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  apiMock.mockResolvedValueOnce({ twin, creationEpoch: "initial" });
  const profile = await mount();
  await act(async () => button(profile, "Edit profile").click());
  await act(async () => {
    fill(profile.querySelector("input")!, "New name");
    fill(profile.querySelector("textarea")!, "New style");
  });
  apiMock.mockRejectedValueOnce(new ApiError("twin_review_declined", 409, { error: "twin_review_declined" }));
  await act(async () => button(profile, "Save").click());
  expect(profile.querySelector("input")?.value).toBe("New name");
  expect(profile.querySelector("textarea")?.value).toBe("New style");
  expect(apiMock).toHaveBeenCalledTimes(2);
});

it("keeps a saving editor mounted when the native review returns focus to the same profile", async () => {
  const twin = { id: "same", name: "Original", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, creationEpoch: "initial" };
  vi.stubGlobal("ogb", { isReturningFromTwinReview: () => true });
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  await act(async () => button(profile, "Edit profile").click());
  const name = profile.querySelector("input")!;
  await act(async () => fill(name, "New name"));
  let finish!: (result: typeof view) => void;
  apiMock.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => button(profile, "Save").click());
  apiMock.mockResolvedValueOnce(view);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(profile.querySelector("input")).toBe(name);
  await act(async () => finish({ ...view, twin: { ...twin, name: "New name", revision: 2 } }));
  expect(profile.textContent).toContain("New name");
});

it("restores a manual lesson after refocus only on the same profile revision", async () => {
  const twin = { id: "fixture", name: "Twin", style: "", revision: 1, paused: false, createdAt: 1, updatedAt: 1 };
  const view = { twin, lessons: [], creationEpoch: "initial", controls: { sourceIds: [], delegations: [], phone: false } };
  apiMock.mockResolvedValueOnce(view);
  const profile = await mount();
  await act(async () => button(profile,"Private lessons").click());
  await act(async () => button(profile,"Teach a lesson").click());
  await act(async () => {
    fill(profile.querySelector("input")!, "What time?");
    fill(profile.querySelector("textarea")!, "Still typing");
  });
  apiMock.mockResolvedValueOnce(view);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(profile.querySelector("textarea")?.value).toBe("Still typing");
  apiMock.mockResolvedValueOnce({...view,twin:{...twin,revision:2}});
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(profile.querySelector("textarea")?.value).not.toBe("Still typing");
});

it("drops unsaved profile content and a pending deletion when the account changes in the same workspace", async () => {
  const listeners = new Set<()=>void>();
  vi.stubGlobal("ogb",{personalAccount:{onChange:(listener:()=>void)=>{
    listeners.add(listener);
    return ()=>{listeners.delete(listener);};
  }}});
  const twin = { id:"fixture",name:"Original AI",style:"Existing",revision:1,paused:false,createdAt:1,updatedAt:1 };
  apiMock.mockResolvedValue({twin,creationEpoch:"initial"});
  const profile = await mount();
  await act(async () => button(profile,"Edit profile").click());
  await act(async () => fill(profile.querySelector("textarea")!,"Private draft"));
  const change=async()=>act(async()=>{ for (const f of listeners) f(); });
  await change();
  expect(profile.querySelector("textarea")?.value).not.toBe("Private draft");
  await act(async () => button(profile,"Delete AI Twin").click());
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  await change();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(profile.textContent).toContain("Original AI");
  expect(apiMock.mock.calls.every(call=>!call[1]?.method)).toBe(true);
});
