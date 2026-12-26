// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { hasUnsentBrowserNotes, pageSlot, readPage, recoverableSlot, storePage } from "./evidence-book";
import { inlineText, pastedImage } from "./annotation-output";
import type { Tray } from "./evidence-batch";

function fixture(tab: string) {
  const tray: Tray & { tab: string } = { tab, notes: [{
    key:"opaque", before:{ text:"page-private", anchor:"opaque-server-handle", image:"private-image", pick:{
      kind:"browser", what:"element", pageUrl:"https://private.test/?token=private", title:"private", viewport:{width:390,height:800},
    } }, comment:"Change the price", intent:"change", images:[new File(["note"],"private-attachment.png")],
  }] };
  return tray;
}
afterEach(() => { localStorage.clear(); vi.useRealTimers(); });

it("persists only opt-in text, separates people, pages and tabs, and forgets accepted drafts", async () => {
  const root = await pageSlot("workspace:user", "https://x.test/?auth_token=abc");
  const slot = root + ".tab";
  expect(root).not.toContain("auth_token");
  expect(root).not.toContain("user");
  expect(await pageSlot("workspace:user2","https://x.test/?auth_token=abc")).not.toBe(root);
  expect(await pageSlot("workspace:user","https://x.test/")).not.toBe(root);
  const page = fixture("tab");
  readPage(page,slot);
  storePage(page);
  expect(localStorage.getItem(slot)).toBeNull();
  page.remember = true;
  storePage(page);
  expect(localStorage.getItem(slot)).not.toMatch(/opaque|private|token|https/);
  expect(hasUnsentBrowserNotes([page],"tab")).toBe(true);
  expect(hasUnsentBrowserNotes([page],"other")).toBe(false);
  const restored: Tray & { tab: string } = { ...fixture("tab"), notes:[] };
  readPage(restored,slot);
  expect(restored.recovered).toEqual([{comment:"Change the price",intent:"change"}]);
  expect(recoverableSlot(root,root+".new",false)).toBe(root+".new");
  expect(recoverableSlot(root,root+".new",true)).toBe(slot);
  page.notes[0]!.accepted = true;
  storePage(page);
  expect(hasUnsentBrowserNotes([page])).toBe(false);
  expect(localStorage.getItem(slot)).toBeNull();
  storePage(restored);
  expect(restored.failedSave).toBe(true);
  expect(localStorage.getItem(slot)).toBeNull();
});

it("expires stored text, rejects malformed data and refuses ambiguous recovery", async () => {
  vi.useFakeTimers();
  const root = await pageSlot("w","https://local.test");
  for (const tab of ["one","two"]) {
    const page = fixture(tab);
    page.remember = true;
    readPage(page,root+"."+tab);
    storePage(page);
  }
  expect(recoverableSlot(root,root+".new",true)).toBe(root+".new");
  vi.advanceTimersByTime(8*24*60*60*1000);
  const expired = fixture("one");
  readPage(expired,root+".one");
  expect(expired.recovered).toBeUndefined();
  expect(localStorage.getItem(root+".one")).toBeNull();
  localStorage.setItem(root+".two","{");
  const invalid = fixture("two");
  readPage(invalid,root+".two");
  expect(invalid.failedSave).toBe(true);
  expect(invalid.recovered).toBeUndefined();
});

it("normalizes Unicode snippets without splitting code points and gives clipboard text priority", () => {
  expect(inlineText(" A\r\n  B  ")).toBe("A B");
  expect(inlineText("A😊",2)).toBe("A");
  const image = new File(["img"],"image.png",{type:"image/png"});
  const data = { files:[image], items:[{type:image.type,getAsFile:()=>image}], getData:()=>"text" };
  expect(pastedImage({clipboardData:data})).toBeNull();
  expect(pastedImage({clipboardData:{...data,getData:()=>""}})).toBe(image);
});
