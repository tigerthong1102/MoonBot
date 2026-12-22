// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { messageActions, messageGestures } from "../cloudflare/control-plane/inbox/public/inbox-actions.js";
import { conversationTools } from "../cloudflare/control-plane/inbox/public/inbox-tools.js";

vi.mock("../cloudflare/control-plane/inbox/public/inbox-i18n.js", () => ({ t: key => key }));
vi.mock("../cloudflare/control-plane/inbox/public/inbox-safety.js", () => ({ requestDownload: vi.fn() }));
vi.mock("../cloudflare/control-plane/inbox/public/inbox-documents.js", () => ({
  documentKind: name => name.endsWith(".pdf") ? "pdf" : undefined,
  showDocument: vi.fn(),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  sessionStorage.clear();
});

function press(target, type, x = 4) {
  target.dispatchEvent(new PointerEvent(type, {
    isPrimary: true, pointerType: "touch", pointerId: 1, button: 0, clientX: x, clientY: 6, bubbles: true,
  }));
}

it("distinguishes tap, hold, scrolling, interrupted gestures and keyboard menus", () => {
  vi.useFakeTimers();
  const target = document.createElement("div"), tap = vi.fn(), menu = vi.fn();
  document.body.append(target);
  messageGestures(target, tap, menu);
  for (const event of ["pointercancel", "pointermove", "pointerleave", "lostpointercapture", "pointerup"]) {
    press(target, "pointerdown");
    press(target, event, 30);
    vi.advanceTimersByTime(600);
  }
  expect(menu).not.toHaveBeenCalled();
  target.click();
  expect(tap).toHaveBeenCalledOnce();
  press(target, "pointerdown");
  vi.advanceTimersByTime(460);
  expect(menu).toHaveBeenCalledWith(4, 6);
  press(target, "pointerup");
  target.click();
  expect(tap).toHaveBeenCalledOnce();
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true }));
  expect(menu).toHaveBeenCalledTimes(2);
});

const el = id => document.getElementById(id);
const node = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });

function setup(kind, remove=false) {
  const deleteSelection = vi.fn(), sendReferences = vi.fn(), useSkill = vi.fn();
  document.body.innerHTML = '<div id="timeline"><ol id="posts"><li data-seq="1"><div class="bubble"></div></li></ol></div><form id="compose"><textarea id="draft" maxlength="8000"></textarea><button id="attach"></button></form>';
  const reply = vi.fn(), select = vi.fn(), stageFiles = vi.fn();
  const room = { id: "one", state: "active" };
  const actions = messageActions({
    el, node, icon: () => node("i", ""), account: () => "test", room: () => room, roomName: r => r.id,
    destinations: () => [room, { id: "two", state: "active" }], status: vi.fn(), select, stageFiles, sendReferences, useSkill, deleteSelection,
    button: (text, fn) => Object.assign(node("button", text), { type: "button", onclick: fn }),
  });
  const row = el("posts").firstElementChild;
  actions.connect(row, { kind, body: "Example.pdf", fileSize: 20, seq: 1 }, reply, remove, kind === "skill");
  const open = () => row.firstElementChild.dispatchEvent(new MouseEvent("contextmenu", { clientX: 50, clientY: 25 }));
  const find = text => [...document.querySelectorAll("dialog button")].find(b => b.textContent === text);
  return { actions, open, find, reply, select, stageFiles, sendReferences, useSkill, row, deleteSelection };
}

it.each(["text", "file", "task", "skill"])("right-click actions for %s respect type and permissions", kind => {
  const { open, find, reply } = setup(kind);
  open();
  expect(Boolean(find("code.saveAsFile") ?? find("attach.download"))).toBe(kind === "file" || kind === "skill");
  expect(find("common.delete")).toBeDefined();
  find("chat.reply").click();
  expect(reply).toHaveBeenCalledWith("");
  open();
  find("❤️").click();
  expect(reply).toHaveBeenLastCalledWith("❤️");
});

it("allows selecting and copying a document excerpt while protecting action buttons", () => {
  const { open } = setup("file");
  open();
  const dialog = document.querySelector("dialog");
  const content = node("div", "");
  content.className = "document-content";
  content.append(node("pre", "Summarize this paragraph."));
  dialog.append(content);
  for (const type of ["selectstart", "contextmenu"]) {
    const event = target => {
      const e = new Event(type, { bubbles: true, cancelable: true });
      target.dispatchEvent(e);
      return e;
    };
    expect(event(content.firstChild).defaultPrevented).toBe(false);
    expect(event(content.firstChild.firstChild).defaultPrevented).toBe(false);
    expect(event(dialog.querySelector("button")).defaultPrevented).toBe(true);
  }
});

it("does not forward or delete from a stale selection after membership changes", async () => {
  const { open, find, actions, row, select, stageFiles, deleteSelection } = setup("file", true);
  const pending = Promise.withResolvers();
  vi.stubGlobal("fetch", vi.fn(() => pending.promise));
  open();
  expect(find("common.delete")).toBeDefined();
  find("trace.action.forward").click();
  const operation = find("two").onclick();
  row.remove();
  actions.refresh();
  pending.resolve(new Response("example"));
  await operation;
  expect(select).not.toHaveBeenCalled();
  expect(stageFiles).not.toHaveBeenCalled();
  expect(deleteSelection).not.toHaveBeenCalled();
});

