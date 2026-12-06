import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTwinSourceGenerations } from "./desktop-twin-revocations.ts";
import { expect, it, onTestFinished } from "vitest";
import { createDesktopTwinProvenance, fingerprintDesktopTwinRows, DESKTOP_TWIN_PROOF_SCHEMA, stageDesktopTwinRow, stripDesktopTwinProvenance } from "./desktop-twin-provenance.ts";
import type { RequestAuth } from "./request-auth.ts";
import type { Message } from "./store.ts";

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE messages(thread_id TEXT,id TEXT,role TEXT,kind TEXT,text TEXT,at INTEGER,json TEXT)");
  db.exec(DESKTOP_TWIN_PROOF_SCHEMA);
  const fleet = new Map([["phone", "one"], ["second", "two"]]);
  const folder = mkdtempSync(join(tmpdir(), "phone-authority-"));
  const registry = createTwinSourceGenerations(folder, () => undefined);
  onTestFinished(() => { registry.close(); rmSync(folder, { recursive: true, force: true }); });
  const proof = createDesktopTwinProvenance(() => db, undefined, () => fleet, registry.phoneAuthority);
  const phone = { kind: "loopback", scopes: ["admin"], companionDevice: "phone" } as const;
  const owner = { kind: "loopback", scopes: ["admin"], desktopOwner: true } as const;
  const scope = randomUUID(), thread = randomUUID(), bot = randomUUID();
  async function send(auth: RequestAuth, during?: () => void) {
    const message: Message = { id: randomUUID(), at: 1, role: "user", kind: "text", text: "Synthetic.", sendId: randomUUID() };
    await proof.capture(auth, thread, message.sendId!, message.text!, () => scope, async () => {
      stageDesktopTwinRow(db, thread, message);
      during?.();
      return { ok: true, threadId: thread, message };
    });
    return message;
  }
  return { db, folder, registry, fleet, proof, phone, owner, scope, thread, bot, send };
}

it("binds the desktop grant to a live device and epoch, including across server restart", async () => {
  const { db, registry, fleet, proof, phone, owner, scope, thread, bot, send } = fixture();
  const before = randomUUID();
  proof.opened(phone, bot, before, () => scope);
  expect(proof.ownsThread(scope, bot, before)).toBe(false);
  const on = proof.phoneGrants.change("phone", scope, null, true)!;
  proof.opened(phone, bot, thread, () => scope);
  expect(proof.ownsThread(scope, bot, thread)).toBe(true);
  const localLine = await send(owner), mobileLine = await send(phone);
  const reopened = createDesktopTwinProvenance(() => db, undefined, () => fleet, registry.phoneAuthority);
  expect(reopened.proves(scope, thread, [localLine, mobileLine])).toBe(true);
  for (const other of [{ ...phone, companionDevice: "second" }, { ...phone, desktopOwner: true }, { ...phone, trust: "service" },
    { kind: "session", scopes: ["admin"], via: "bearer", session: { id: "phone" } }] as RequestAuth[]) {
    expect(proof.proves(scope, thread, [await send(other)])).toBe(false);
  }
  const fingerprints = fingerprintDesktopTwinRows([localLine, mobileLine])!;
  expect(reopened.provesFingerprints(scope, thread, fingerprints)).toBe(true);
  const witness = reopened.witness();
  expect(witness).toBeDefined();
  fleet.delete("phone");
  expect(reopened.witness()).toBe(witness);
  expect(reopened.provesFingerprints(scope, thread, fingerprints)).toBe(false);
  expect(reopened.ownsThread(scope, bot, thread)).toBe(false);
  expect(reopened.proves(scope, thread, [mobileLine])).toBe(false);
  fleet.set("phone", "new pairing credential");
  expect(proof.phoneGrants.read("phone", scope)?.enabled).toBe(false);
  expect(proof.phoneGrants.change("phone", scope, on.version, true)).toBeUndefined();
  proof.phoneGrants.change("phone", scope, null, true);
  expect(proof.proves(scope, thread, [mobileLine])).toBe(false);
  db.close();
});

