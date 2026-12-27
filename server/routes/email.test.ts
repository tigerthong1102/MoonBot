import { describe, expect, it } from "vitest";
import type { EmailService } from "../email/service.ts";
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

describe("Personal Cloud shared mailbox approval", () => {
  function setup() {
    let authorized = true, disconnected = true, revision = "first";
    const account = { kind: "session", scopes: ["admin"], via: "cookie", session: { scopes: ["admin"] } };
    const service = {
      mounted: () => true,
      store: {
        readable: () => true, disconnected: () => disconnected, disconnectedRevision: () => revision,
        forget: (id: string, action: string) => { expect([id, action]).toEqual(["one", "shared"]); disconnected = false; },
      },
    } as unknown as EmailService;
    const route = createEmailRoutes({ service, sharedOwner: (_auth, id) => authorized && id === "one" });
    async function call(method: string, data?: object, auth: object = account, change?: () => void, bot = "one") {
      const result: { status?: number; body?: { disconnected?: boolean; disconnectedRevision?: string } } = {};
      await route({
        req: { headers: { "content-type": "application/json" } }, res: { setHeader() {} },
        path: "/api/email/shared-access/" + bot, method, auth,
        json: (_res: unknown, status: number, body: object) => Object.assign(result, { status, body }),
        readBody: async () => { change?.(); return data; },
      } as never);
      return result;
    }
    return { call, account, revoke: () => { authorized = false; }, rotate: () => { revision = "second"; } };
  }
  it("only grants the bot and disconnection reviewed by the signed-in owner", async () => {
    const f = setup();
    const status = await f.call("GET");
    expect(status).toMatchObject({ status: 200, body: { disconnected: true, disconnectedRevision: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    const approval = { useShared: true, disconnectedRevision: status.body!.disconnectedRevision };
    expect((await f.call("PUT", approval, undefined, undefined, "other")).status).toBe(403);
    expect((await f.call("PUT", approval, undefined, f.rotate)).status).toBe(409);
    const fresh = await f.call("GET");
    expect(fresh.body!.disconnected).toBe(true);
    expect(await f.call("PUT", { useShared: true, disconnectedRevision: fresh.body!.disconnectedRevision })).toEqual({ status: 200, body: { disconnected: false } });
    expect((await f.call("PUT", approval)).status).toBe(409);
  });
  it("excludes service loopback, clients, installations, tickets and revoked owners", async () => {
    const f = setup();
    for (const auth of [{ kind: "loopback", scopes: ["admin"] }, { ...f.account, via: "ticket" },
      { ...f.account, scopes: ["client"] }, { ...f.account, session: { installation: "device" } }]) {
      expect((await f.call("GET", undefined, auth)).status).toBe(403);
    }
    const status = await f.call("GET");
    expect((await f.call("PUT", { useShared: true, disconnectedRevision: status.body!.disconnectedRevision }, undefined, f.revoke)).status).toBe(403);
  });
});
