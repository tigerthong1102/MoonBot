import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { AGENTMAIL_CONSENT } from "../shared/email.ts";
import { TEXTING_TERMS } from "../shared/imessage.ts";
import { createEmailHost } from "./email/host.ts";
import { createEmailService } from "./email/service.ts";
import { EmailStore } from "./email/store.ts";
import { lineRegistry } from "./imessage/line-registry.ts";
import {
  applyPendingWorkspaceRestore, commitPendingWorkspaceRestore, createWorkspaceBackup,
  omittedFromWorkspaceBackup, stageWorkspaceBackup, stagedWorkspaceData,
} from "./workspace-backup.ts";

const options = { password: "synthetic workspace test password" };
const scratch: string[] = [];
function workspace(...ids: string[]) {
  const root = mkdtempSync(join(tmpdir(), "messaging-restore-"));
  scratch.push(root);
  writeFileSync(join(root, "bots.json"), JSON.stringify(ids.map(id => ({ id }))));
  return root;
}
afterEach(() => { for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true }); });

async function restore(root: string, archive: string) {
  const staged = await stageWorkspaceBackup(root, archive, options);
  const { data } = stagedWorkspaceData(root, staged.id);
  for (const name of ["email-key", "email.json.enc", "email-restored.json", "texting-lines.sqlite", "texting-lines.sqlite.review-required"]) {
    expect(existsSync(join(data, name)), name).toBe(false);
  }
  commitPendingWorkspaceRestore(root, staged.id);
  expect(applyPendingWorkspaceRestore(root)).toMatchObject({ restored: true });
}

function mailbox(address: string) {
  return { address, username: address, password: "fixture", imap: { host: "imap.example.test", port: 993, secure: true }, connectedAt: 1 };
}

it("requires fresh approval for shared and dedicated mail after restore, including matching bot IDs", async () => {
  const source = workspace("personal", "off", "legacy", "local", "managed");
  const sender = new EmailStore(source);
  expect(sender.assign("personal", mailbox("source@example.test"), TEXTING_TERMS)).toBe(true);
  sender.forget("off", "disconnect");
  const backup = await createWorkspaceBackup(source, options);
  const destination = workspace("local", "managed");
  const shared = mailbox("shared@example.test"), local = mailbox("local@example.test");
  const before = new EmailStore(destination);
  expect(before.put(shared)).toBe(true);
  expect(before.assign("local", local, TEXTING_TERMS)).toBe(true);
  const previous = before.assignmentId("local");
  const claim = before.reserveManaged("managed", "mail.example.test", TEXTING_TERMS, AGENTMAIL_CONSENT)!;
  expect(before.assign("managed", mailbox(claim.address), TEXTING_TERMS, claim.id)).toBe(true);
  const sealed = readFileSync(join(destination, "email.json.enc"));
  await restore(destination, backup.path);
  expect(readFileSync(join(destination, "email.json.enc"))).toEqual(sealed);
  const service = createEmailService({ dataDir: destination, publicOnly: false,
    discover: { fetchText: async () => null, mx: async () => [], srv: async () => [], cname: async () => [], reverse: async () => [] },
    test: { mailbox: async () => ({ messages: 0 }), sending: async () => {} } });
  const host = createEmailHost({ service, dataDir: destination, bot: id => ({ id, name: id }),
    inRoom: () => false, appendMessage: () => {}, markOutside: () => {}, dedicatedAllowed: () => true });
  const mail = service.store;
  expect(mail.list()).toEqual([shared]);
  expect(mail.hasDedicated()).toBe(false);
  const initialRevision = mail.disconnectedRevision("legacy");
  expect(initialRevision).toBeTruthy();
  expect(mail.forBot("new")).toEqual([shared]);
  for (const bot of ["personal", "off", "legacy", "local", "managed"]) {
    expect(mail.disconnected(bot)).toBe(true);
    expect(mail.forBot(bot)).toEqual([]);
    expect(mail.dedicated(bot)).toBeUndefined();
    expect(mail.assignmentId(bot)).toBeUndefined();
    expect(host.prompt({ id: bot, name: bot })).toBe("");
    const denied = await host.handle({ method: "tools/call", params: { name: "EMAIL_LIST_MAILBOXES", arguments: {} } },
      { botId: bot, threadId: "thread" }, () => {});
    expect(denied).toMatchObject({ isError: true });
    expect(JSON.stringify(denied)).not.toContain("@");
  }
  expect(mail.managed("managed")).not.toHaveProperty("address");
  expect(mail.managedConnected("managed")).toBe(false);
  expect(mail.put(local)).toBe(false);
  expect(mail.assign("new", local, TEXTING_TERMS)).toBe(false);
  const fields = { address: local.address, password: "fresh fixture" };
  expect((await service.connect(fields)).ok).toBe(false);
  const owner = { botId: "local", acceptedTerms: TEXTING_TERMS, valid: () => true } as const;
  expect((await service.connect(fields, undefined, owner)).ok).toBe(true);
  expect(mail.assignmentId("local")).not.toBe(previous);
  expect(mail.dedicated("local")?.password).toBe(fields.password);
  const renewed = mail.reserveManaged("managed", claim.domain, TEXTING_TERMS, AGENTMAIL_CONSENT)!;
  expect(renewed.id).toBe(claim.id);
  expect(mail.assign("managed", mailbox(renewed.address), TEXTING_TERMS, renewed.id)).toBe(true);
  expect(mail.managedConnected("managed")).toBe(true);
  mail.forget("off", "shared");
  expect(mail.assign("personal", mailbox("new@example.test"), TEXTING_TERMS)).toBe(true);
  const restarted = new EmailStore(destination);
  expect(restarted.disconnectedRevision("legacy")).toBe(initialRevision);
  expect(restarted.forBot("off")).toEqual([shared]);
  expect(restarted.forBot("legacy")).toEqual([]);
  expect(restarted.forBot("personal")).toEqual([mailbox("new@example.test")]);
  await restore(destination, backup.path);
  expect(new EmailStore(destination).disconnectedRevision("legacy")).not.toBe(initialRevision);
  expect(new EmailStore(destination).forBot("off")).toEqual([]);
  expect(new EmailStore(destination).forBot("local")).toEqual([]);
});