it("withdraws in-flight sends and never revives receipts after reauthorization", async () => {
  const { db, proof, phone, owner, scope, thread, bot, send } = fixture();
  proof.opened(owner, bot, thread, () => scope);
  const on = proof.phoneGrants.change("phone", scope, null, true)!;
  const old = await send(phone);
  const inFlight = await send(phone, () => { proof.phoneGrants.change("phone", scope, on.version, false); });
  const off = proof.phoneGrants.read("phone", scope)!;
  expect(proof.phoneGrants.change("phone", scope, on.version, true)).toBeUndefined();
  proof.phoneGrants.change("phone", scope, off.version, true);
  expect(proof.proves(scope, thread, [old])).toBe(false);
  expect(proof.proves(scope, thread, [inFlight])).toBe(false);
  expect(proof.proves(scope, thread, [await send(phone)])).toBe(true);
  proof.retainEpoch(randomUUID());
  expect(proof.phoneGrants.read("phone", scope)?.enabled).toBe(false);
  stripDesktopTwinProvenance(db);
  expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name LIKE 'desktop_twin_%'").get()).toBeUndefined();
  db.close();
});

it("rejects a restored pre-withdrawal grant and its receipts after reopening the durable registry", async () => {
  const { db, folder, registry, fleet, proof, phone, scope, thread, bot, send } = fixture();
  const grant = proof.phoneGrants.change("phone", scope, null, true)!;
  proof.opened(phone, bot, thread, () => scope);
  const message = await send(phone);
  expect(proof.proves(scope, thread, [message])).toBe(true);
  const snapshot = join(folder, "snapshot.db");
  db.prepare("VACUUM INTO ?").run(snapshot);
  proof.phoneGrants.change("phone", scope, grant.version, false);
  db.close();
  const backup = new DatabaseSync(snapshot);
  registry.close();
  const restored = createDesktopTwinProvenance(() => backup, undefined, () => fleet, registry.phoneAuthority);
  expect(restored.phoneGrants.read("phone", scope)?.enabled).toBe(false);
  expect(restored.ownsThread(scope, bot, thread)).toBe(false);
  expect(restored.proves(scope, thread, [message])).toBe(false);
  expect(restored.phoneGrants.change("phone", scope, grant.version, true)?.enabled).toBe(true);
  expect(restored.proves(scope, thread, [message])).toBe(false);
  backup.close();
});

it("fails closed if the transcript write aborts after durable withdrawal", async () => {
  const { db, proof, phone, scope, thread, bot, send } = fixture();
  const grant = proof.phoneGrants.change("phone", scope, null, true)!;
  proof.opened(phone, bot, thread, () => scope);
  const message = await send(phone);
  db.exec("CREATE TRIGGER abort_grant BEFORE UPDATE ON desktop_twin_phone_grants BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
  expect(() => proof.phoneGrants.change("phone", scope, grant.version, false)).toThrow("interrupted");
  expect(proof.phoneGrants.read("phone", scope)?.enabled).toBe(false);
  expect(proof.proves(scope, thread, [message])).toBe(false);
  db.close();
});

it.each(["disable", "retain", "forget"])("withdraws missing transcript rows through %s", action => {
  const { db, proof, scope } = fixture();
  proof.phoneGrants.change("phone", scope, null, true);
  db.exec("CREATE TEMP TABLE old AS SELECT * FROM desktop_twin_phone_grants; DELETE FROM desktop_twin_phone_grants");
  if (action === "disable") expect(proof.phoneGrants.change("phone", scope, null, false)?.enabled).toBe(false);
  if (action === "retain") proof.retainEpoch(randomUUID());
  if (action === "forget") proof.phoneGrants.forget("phone");
  db.exec("DELETE FROM desktop_twin_phone_grants; INSERT INTO desktop_twin_phone_grants SELECT * FROM old");
  expect(proof.phoneGrants.read("phone", scope)?.enabled).toBe(false);
  expect(proof.phoneGrants.active(scope).size).toBe(0);
  db.close();
});

it("does not acknowledge withdrawal while the durable registry is unavailable", () => {
  const { db, folder, registry, proof, scope } = fixture();
  const grant = proof.phoneGrants.change("phone", scope, null, true)!;
  registry.close();
  rmSync(join(folder, "revocations.sqlite"));
  expect(proof.phoneGrants.read("phone", scope)?.enabled).toBe(false);
  expect(() => proof.phoneGrants.change("phone", scope, grant.version, false)).toThrow();
  expect(() => proof.retainEpoch(randomUUID())).toThrow();
  db.close();
});

it("cannot transfer a grant to a different pairing by editing the transcript identity", () => {
  const { db, proof, scope, fleet } = fixture();
  proof.phoneGrants.change("phone", scope, null, true);
  fleet.set("phone", "replacement");
  db.prepare("UPDATE desktop_twin_phone_grants SET identity=?").run("replacement");
  expect(proof.phoneGrants.read("phone", scope)?.enabled).toBe(false);
  expect(proof.phoneGrants.active(scope).size).toBe(0);
  db.close();
});
