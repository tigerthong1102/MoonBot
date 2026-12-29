import { execFile } from "node:child_process";

// Read only the two open Messages controls. No synthetic clicks or keystrokes.
// The participant is selected by account + canonical handle, never by focus.
export const firstMessageProgram = String.raw`
ObjC.import('AppKit')
ObjC.import('ApplicationServices')
function run() {
  const input = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(
    $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding)))
  const app = Application('/System/Applications/Messages.app')
  function active() {
    const list = app.accounts().filter(function(a) {
      try { return a.serviceType() === 'iMessage' && a.enabled() && a.connectionStatus() === 'connected' }
      catch (_) { return false }
    })
    if (list.length !== 1 || !list[0].id()) throw Error('account')
    return list[0]
  }
  const account = active()
  const id = account.id()
  const recipient = account.participants.byName(input.to)
  function validate() {
    if (active().id() !== id || !recipient.exists() || recipient.id() !== id + ':' + input.to ||
        recipient.handle() !== input.to || recipient.account().id() !== id) throw Error('identity')
    for (const service of ['iMessage','any','SMS','RCS']) {
      if (app.chats.byId(service + ';-;' + input.to).exists()) throw Error('existing')
    }
  }
  function get(el, key) {
    const out = Ref()
    if ($.AXUIElementCopyAttributeValue(el, $(key), out) !== 0) return null
    return ObjC.castRefToObject(out[0])
  }
  function at(el, path) {
    for (const i of path) {
      const children = get(el, 'AXChildren')
      if (!children || i >= children.count) throw Error('layout')
      el = children.objectAtIndex(i)
    }
    return el
  }
  function value(el, key) {
    const result = get(el, key)
    return result === null ? null : ObjC.unwrap(result)
  }
  function phone(s) { return String(s).replace(/[\s().\u200e\u200f-]/g,'') }
  function verifyUI() {
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.apple.MobileSMS')
    if (Number(apps.count) !== 1) throw Error('process')
    const wins = get($.AXUIElementCreateApplication(apps.objectAtIndex(0).processIdentifier), 'AXWindows')
    if (!wins || Number(wins.count) !== 2) throw Error('windows')
    let sender = false, destination = false
    for (let i = 0; i < 2; i++) {
      const w = wins.objectAtIndex(i), pane = at(w, [0,0])
      if (value(w, 'AXTitle') === 'iMessage') {
        const pop = at(pane, [8])
        sender = value(pop, 'AXRole') === 'AXPopUpButton' && phone(value(pop, 'AXValue')) === input.from
      } else {
        const target = at(pane,[1]), field = at(pane,[3,0,1,1])
        const labels = String(value(target, 'AXDescription')).split(',')
        destination = value(target, 'AXRole') === 'AXPopUpButton' &&
          labels.length <= 2 && labels.every(s => phone(s) === input.to) &&
          value(field, 'AXRole') === 'AXTextField' && value(field, 'AXNumberOfCharacters') === 0 &&
          [null, ''].includes(value(field, 'AXValue')) &&
          value(field, 'AXPlaceholderValue') === 'iMessage'
      }
    }
    if (!sender) throw Error('sender')
    if (!destination) throw Error('destination')
  }
  validate()
  verifyUI()
  if (input.mode === 'review') return JSON.stringify({ account:id })
  if (input.mode === 'confirm') {
    const ui = Application.currentApplication()
    ui.includeStandardAdditions = true
    try {
      ui.activate()
      const send = input.vi ? 'Gửi' : 'Send'
      const cancel = input.vi ? 'Hủy' : 'Cancel'
      const answer = ui.displayDialog(input.from + ' → ' + input.to + '\n\n' + input.text, {
        withTitle: 'StartupBot · iMessage', buttons: [cancel, send], defaultButton: cancel, cancelButton: cancel, givingUpAfter: 60
      })
      if (answer.gaveUp || answer.buttonReturned !== send) return 'cancel'
    } catch (_) { return 'cancel' }
    validate()
    verifyUI()
    return 'confirmed'
  }
  if (input.mode !== 'send' || input.account !== id || !input.text || Date.now() >= input.expires) throw Error('expired')
  validate()
  verifyUI()
  if (Date.now() >= input.expires) throw Error('expired')
  app.send(input.text, {to:recipient})
  return 'submitted'
}
`;

export type DirectMessage = { from: string; to: string; text: string };
export type FirstRequest = DirectMessage & ({ mode: "review" } | { mode: "confirm"; vi: boolean } | { mode: "send"; account: string; expires: number });

export function submitFirstRequest(input: FirstRequest, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error("mac_route_unavailable"));
    if (process.platform !== "darwin") return failed();
    const child = execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", firstMessageProgram],
      { windowsHide: true, signal, timeout: 80_000, maxBuffer: 4096, env: { PATH: "/usr/bin:/bin" } },
      (error, stdout, stderr) => {
        if (!error) return resolve(stdout.trim());
        // Never surface native diagnostics, which may contain account identifiers or message text.
        const reason = /Error: (account|identity|existing|layout|windows|sender|destination|process)\b/.exec(stderr)?.[1];
        if (reason && input.mode === "review") return reject(new Error("mac_route_" + reason));
        failed();
      });
    child.stdin?.on("error", failed);
    child.stdin?.end(JSON.stringify(input));
  });
}
