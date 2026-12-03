import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { RoutineManager } from "./routines.ts";
import { zaloPeriodService } from "./routes/zalo-period-report.ts";
import { createZaloWebhookPilot } from "./zalo-webhook.ts";
import { zaloPeriodReports } from "./zalo-period-report.ts";
import { listenWebhookIngress } from "./webhook-ingress.ts";
import { WebhookManager } from "./webhooks.ts";

it("reports only paired webhook messages once and removes access after revocation", async () => {
  const home = mkdtempSync(join(tmpdir(), "zalo-webhook-routine-"));
  const dir = join(home, ".startupbot-qualification", "zalo-official");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "inbox.sqlite"), db = new DatabaseSync(file), observer = new DatabaseSync(file);
  chmodSync(file, 0o600);
  let time = Date.parse("2026-11-28T09:50:00Z"), serial = 0;
  const startTurn = vi.fn();
  for (const flag of ["STARTUPBOT_ZALO_OFFICIAL_PILOT", "STARTUPBOT_ZALO_OFFICIAL_WEBHOOK_PILOT", "STARTUPBOT_ZALO_LOCAL_REPORTS"]) vi.stubEnv(flag, "1");
  vi.stubEnv("STARTUPBOT_ZALO_OFFICIAL_ACCOUNT_ID", "fixture");
  const pilot = createZaloWebhookPilot(db, () => time), bot = pilot.register("fixture");
  const service = zaloPeriodService(true, { home: () => home, now: () => time });
  const manager = new RoutineManager({ file: join(home, "routines.json"), now: () => time, localReportSchedule: service,
    botState: () => "ready", createTask: () => { throw Error("unexpected task allocation"); }, startTurn });
  const ingress = await listenWebhookIngress(new WebhookManager({ file: join(home, "hooks.json"), enqueue: () => { throw Error("unexpected dispatch"); }, botState: () => "ready" }),
    { host: "127.0.0.1", port: 0, door: pilot.door });
  const event = (text: string, sender = "person") => ({ event_name: "message.text.received", message: {
    message_id: String(++serial), date: time, message_type: "CHAT_TEXT", from: { id: sender, is_bot: false },
    chat: { id: "chat", chat_type: "PRIVATE" }, text,
  } });
  const deliver = async (body: unknown) => (await fetch(ingress.baseUrl + bot.path, { method: "POST",
    signal: AbortSignal.timeout(5_000), headers: { "content-type": "application/json", "x-bot-api-secret-token": bot.secret }, body: JSON.stringify(body),
  })).status;
  try {
    const invite = pilot.invite(bot.endpoint);
    expect(await deliver(event("/pair " + invite.code))).toBe(204);
    pilot.approve(bot.endpoint, pilot.candidate(bot.endpoint)!, 7);
    const store = zaloPeriodReports(observer, "fixture", () => time);
    const schedule = store.configure(store.view()!.revision, { cadence: "daily", hour: 17, minute: 0, timeZone: "Asia/Ho_Chi_Minh" })!;
    time += 1_000;
    const message = event("Vui lòng đối soát công nợ gấp");
    expect(await deliver(message)).toBe(204);
    expect(await deliver(message)).toBe(204);
    expect(await deliver(event("Tin ngoài phạm vi", "stranger"))).toBe(204);
    time = schedule.next!;
    await manager.tick();
    await manager.tick();
    expect(store.view()!.periods).toHaveLength(1);
    expect(store.view()!.periods[0]).toMatchObject({ count: 1, examined: 1, urgent: 1 });
    expect(startTurn).not.toHaveBeenCalled();
    expect(pilot.remove(bot.endpoint)).toBe(1);
    expect(store.view()).toBeNull();
    expect(await deliver(message)).toBe(403);
  } finally {
    manager.close();
    ingress.server.closeAllConnections();
    await new Promise<void>(resolve => ingress.server.close(() => resolve()));
    observer.close(); db.close();
    rmSync(home, { recursive: true, force: true });
    vi.unstubAllEnvs();
  }
}, 15_000);
