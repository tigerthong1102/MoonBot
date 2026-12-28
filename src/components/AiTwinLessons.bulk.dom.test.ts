// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api, ApiError } from "@/state/api";
import { AI_TWIN_FORGET_MANY_PATH, AI_TWIN_LESSONS_PATH, type AiTwinLesson, type AiTwinProfile } from "../../shared/ai-twin";
import { AiTwinLessons } from "./AiTwinLessons";

vi.mock("@/state/api", async (load) => ({ ...await load<object>(), api: vi.fn() }));
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => { await act(async () => { for (const root of roots.splice(0)) root.unmount(); }); document.body.replaceChildren(); vi.mocked(api).mockReset(); });
const twin: AiTwinProfile = { id: "twin", name: "Twin", style: "", paused: false, revision: 2, createdAt: 0, updatedAt: 0 };
const lessons: AiTwinLesson[] = ["First", "Second", "Keep"].map((question) => ({ id: question, question, answer: `${question} answer`, source: "owner", updatedAt: 0 }));
function button(scope: ParentNode, text: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button ${text}`);
  return found;
}
async function openLessons() {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  const changed = vi.fn(), refresh = vi.fn();
  const render = (current = twin) => root.render(createElement(AiTwinLessons, { twin: current, lessons, changed, refresh }));
  await act(async () => render());
  await act(async () => button(host, "Private lessons").click());
  return { host, root, changed, refresh, render };
}
async function mount() {
  const { host, root, changed, refresh, render } = await openLessons();
  await act(async () => button(host, "Select lessons to forget").click());
  const checkboxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  await act(async () => { checkboxes[0]!.click(); checkboxes[1]!.click(); });
  const opener = button(host, "Forget selected lessons");
  opener.focus();
  await act(async () => opener.click());
  return { host, root, changed, refresh, render };
}

it("forgets only the clicked lesson immediately at the displayed revision", async () => {
  const { host, changed } = await openLessons();
  const view = { twin: { ...twin, revision: 3 }, creationEpoch: "initial", lessons: [lessons[0], lessons[2]] };
  vi.mocked(api).mockResolvedValueOnce(view);
  const second = [...host.querySelectorAll("button")].filter(node => node.textContent?.trim() === "Forget lesson")[1]!;
  await act(async () => second.click());
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(vi.mocked(api)).toHaveBeenCalledExactlyOnceWith(AI_TWIN_LESSONS_PATH, expect.objectContaining({ method: "DELETE" }));
  expect(JSON.parse(String(vi.mocked(api).mock.calls[0]![1]?.body))).toEqual({ id: twin.id, revision: 2, lessonId: "Second" });
  expect(changed).toHaveBeenCalledExactlyOnceWith(view);
});

it("shows exactly what will be forgotten and only sends after confirmation", async () => {
  const { host, changed } = await mount();
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain("First"); expect(dialog.textContent).toContain("Second"); expect(dialog.textContent).not.toContain("Keep");
  expect(dialog.textContent).toContain("previous replies");
  expect(dialog.querySelector("p p, p ul")).toBeNull();
  expect(vi.mocked(api)).not.toHaveBeenCalled();
  const view = { twin: { ...twin, revision: 3 }, creationEpoch: "initial", lessons: [lessons[2]] };
  vi.mocked(api).mockResolvedValueOnce(view);
  await act(async () => button(dialog, "Forget selected lessons").click());
  expect(vi.mocked(api)).toHaveBeenCalledWith(AI_TWIN_FORGET_MANY_PATH, expect.objectContaining({ method: "DELETE" }));
  expect(JSON.parse(String(vi.mocked(api).mock.calls[0]![1]?.body))).toEqual({ id: twin.id, revision: 2, lessonIds: ["First", "Second"], confirmForget: true });
  expect(changed).toHaveBeenCalledWith(view);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(button(host, "Teach a lesson"));
});

it("uses the reviewed revision and asks for refresh if the Twin changed", async () => {
  const { host, refresh, render } = await mount();
  await act(async () => render({ ...twin, revision: 3 }));
  vi.mocked(api).mockRejectedValueOnce(new ApiError("twin_changed", 409, { error: "twin_changed" }));
  await act(async () => button(document.querySelector('[role="alertdialog"]')!, "Forget selected lessons").click());
  expect(JSON.parse(String(vi.mocked(api).mock.calls[0]![1]?.body)).revision).toBe(2);
  expect(refresh).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(button(host, "Teach a lesson"));
});

it("keeps the failed draft and error when another review arrives during save", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  const first = { thread: "one", message: "first", question: "Old question?", text: "Old answer." };
  const next = { thread: "one", message: "next", question: "New question?", text: "New answer." };
  const props = { twin, lessons: [], changed: vi.fn(), refresh: vi.fn() };
  let fail: (reason: unknown) => void = () => {};
  vi.mocked(api).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: first })));
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: next })));
  await act(async () => fail(new Error("offline")));
  expect(host.querySelector<HTMLInputElement>('input:not([type="checkbox"])')?.value).toBe("Old question?");
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: { ...next } })));
  expect(host.querySelector<HTMLInputElement>('input:not([type="checkbox"])')?.value).toBe("New question?");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it("keeps edited text after a conflict and requires renewed review", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  const example = { thread: "one", message: "first", question: "Question?", text: "Original answer.", digest: "a".repeat(64) };
  const props = { twin, lessons: [], changed: vi.fn(), refresh: vi.fn(), refreshLearning: vi.fn() };
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example })));
  const answer = host.querySelector("textarea")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(answer, "My edited answer."); answer.dispatchEvent(new Event("input", { bubbles: true })); });
  vi.mocked(api).mockRejectedValueOnce(new ApiError("twin_source_review_needed", 409, { error: "twin_source_review_needed" }));
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(host.querySelector("textarea")?.value).toBe("My edited answer.");
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(props.refreshLearning).toHaveBeenCalledOnce();
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: null, allowedSources: ["one"] })));
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: { ...example, digest: "b".repeat(64) }, allowedSources: ["one"] })));
  expect(host.querySelector("textarea")?.value).toBe("My edited answer.");
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: null, allowedSources: ["one"] })));
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: { ...example, digest: "a".repeat(64) }, allowedSources: ["one"] })));
  expect(host.querySelector("textarea")?.value).toBe("My edited answer.");
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example: null, allowedSources: [] })));
  expect(host.querySelector("textarea")).toBeNull();
});

it("rechecks the original source when a reviewed draft is no longer in the suggestion list", async () => {
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); roots.push(root);
  const example = { thread: "one", message: "first", question: "Question?", text: "Original answer.", digest: "a".repeat(64) };
  const props = { twin, lessons: [], changed: vi.fn(), refresh: vi.fn(), refreshLearning: vi.fn(), allowedSources: ["one"] };
  await act(async () => root.render(createElement(AiTwinLessons, { ...props, example })));
  const answer = host.querySelector("textarea")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(answer, "My edited answer."); answer.dispatchEvent(new Event("input", { bubbles: true })); });
  const aliases = host.querySelectorAll("textarea")[1]!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(aliases, "Alternative question?");
    aliases.dispatchEvent(new Event("input", { bubbles: true }));
  });
  vi.mocked(api).mockRejectedValueOnce(new ApiError("twin_source_review_needed", 409, { error: "twin_source_review_needed" }));
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  vi.mocked(api).mockRejectedValueOnce(new ApiError("twin_source_review_needed", 409, { error: "twin_source_review_needed" }));
  await act(async () => button(host, "Check source and save").click());
  expect(host.querySelector("textarea")?.value).toBe("My edited answer.");
  const body = JSON.parse(String(vi.mocked(api).mock.calls[1]![1]?.body));
  expect(body).not.toHaveProperty("sourceThread");
  expect(body).not.toHaveProperty("aliasesText");
  expect(body).toMatchObject({ aliases: ["Alternative question?"], answer: "My edited answer.", example: { thread: "one", message: "first", digest: "a".repeat(64) } });
});