const ledger = "texting-lines.sqlite";
const line = { kind: "dedicated" as const, number: "+12025550110", resourceId: "fixture", revision: "one" };

it("keeps newer local reservations when restoring an older backup and allows only the same verified binding", async () => {
  const root = workspace("first", "next");
  const path = join(root, ledger);
  lineRegistry(path, "project").close();
  const older = await createWorkspaceBackup(root, options);
  const live = lineRegistry(path, "project");
  try { expect(live.allocate("first", [line])).toEqual(line); } finally { live.close(); }
  const bytes = readFileSync(path);
  await restore(root, older.path);
  expect(readFileSync(path)).toEqual(bytes);
  const restored = lineRegistry(path, "project");
  try {
    expect(restored.allocate("first", [line])).toEqual(line);
    expect(() => restored.allocate("first", [{ ...line, revision: "changed" }])).toThrow("changed");
    expect(() => restored.allocate("next", [line])).toThrow("unresolved");
    rmSync(path + ".review-required");
    expect(() => restored.allocate("next", [line])).toThrow("no_available_line");
    expect(restored.get("next")).toBeUndefined();
  } finally { restored.close(); }
});

it("blocks pool reuse on a fresh destination even after a restart and denies later shared mail", async () => {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) expect(omittedFromWorkspaceBackup(ledger + suffix)).toBe(true);
  const source = workspace("first");
  const live = lineRegistry(join(source, ledger), "project");
  try { live.allocate("first", [line]); } finally { live.close(); }
  const backup = await createWorkspaceBackup(source, options);
  const destination = workspace();
  await restore(destination, backup.path);
  expect(existsSync(join(destination, ledger))).toBe(false);
  for (const bot of ["next", "first"]) {
    const fresh = lineRegistry(join(destination, ledger), "project");
    try {
      expect(() => fresh.allocate(bot, [line])).toThrow("unresolved");
      expect(fresh.get(bot)).toBeUndefined();
    } finally { fresh.close(); }
  }
  expect(new EmailStore(destination).put(mailbox("later@example.test"))).toBe(true);
  expect(new EmailStore(destination).forBot("first")).toEqual([]);
});
