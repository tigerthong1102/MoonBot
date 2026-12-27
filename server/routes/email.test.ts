import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TEXTING_TERMS } from "../../shared/imessage.ts";
import { createEmailService, type EmailService } from "../email/service.ts";
import { createOwnHome, type OwnServerFacts } from "../own-home.ts";
import { SessionRegistry } from "../sessions.ts";
import { createEmailRoutes } from "./email.ts";

describe("mailbox route refusals", () => {
  async function call(admin: boolean, input: unknown, path = "/api/email/accounts", service: Partial<EmailService> = {}, type = "application/json") {
    const answers: unknown[] = [];
    await createEmailRoutes({ service: service as EmailService })({
      req: { headers: { "content-type": type } }, res: { setHeader() {} },
      path, method: "POST", auth: { scopes: admin ? ["admin"] : [] },
      json: (_res: unknown, status: number, body: unknown) => answers.push([status, body]), readBody: async () => input,
    } as never);
    return answers;
  }
  it("keeps English and identifies the owner/admin refusal", async () => {
    expect(await call(false, {})).toEqual([[403, { error: "Only the owner or an admin can manage the mailboxes.", errorKey: "serverError.mailbox.adminOnly" }]]);
  });
  it("keeps English and identifies invalid connection fields", async () => {
    expect(await call(true, {})).toEqual([[400, { error: "Enter your email address and password.", errorKey: "serverError.mailbox.addressAndPassword" }]]);
  });
  it("checks sending again with only the outgoing fields, and a test send only as JSON", async () => {
    const checked: unknown[] = [];
    const service = { checkOutgoing: async (address: string, fields: unknown) => { checked.push([address, fields]); return { ok: true }; }, sendTest: async () => ({ ok: true }) } as unknown as Partial<EmailService>;
    const at = `/api/email/accounts/${encodeURIComponent("me@shop.example")}`;
    expect(await call(true, { smtpHost: "smtp.shop.example", smtpPort: 465, smtpSecurity: "tls" }, `${at}/outgoing`, service)).toEqual([[200, { ok: true }]]);
    expect(checked).toEqual([["me@shop.example", { smtpHost: "smtp.shop.example", smtpPort: 465, smtpSecurity: "tls" }]]);
    expect(await call(true, { smtpHost: "smtp.shop.example", password: "x" }, `${at}/outgoing`, service)).toEqual([[400, { error: expect.stringContaining("outgoing server"), errorKey: "serverError.mailbox.outgoingFields" }]]);
    expect(await call(true, {}, `${at}/test`, service, "text/plain")).toEqual([[415, { error: "content-type must be application/json" }]]);
    expect(await call(true, {}, `${at}/test`, service)).toEqual([[200, { ok: true }]]);
    expect(await call(false, {}, `${at}/test`, service)).toMatchObject([[403, {}]]);
  });
});