function setupConversation() {
  document.body.innerHTML = '<form id="compose"><div><textarea id="draft" style="padding:4px;line-height:20px"></textarea><button id="expand-draft" type="button"></button></div></form>';
  for (const id of ["history","jump-latest","posts","find-bar","find-count","composer-more","extra-tools","find","find-close","find-prev","find-next","expressions"]) {
    document.body.append(Object.assign(document.createElement("div"), { id, hidden: true }));
  }
  el("find-bar").append(Object.assign(document.createElement("input"), { id: "find-text" }));
  return conversationTools({
    el, getLanguage: () => "en",
    t: (key, values) => key === "chat.find.position" ? values.index + " of " + values.count : key,
  });
}

it("finds inline photos by filename across preview states and keeps the selected result on refresh", () => {
  const tools = setupConversation();
  el("posts").innerHTML = `
    <li data-seq="1"><div class="photo-card" data-filename="Photo.PNG"><button><img alt="Photo.PNG"></button></div></li>
    <li data-seq="2"><div class="photo-card" data-filename="Photo.png"><button>Unavailable</button></div></li>
    <li data-seq="3"><div class="file-details"><strong>Notes.pdf</strong></div></li>
    <li data-seq="4"><pre>Project notes</pre></li>`;
  const find = value => {
    el("find-text").value = value;
    el("find-text").dispatchEvent(new Event("input"));
    return el("find-count").textContent;
  };
  el("find").click();
  expect(find("  photo.png ")).toBe("2 of 2");
  expect(el("posts").querySelector(".found").dataset.seq).toBe("2");
  el("find-prev").click();
  el("posts").querySelector("img").remove();
  tools.refresh();
  expect(el("find-count").textContent).toBe("1 of 2");
  expect(el("posts").querySelector(".found").dataset.seq).toBe("1");
  expect(find("Unavailable")).toBe("chat.find.noResults");
  expect(find("notes")).toBe("2 of 2");
  tools.close();
  expect(el("posts").querySelector(".found")).toBeNull();
});

it("keeps the draft and selection in the same editor and clears expansion on reset", () => {
  const tools = setupConversation();
  const draft = el("draft"), toggle = el("expand-draft");
  Object.defineProperty(draft.parentElement, "clientWidth", { value: 300 });
  Object.defineProperty(draft, "scrollHeight", { get: () => draft.value ? 108 : 28 });
  tools.resizeDraft();
  expect(toggle.hidden).toBe(true);
  draft.value = "A long note";
  draft.setSelectionRange(2, 6);
  tools.resizeDraft();
  toggle.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(draft);
  draft.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect([draft.value, draft.selectionStart, draft.selectionEnd]).toEqual(["A long note", 2, 6]);
  toggle.click();
  draft.value = "";
  tools.resizeDraft();
  expect(toggle.hidden).toBe(true);
  expect(el("compose").classList.contains("expanded")).toBe(false);
});

it.each([false,true])("confirms the right deletion scope for own and received messages (own=%s)", async own=>{
  const {open,find,deleteSelection,row,actions}=setup("text",own);
  open();
  find("common.delete").click();
  expect(deleteSelection).not.toHaveBeenCalled();
  expect(!!document.querySelector(".message-delete input:checked")).toBe(own);
  find("common.cancel").click();
  expect(deleteSelection).not.toHaveBeenCalled();
  open();
  find("common.delete").click();
  await find("common.delete").onclick();
  expect(deleteSelection).toHaveBeenCalledWith("one",[1],own);
  open();
  find("common.delete").click();
  const stale=find("common.delete");
  row.remove();
  actions.refresh();
  stale.click();
  expect(deleteSelection).toHaveBeenCalledTimes(1);
});

it("opens a matching skill so a search result is visible",()=>{
  setupConversation();
  el("posts").innerHTML='<li data-seq="1"><details class="shared-skill"><summary>Plan</summary><pre>Deliver on Friday</pre></details></li>';
  el("find").click();
  el("find-text").value="Friday";
  el("find-text").dispatchEvent(new Event("input"));
  expect(document.querySelector("details").open).toBe(true);
});

it.each(["file","skill","task","text"])("forwards %s without fetching, uploading, or changing a draft", async kind => {
  const {open,find,stageFiles,sendReferences} = setup(kind);
  vi.stubGlobal("fetch",vi.fn());
  el("draft").value = "Unrelated draft";
  open();
  find("trace.action.forward").click();
  await find("two").onclick();
  expect(sendReferences).not.toHaveBeenCalled();
  await find("personalInbox.send").onclick();
  expect(sendReferences).toHaveBeenCalledOnce();
  const [dest, [item]] = sendReferences.mock.calls[0];
  expect(dest.id).toBe("two");
  expect(item.reference).toEqual({source:{room:"one",seq:1},afterSeq:undefined});
  expect(fetch).not.toHaveBeenCalled();
  expect(stageFiles).not.toHaveBeenCalled();
  expect(el("draft").value).toBe("Unrelated draft");
});

it("keeps Use skill directly above the separate device download action", () => {
  const {open, find, useSkill, row} = setup("skill");
  expect(row.querySelector("button")).toBeNull();
  open();
  const use = find("personalInbox.saveSkill");
  expect(use.nextElementSibling).toBe(find("code.saveAsFile") ?? find("attach.download"));
  use.click();
  expect(useSkill).toHaveBeenCalledExactlyOnceWith("one", 1);
});
