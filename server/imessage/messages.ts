import { execFile } from "node:child_process";
import type { Target } from "./inbox.ts";

export interface Messages {
  authorize(target: Target, prompt: string, action: string, signal: AbortSignal): Promise<string | null>;
  check(target: Target, account: string, signal: AbortSignal): Promise<void>;
  send(target: Target, account: string, text: string, signal: AbortSignal): Promise<void>;
}

// Only the fixed program is an argument. Addresses and body enter as data over stdin.
// Pin the live account, chat GUID and full audience again at the last possible point.
export const messagesProgram = String.raw`
ObjC.import('Foundation')
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const input = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)))
  if (!input.guid) return 'invalid'
  const app = Application('/System/Applications/Messages.app')
  const chat = app.chats.byId(input.guid)
  function account() {
    if (chat.id() !== input.guid) throw Error('chat')
    const a = chat.account()
    if (!a.enabled() || a.serviceType() !== 'iMessage' || a.connectionStatus() !== 'connected') throw Error('account')
    const peers = chat.participants().map(function (p) { return p.handle() }).sort()
    if (JSON.stringify(peers) !== JSON.stringify(input.members)) throw Error('audience')
    const key = a.id()
    if (!key || (input.account && key !== input.account)) throw Error('identity')
    return key
  }
  const id = account()
  if (input.mode === 'check' && id === input.account) return 'verified'
  if (input.mode === 'authorize') {
    const ui = Application.currentApplication()
    ui.includeStandardAdditions = true
    ui.activate()
    const recipients = input.members.join('\n')
    try {
      const result = ui.displayDialog(recipients + '\n\n' + input.prompt, {
        withTitle: 'StartupBot · iMessage', buttons: ['Cancel', input.action],
        defaultButton: 'Cancel', cancelButton: 'Cancel', givingUpAfter: 90
      })
      if (result.gaveUp || result.buttonReturned !== input.action) return 'cancel'
    } catch (_) { return 'cancel' }
    if (account() !== id) throw Error('changed')
    return JSON.stringify({account:id})
  }
  if (input.mode !== 'send' || id !== input.account || !input.text) throw Error('invalid')
  app.send(input.text, {to:chat})
  return 'submitted'
}
`;

export function runMessages(data: object, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error("messages_unavailable"));
    if (signal.aborted || process.platform !== "darwin") return failed();
    const child = execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", messagesProgram],
      { windowsHide: true, signal, timeout: 110_000, maxBuffer: 4096, env: { PATH: "/usr/bin:/bin" } },
      (error, stdout) => error ? failed() : resolve(stdout.trim()));
    child.stdin?.on("error", failed);
    child.stdin?.end(JSON.stringify(data));
  });
}

export const appleMessages: Messages = {
  async authorize({ guid, chat, account: expected }, prompt, action, signal) {
    const result = await runMessages({ mode: "authorize", guid, account: expected, members: chat.members, prompt, action }, signal);
    if (result === "cancel") return null;
    const account = JSON.parse(result).account;
    if (typeof account !== "string" || !account) throw new Error("messages_unavailable");
    return account;
  },
  async check({ guid, chat }, account, signal) {
    if (await runMessages({ mode: "check", guid, members: chat.members, account }, signal) !== "verified") throw new Error("chat_changed");
  },
  async send({ guid, chat }, account, text, signal) {
    if (await runMessages({ mode: "send", guid, members: chat.members, account, text }, signal) !== "submitted") {
      throw new Error("send_unknown");
    }
  },
};