describe("shared mailbox approval", () => {
  const cleanup: Array<() => void> = [];
  afterEach(() => { while (cleanup.length) cleanup.pop()!(); });
  const mailbox = (name: string) => ({ address: name + "@example.test", username: name, password: "fixture",
    imap: { host: "imap.example.test", port: 993, secure: true }, connectedAt: 1 });
  function setup(place: "cloud" | "server" | "desktop" = "cloud") {
    const dataDir = mkdtempSync(join(tmpdir(), "mail-approval-"));
    const email = "owner@example.test";
    const sessions = new SessionRegistry({ file: join(dataDir, "sessions.json"), emailScopes: address => address === email ? ["admin"] : null });
    cleanup.push(() => { sessions.close(); rmSync(dataDir, { recursive: true, force: true }); });
    const facts: OwnServerFacts = { managed: false, shared: false, admins: [email] };
    const server = createOwnHome({ facts: () => facts, dataDir });
    const issued = sessions.issue({ label: "Owner", scopes: ["admin"], email });
    const session = sessions.record(issued.session.id);
    if (!session) throw new Error("No owner session in fixture");
    const account = { kind: "session", scopes: ["admin"], via: "cookie", session };
    const service = createEmailService({ dataDir, publicOnly: false });
    expect(service.store.put(mailbox("shared"))).toBe(true);
    service.store.quarantine("one");
    const route = createEmailRoutes({ service, inventory: (_auth, id) => place === "desktop" && id !== "hidden",
      sharedOwner: { sessions, personalCloud: () => place === "cloud", ownServer: place === "server" ? server : undefined,
        permitted: (_auth, id) => id === "one" } });
    async function call(method: string, data?: object, auth: object = account, change?: () => void, bot = "one", endpoint = "shared-access") {
      const result: { status?: number; body?: { disconnected?: boolean; disconnectedRevision?: string; state?: string } } = {};
      await route({
        req: { headers: { "content-type": "application/json" } }, res: { setHeader() {} },
        path: "/api/email/" + endpoint + "/" + bot, method, auth,
        json: (_res: unknown, status: number, body: object) => Object.assign(result, { status, body }),
        readBody: async () => { change?.(); return data; },
      } as never);
      return result;
    }
    return { call, account, facts, store: service.store, revoke: () => sessions.revoke(issued.session.id), rotate: () => service.store.quarantine("one") };
  }
  it.each(["cloud", "server"] as const)("only grants the reviewed bot and disconnection on a personal %s", async place => {
    const f = setup(place);
    const status = await f.call("GET");
    expect(f.store.forBot("one")).toEqual([]);
    expect(status).toMatchObject({ status: 200, body: { disconnected: true, disconnectedRevision: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    const approval = { useShared: true, disconnectedRevision: status.body!.disconnectedRevision };
    expect((await f.call("PUT", approval, undefined, undefined, "other")).status).toBe(403);
    expect((await f.call("PUT", approval, undefined, f.rotate)).status).toBe(409);
    const fresh = await f.call("GET");
    expect(fresh.body!.disconnected).toBe(true);
    expect(await f.call("PUT", { useShared: true, disconnectedRevision: fresh.body!.disconnectedRevision })).toEqual({ status: 200, body: { disconnected: false } });
    expect(f.store.forBot("one")).toEqual([mailbox("shared")]);
    expect((await f.call("PUT", approval)).status).toBe(409);
    expect((await f.call("GET", undefined, f.account, undefined, "one", "bot-address")).status).toBe(404);
  });
  it.each(["cloud", "server"] as const)("rechecks the live owner registry after reading the %s approval", async place => {
    const f = setup(place);
    for (const auth of [{ kind: "loopback", scopes: ["admin"] }, { ...f.account, via: "ticket" }, { ...f.account, scopes: ["client"] },
      ...[{ installation: "device" }, { audience: "guest" }, { token: true }, { membershipAuthority: "team" }, { moveIn: "one" }]
        .map(extra => ({ ...f.account, session: { ...f.account.session, ...extra } }))]) {
      expect((await f.call("GET", undefined, auth)).status).toBe(403);
    }
    const status = await f.call("GET");
    expect((await f.call("PUT", { useShared: true, disconnectedRevision: status.body!.disconnectedRevision }, undefined, f.revoke)).status).toBe(403);
    expect(f.account.session.scopes).toContain("admin");
    expect((await f.call("GET")).status).toBe(403);
    expect(f.store.forBot("one")).toEqual([]);
  });
  it("refuses shared, managed, guest, mismatched or multi-admin servers even when eligibility changes mid-request", async () => {
    const f = setup("server");
    const approval = { useShared: true, disconnectedRevision: (await f.call("GET")).body!.disconnectedRevision };
    for (const change of [{ shared: true }, { managed: true }, { guests: true }, { admins: ["@example.test"] },
      { admins: ["other@example.test"] }, { admins: ["owner@example.test", "other@example.test"] }]) {
      const before = { ...f.facts };
      expect((await f.call("PUT", approval, undefined, () => Object.assign(f.facts, change))).status).toBe(403);
      expect(f.store.forBot("one")).toEqual([]);
      Object.assign(f.facts, before, { guests: false });
    }
  });
  it("reveals only the selected bot's connection state to the personal desktop owner", async () => {
    const f = setup("desktop");
    const owner = { kind: "loopback", desktopOwner: true, scopes: ["admin"] };
    const get = (bot: string, auth: object = owner) => f.call("GET", undefined, auth, undefined, bot, "bot-availability");
    expect((await f.call("GET")).status).toBe(403);
    expect(await get("one")).toEqual({ status: 200, body: { state: "connected" } });
    expect(f.store.remove(mailbox("shared").address)).toBe(true);
    expect(f.store.assign("one", mailbox("secret"), TEXTING_TERMS)).toBe(true);
    expect(await get("one")).toEqual({ status: 200, body: { state: "connected" } });
    expect(await get("two")).toEqual({ status: 200, body: { state: "signed-out" } });
    expect((await get("hidden")).status).toBe(403);
    for (const other of [f.account, { ...owner, trust: "service" }, { ...owner, companionDevice: "test" }, { ...owner, desktopOwner: false }]) {
      expect((await get("one", other)).status).toBe(403);
    }
    f.store.forget("one", "disconnect");
    expect(await get("one")).toEqual({ status: 200, body: { state: "signed-out" } });
  });
});
