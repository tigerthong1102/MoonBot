// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import html from "../../apps/ai-pilot/commercial/index.html?raw";
import { memoryPanel } from "../../apps/ai-pilot/commercial/memory-ui.js";

const el = (id) => document.getElementById(id);
const profile = { view: "a", period: { id: "p" }, state: "active", models: ["first", "second"] };
const receipt = { reply: "Summary", cost: 4, pending: 0 };

function edit(field, value, event = "input") {
  field.value = value;
  field.dispatchEvent(new Event(event));
}

function setup() {
  document.body.innerHTML = html.split("<body>")[1].split("</body>")[0];
  const api = vi.fn().mockResolvedValue(receipt);
  const refresh = vi.fn();
  const insert = vi.fn(() => true);
  let send;
  const show = memoryPanel({
    api, refresh, insert, usd: String, chat: () => "Chat text",
    bind(form, run, type, render) {
      expect(form).toBe(el("memoryExtract"));
      expect(type).toBe("submit");
      send = () => run().finally(render);
    },
  });
  show(profile);
  const note = el("memoryText");
  const { model, approved, budget } = el("memoryExtract").elements;
  edit(model, "first", "change");
  edit(note, "Draft");
  return { note, model, approved, budget, show, api, refresh, insert, send };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

it("requires fresh consent for the exact note, model and budget before one paid request", async () => {
  const { note, model, approved, budget, api, send } = setup();
  const submit = el("memorySubmit");
  await send();
  for (const change of [
    () => edit(note, "Edited"),
    () => edit(model, "second", "change"),
    () => edit(budget, "0.02"),
  ]) {
    approved.click();
    expect(submit.disabled).toBe(false);
    change();
    expect(approved.checked).toBe(false);
    expect(submit.disabled).toBe(true);
    await send();
  }
  expect(api).not.toHaveBeenCalled();
  approved.click();
  await Promise.all([send(), send()]);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith("work", expect.objectContaining({
    approved: true, kind: "memory", step: 0, model: "second", budget: 20000, text: "Edited", period: "p",
  }));
  expect(approved.checked).toBe(false);
  expect(note.value).toBe("Edited");
  el("memoryApply").click();
  expect(note.value).toBe("Summary");
  expect(api).toHaveBeenCalledTimes(1);
});

it("keeps copies, drafts and multibyte TXT round trips local while enforcing the smaller AI limit", async () => {
  const { note, model, approved, api, insert, refresh, send } = setup();
  el("memoryCopy").click();
  el("memoryInsert").click();
  expect(insert).toHaveBeenCalledWith("Chat text");
  const text = "ệ".repeat(6000);
  edit(note, text);
  const save = vi.fn(() => "blob:local");
  vi.stubGlobal("URL", { createObjectURL: save, revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  el("memorySave").click();
  const blob = save.mock.calls[0][0];
  expect(blob.size).toBe(18000);
  el("memoryClear").click();
  const file = el("memoryFile");
  const load = async (data) => {
    Object.defineProperty(file, "files", { configurable: true, value: [new File([data], "notes.txt")] });
    await file.onchange();
  };
  await load(blob);
  expect(note.value).toBe(text);
  edit(model, "first", "change");
  expect(approved.disabled).toBe(true);
  expect(el("memoryInsert").disabled).toBe(true);
  expect(el("memoryStatus").textContent).toContain("6.000 byte");
  await send();
  await load("a".repeat(6001));
  expect(note.value).toBe(text);
  await load("a".repeat(24001));
  expect(note.value).toBe(text);
  expect(el("memoryStatus").textContent).toContain("24.000");
  edit(note, "ệ".repeat(2000));
  expect(approved.disabled).toBe(false);
  expect(api).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it.each(["clear", "account", "period", "logout"])("handles a late paid response after %s", async (action) => {
  const { note, approved, api, refresh, send, show } = setup();
  let release;
  api.mockReturnValue(new Promise((resolve) => { release = resolve; }));
  approved.click();
  const pending = send();
  expect(api).toHaveBeenCalledTimes(1);
  if (action === "clear") el("memoryClear").click();
  if (action === "account") show({ ...profile, view: "b" });
  if (action === "period") show({ ...profile, period: { id: "next" } });
  if (action === "logout") show();
  expect(note.value).toBe("");
  edit(note, "New draft");
  release(receipt);
  await pending;
  expect(refresh).toHaveBeenCalledTimes(action === "clear" ? 1 : 0);
  expect(note.value).toBe("New draft");
  expect(el("memoryResult").hidden).toBe(true);
  expect(el("memorySuggestion").value).toBe("");
  expect(el("memoryCost").textContent).toBe("");
});

it("preserves the receipt when refreshing the account fails", async () => {
  const { approved, refresh, send } = setup();
  refresh.mockRejectedValue(new Error("offline"));
  approved.click();
  await send();
  expect(el("memoryCost").textContent).toContain("Đã dùng 4 · Tạm giữ 0");
  expect(el("memoryCost").textContent).toContain("Chưa cập nhật");
  expect(el("memorySuggestion").value).toBe("Summary");
});

it("undo restores local drafts and suggestions without repeating or reversing the charge", async () => {
  const { note, approved, api, send, show } = setup();
  const undo = el("memoryUndo"), restore = el("memoryRestore");
  const suggestion = el("memorySuggestion");
  const modal = vi.fn();
  vi.stubGlobal("confirm", modal);
  el("memoryCopy").click();
  expect(note.value).toBe("Chat text");
  expect(undo.hidden).toBe(false);
  approved.click();
  undo.click();
  expect(note.value).toBe("Draft");
  expect(approved.checked).toBe(false);
  expect(undo.hidden).toBe(true);
  approved.click();
  await send();
  edit(suggestion, "Reviewed summary");
  approved.click();
  await send();
  expect(suggestion.value).toBe("Summary");
  expect(restore.hidden).toBe(false);
  restore.click();
  expect(suggestion.value).toBe("Reviewed summary");
  expect(el("memoryCost").textContent).toContain("Đã dùng 4");
  el("memoryApply").click();
  expect(note.value).toBe("Reviewed summary");
  undo.click();
  expect(note.value).toBe("Draft");
  expect(modal).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledTimes(2);
  el("memoryCopy").click();
  show({ ...profile, view: "b" });
  expect(undo.hidden).toBe(true);
  expect(restore.hidden).toBe(true);
  undo.click();
  restore.click();
  expect(note.value).toBe("");
  expect(suggestion.value).toBe("");
});
