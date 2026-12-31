// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pasteAttachment } from "@/lib/composer-attachments";
import type { PaidFiles } from "./paid-draft";
import { planImageUnits, usePaidFiles } from "./paid-files";

let root: Root;
let picker: ReturnType<typeof usePaidFiles>;
let files: PaidFiles;
const setFiles = vi.fn();
function Probe({owner, checking, text, images}: {owner?:string; checking:boolean; text:string; images:boolean}) {
  picker = usePaidFiles({key:owner, files, setFiles, text}, true, images, checking);
  return null;
}
const render = (owner?:string, checking=false, text="", images=false) =>
  flushSync(() => root.render(createElement(Probe, {owner, checking, text, images})));

beforeEach(async () => {
  await import("@/lib/browser-chat-intake");
  root = createRoot(document.createElement("div"));
  files = {documents:[]};
  setFiles.mockClear();
  render("A");
});
afterEach(() => flushSync(() => root.unmount()));

it("discards a late native selection and a stale callback after an owner change", () => {
  expect(picker.open()).toBe(true);
  const file = new File(["private"], "memo.txt");
  const pick = picker.pick;
  render("B");
  flushSync(() => { pick([file]); picker.pick([file], true); });
  expect(picker.pending).toBe(false);
  expect(setFiles).not.toHaveBeenCalled();
});

it.each(["cancel", "switch"])("does not publish pending bytes after %s, or queue another read", async action => {
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  const file = new File(["A"], "a.txt", {type:"text/plain"});
  const read = vi.spyOn(file, "arrayBuffer").mockImplementation(async () => { await wait; return new Uint8Array([65]).buffer; });
  flushSync(() => { picker.pick([file]); picker.pick([file]); });
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  if (action === "cancel") flushSync(() => picker.cancel());
  else render("B");
  resume();
  await vi.waitFor(() => expect(picker.pending).toBe(false));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(setFiles).not.toHaveBeenCalled();
});

it.each(["A", "B"])("reads once during verification and publishes only to the original owner, verified=%s", async owner => {
  const pending = Promise.withResolvers<ArrayBuffer>();
  const file = new File(["A"], "a.txt", {type:"text/plain"});
  const read = vi.spyOn(file, "arrayBuffer").mockReturnValue(pending.promise);
  flushSync(() => picker.pick([file]));
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  render("A", true);
  await vi.dynamicImportSettled();
  render(owner);
  await vi.dynamicImportSettled();
  pending.resolve(new Uint8Array([65]).buffer);
  await vi.waitFor(() => expect(picker.pending).toBe(false));
  expect(read).toHaveBeenCalledTimes(1);
  expect(setFiles).toHaveBeenCalledTimes(owner === "A" ? 1 : 0);
  if (owner === "A") expect(setFiles.mock.calls[0]?.[0]).toMatchObject({documents:[{text:"a.txt\nA"}]});
});

it.each([
  ["large.txt", "ệ".repeat(3400)],
  ["escape.txt", '"'.repeat(5000)],
  ["empty.txt", "   "],
  ["path\nname.txt", "bad"],
  ["photo.jpg", "photo"],
])("rejects %s before it enters the draft", async (name, text) => {
  flushSync(() => picker.pick([new File([text], name)]));
  await vi.waitFor(() => expect(picker.pending).toBe(false));
  expect(picker.notice).toBeTruthy();
  expect(setFiles).not.toHaveBeenCalled();
});

it("keeps the draft private during verification and blocks unsupported images", () => {
  const doc = pasteAttachment("memo.txt\nsecret");
  files = {documents:[doc], photos:{images:["scan","photo"], owners:[doc.id,""], sizes:[2,3]}};
  render(undefined, true);
  expect(picker.payload).toBeUndefined();
  expect(picker.prompt).toBe("");
  expect(picker.denied).toBe(true);
  render("A");
  expect(picker.denied).toBe(true);
  picker.remove(doc.id);
  expect(setFiles).toHaveBeenCalledWith({documents:[],photos:{images:["photo"], owners:[""], sizes:[3]}});
});

it("measures the escaped file prompt even without photos and keeps the draft editable", () => {
  const doc = pasteAttachment("a.txt\n" + '"'.repeat(4901) + "a");
  expect(new TextEncoder().encode(JSON.stringify([doc.text])).length).toBe(9814);
  files = {documents:[doc]};
  render("A", false, "Read");
  expect(picker.notice).toBeTruthy();
  expect(picker.denied).toBe(true);
  expect(picker.payload?.documents).toEqual([doc.text]);
  expect(setFiles).not.toHaveBeenCalled();
  files = {documents:[pasteAttachment("a.txt\n" + "a".repeat(9803))]};
  render("A", false, "Read");
  expect(picker.denied).toBe(false);
  render("A", false, '"'.repeat(1000));
  expect(picker.denied).toBe(true);
  render("A", false, "Read");
  expect(picker.denied).toBe(false);
  expect(setFiles).not.toHaveBeenCalled();
});

it("counts UTF-8, filenames and the serialized question at the combined image boundary", () => {
  const doc = pasteAttachment("a.txt\n" + "界".repeat(375) + "aa");
  files = { documents:[doc],photos:{images:Array(3).fill("large"), owners:Array(3).fill(""), sizes:Array(3).fill(1)} };
  render("A",false,"Read",true);
  expect(picker.denied).toBe(false);
  render("A",false,"Read!",true);
  expect(picker.denied).toBe(true);
  expect(picker.payload?.images).toHaveLength(3);
  expect(picker.payload?.documents).toEqual([doc.text]);
});

it("matches the paid gateway image size bands before sending",()=>{
  const jpeg=(n:number)=>"data:image/jpeg;base64,"+btoa(String.fromCharCode(255,216,255,192,0,11,8,0,24,n>>8,n%256,1,0,0,0,255,217));
  expect(planImageUnits(jpeg(512))).toBe(1200);
  expect(planImageUnits(jpeg(513))).toBe(4096);
  expect(planImageUnits("unknown")).toBe(4096);
  files={documents:[],photos:{images:Array(4).fill(jpeg(1024)),owners:Array(4).fill(""),sizes:Array(4).fill(10)}};
  render("A");
  expect(picker.denied).toBe(true);
  expect(picker.notice).toBeTruthy();
  expect(picker.payload?.images).toHaveLength(4);
});
