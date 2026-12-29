import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AGENTMAIL_CONSENT } from "../../shared/email.ts";
import { TEXTING_TERMS } from "../../shared/imessage.ts";
import { encryptBrowserState } from "../browser-sites.ts";
import { EMAIL_FILE, EMAIL_KEY_FILE, EmailStore } from "./store.ts";

const scratch: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "mail-access-"));
  scratch.push(root);
  return { root, file: join(root, EMAIL_FILE), key: join(root, EMAIL_KEY_FILE), mail: new EmailStore(root) };
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function mailbox(name: string) {
  return { address: name + "@example.test", username: name, password: "fixture", imap: { host: "imap.example.test", port: 993, secure: true }, connectedAt: 1 };
}

it.each(["store", "key", "restore permissions"])("preserves all mailbox restrictions and refuses writes with a damaged %s", problem => {
  const { root, file, key, mail } = fixture();
  expect(mail.put(mailbox("shared"))).toBe(true);
  expect(mail.assign("one", mailbox("private"), TEXTING_TERMS)).toBe(true);
  mail.forget("two", "disconnect");
  const original = readFileSync(file), originalKey = readFileSync(key);
  const roster = join(root, "email-restored.json");
  if (problem === "store") writeFileSync(file, "unreadable fixture");
  if (problem === "key") rmSync(key);
  if (problem === "restore permissions") writeFileSync(roster, "unreadable fixture");
  const damaged = readFileSync(file);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const broken = new EmailStore(root);
  expect(broken.readable()).toBe(false);
  expect(broken.list()).toEqual([]);
  for (const id of ["one", "two", "another"]) {
    expect(broken.disconnected(id)).toBe(true);
    expect(broken.disconnectedRevision(id)).toBeUndefined();
    expect(broken.canUseShared(id)).toBe(false);
    expect(broken.forBot(id)).toEqual([]);
  }
  expect(broken.put(mailbox("other"))).toBe(false);
  expect(broken.assign("one", mailbox("new"), TEXTING_TERMS)).toBe(false);
  expect(broken.reserveManaged("one", "example.test", TEXTING_TERMS, AGENTMAIL_CONSENT)).toBeUndefined();
  expect(broken.claimMailRun("one")).toBeUndefined();
  expect(() => broken.quarantine("other")).toThrow("Mailbox permissions");
  broken.forget("two", "shared");
  expect(readFileSync(file)).toEqual(damaged);
  if (problem === "key") expect(existsSync(key)).toBe(false);
  else expect(readFileSync(key)).toEqual(originalKey);
  expect(warning).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(warning.mock.calls)).not.toContain("fixture");
  writeFileSync(file, original);
  writeFileSync(key, originalKey);
  rmSync(roster, { force: true });
  const recovered = new EmailStore(root);
  expect(recovered.forBot("one")).toEqual([mailbox("private")]);
  expect(recovered.forBot("two")).toEqual([]);
  expect(recovered.forBot("another")).toEqual([mailbox("shared")]);
});

it("rotates only the affected disconnection and invalidates previous approvals across restarts and reconnects", () => {
  const { root, file, key, mail } = fixture();
  mail.forget("legacy", "disconnect");
  const legacy = { version: 1, accounts: [mailbox("shared")], disconnected: ["legacy"] };
  writeFileSync(file, encryptBrowserState(JSON.stringify(legacy), readFileSync(key, "utf8").trim()));
  const loaded = new EmailStore(root);
  const first = loaded.disconnectedRevision("legacy");
  expect(first).toBeTruthy();
  loaded.forget("other", "disconnect");
  const other = loaded.disconnectedRevision("other");
  expect(new EmailStore(root).disconnectedRevision("legacy")).toBe(first);
  loaded.forget("legacy", "disconnect");
  expect(loaded.disconnectedRevision("legacy")).not.toBe(first);
  expect(loaded.assign("legacy", mailbox("private"), TEXTING_TERMS)).toBe(true);
  expect(loaded.disconnectedRevision("legacy")).toBeUndefined();
  expect(loaded.canUseShared("legacy")).toBe(false);
  loaded.quarantine("legacy");
  const moved = loaded.disconnectedRevision("legacy");
  expect(moved).toBeTruthy();
  expect(moved).not.toBe(first);
  expect(new EmailStore(root).disconnectedRevision("legacy")).toBe(moved);
  expect(loaded.disconnectedRevision("other")).toBe(other);
  loaded.forget("legacy", "shared");
  expect(loaded.disconnectedRevision("legacy")).toBeUndefined();
  expect(loaded.canUseShared("legacy")).toBe(true);
  expect(new EmailStore(root).forBot("legacy")).toEqual([mailbox("shared")]);
});
