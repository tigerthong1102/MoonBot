import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { messagesProgram } from "./messages.ts";

// Run the fixed script against an in-memory Messages dictionary. No Apple Events.
function fixture() {
  const anna = "anna@example.test";
  const guid = "iMessage;-;" + anna;
  const data = { guid, members: [anna], mode: "send", text: '"); app.send("unsafe", {to:other}); //', account: "bot" };
  const account = { id: () => "bot", serviceType: () => "iMessage", connectionStatus: () => "connected", enabled: () => true };
  const chat = { id: () => guid, account: () => account, participants: () => [{ handle: () => anna }] };
  const send = vi.fn();
  const displayDialog = vi.fn(() => ({ buttonReturned: "Allow replies" }));
  const Application = Object.assign(() => ({ chats: { byId: () => chat }, send }),
    { currentApplication: () => ({ activate: vi.fn(), displayDialog }) });
  const run = (input: object) => runInNewContext(messagesProgram + "\nrun()", {
    Application, ObjC: { import: vi.fn(), unwrap: (s: string) => s },
    $: { NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: JSON.stringify(input) } },
      NSString: { alloc: { initWithDataEncoding: (s: string) => s } } },
  });
  return { data, account, chat, send, displayDialog, run };
}

it("treats the entire body as data and targets only the reviewed iMessage chat", () => {
  const { data, run, chat, account, send } = fixture();
  expect(() => run({ ...data, account: "different" })).toThrow();
  expect(() => run({ ...data, guid: "any;+;other" })).toThrow();
  expect(() => run({ ...data, members: ["other@example.test"] })).toThrow();
  account.serviceType = () => "SMS";
  expect(() => run(data)).toThrow();
  expect(send).not.toHaveBeenCalled();
  account.serviceType = () => "iMessage";
  expect(run(data)).toBe("submitted");
  expect(send).toHaveBeenCalledExactlyOnceWith(data.text, { to: chat });
});

it("keeps Cancel as default and revalidates the audience after native approval", () => {
  const { data, run, displayDialog, send, chat } = fixture();
  const ask = { ...data, mode: "authorize", prompt: "Confirm", action: "Allow replies" };
  displayDialog.mockReturnValueOnce({ buttonReturned: "Cancel" });
  expect(run(ask)).toBe("cancel");
  expect(displayDialog).toHaveBeenCalledWith("anna@example.test\n\nConfirm", expect.objectContaining({ defaultButton: "Cancel" }));
  expect(JSON.parse(run(ask))).toEqual({ account: "bot" });
  displayDialog.mockImplementationOnce(() => {
    chat.participants = () => [];
    return { buttonReturned: "Allow replies" };
  });
  expect(() => run(ask)).toThrow("audience");
  expect(send).not.toHaveBeenCalled();
});

it("checks the live account and exact chat before generation without sending or showing a dialog", () => {
  const { data, run, send, displayDialog, account } = fixture();
  expect(run({ ...data, mode: "check" })).toBe("verified");
  account.id = () => "another-account";
  expect(() => run({ ...data, mode: "check" })).toThrow();
  expect(() => run({ ...data, mode: "authorize", action: "Send code" })).toThrow();
  expect(displayDialog).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
