import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { startFakeConnectedApps } from "./testing/fake-connected-apps.ts";
import type { Routine } from "../shared/routines.ts";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("keeps a report paused and accepts only one simultaneous save of the same business offer", async () => {
  const apps = await startFakeConnectedApps();
  apps.connected = { gmail: true };
  apps.accounts = { gmail: [{ id: "ca_invoices", status: "ACTIVE" }] };
  const fixture = await launchVerificationServer({
    ...process.env, OMB_COMPOSIO_BROKER_URL: apps.url, OMB_COMPOSIO_BROKER_TOKEN: apps.token,
  }).catch(async error => {
    await apps.close();
    throw error;
  });
  const { url } = fixture.info;
  try {
    const { bot } = await runControlOmb(["new-bot", "--name", "Reports", "--url", url]) as { bot: { id: string } };
    const input = {
      businessReport: { template: "invoices", days: 7 },
      businessOfferKey: "business-offer:" + createHash("sha256").update(JSON.stringify(["local", bot.id, "gmail", "ca_invoices", "invoices"])).digest("hex"),
      fromBusinessOffer: true, botId: bot.id, name: "Invoices", prompt: "Prepare a local draft.", resultsThreadId: null,
      enabled: false, access: "read-gmail", schedule: { type: "cron", expression: "0 8 * * 1-5", timeZone: "Asia/Ho_Chi_Minh" },
    };
    const suggestions = async () => {
      const response = await fetch(url + "/api/routines?reportBot=" + encodeURIComponent(bot.id));
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await suggestions()).toMatchObject({ offers: [] });
    apps.inventoryComplete = true;
    expect(await suggestions()).toMatchObject({
      offers: expect.arrayContaining([{ source: "Gmail", template: "invoices", key: input.businessOfferKey }]),
    });
    expect(JSON.stringify(await suggestions())).not.toContain("ca_invoices");
    const save = (body: unknown) => fetch(url + "/api/routines", {
      method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    apps.inventoryComplete = false;
    expect((await save(input)).status).toBe(400);
    apps.inventoryComplete = true;
    expect((await save({ ...input, enabled: true })).status).toBe(400);
    expect((await save({ ...input, access: "read-and-draft" })).status).toBe(400);
    const responses = await Promise.all([save(input), save(input)]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    expect(await responses.find(response => response.status === 409)!.json()).toMatchObject({ code: "business_offer_exists" });
    expect(await suggestions()).toMatchObject({ offers: [{ template: "receivables", source: "Gmail" }] });
    expect((await save({ ...input, name: " Invoices  ", prompt: " Prepare a local draft. " })).status).toBe(409);
    expect((await save({ ...input, name: "Hóa đơn", prompt: "Soạn báo cáo hóa đơn." })).status).toBe(409);
    const saved = await fetch(url + "/api/routines").then(response => response.json()) as { routines: Routine[] };
    expect(saved.routines.filter(item => item.botId === bot.id)).toEqual([
      expect.objectContaining({ enabled: false, nextRunAt: null, access: input.access, schedule: input.schedule }),
    ]);
    expect((await save({ ...input, schedule: { ...input.schedule, expression: "30 9 * * 1-5" } })).status).toBe(201);
    apps.accounts = { gmail: [{ id: "ca_replacement", status: "ACTIVE" }] };
    expect((await save(input)).status).toBe(400);
    apps.connected.gmail = false;
    apps.accounts = {};
    expect((await save(input)).status).toBe(400);
  } finally { await fixture.close(); await apps.close(); }
}, 90_000);
