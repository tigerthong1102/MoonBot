import { expect, it } from "vitest";
import type { Routine } from "../shared/routines.ts";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("keeps a report paused and accepts only one simultaneous save of the same business offer", async () => {
  const fixture = await launchVerificationServer();
  const { url } = fixture.info;
  try {
    const { bot } = await runControlOmb(["new-bot", "--name", "Reports", "--url", url]) as { bot: { id: string } };
    const input = {
      fromBusinessOffer: true, botId: bot.id, name: "Invoices", prompt: "Prepare a local draft.", resultsThreadId: null,
      enabled: false, access: "read-gmail", schedule: { type: "cron", expression: "0 8 * * 1-5", timeZone: "Asia/Ho_Chi_Minh" },
    };
    const save = (body: unknown) => fetch(url + "/api/routines", {
      method: "POST", headers: { origin: url, "content-type": "application/json" }, body: JSON.stringify(body),
    });
    expect((await save({ ...input, enabled: true })).status).toBe(400);
    expect((await save({ ...input, access: "read-and-draft" })).status).toBe(400);
    const responses = await Promise.all([save(input), save(input)]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
    expect(await responses.find(response => response.status === 409)!.json()).toMatchObject({ code: "business_offer_exists" });
    const saved = await fetch(url + "/api/routines").then(response => response.json()) as { routines: Routine[] };
    expect(saved.routines.filter(item => item.botId === bot.id)).toEqual([
      expect.objectContaining({ enabled: false, nextRunAt: null, access: input.access, schedule: input.schedule }),
    ]);
    expect((await save({ ...input, schedule: { ...input.schedule, expression: "30 9 * * 1-5" } })).status).toBe(201);
  } finally { await fixture.close(); }
}, 90_000);
