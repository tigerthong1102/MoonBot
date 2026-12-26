import { describe, expect, it, vi } from "vitest";
import { businessOffers, dismissOffer, offerOwner, pendingOffers } from "./business-offers";
import type { ConnectorInventory } from "./connected-apps";
import { buildBusinessRoutine } from "./business-automations";
import { nextCronRuns } from "../../shared/routine-schedule";

const records = vi.hoisted(() => new Map<string, boolean>());
vi.mock("./browser-records", () => ({
  browserRecord: async (_mode: string, op: (store: unknown) => unknown) => op({
    get: (key: string) => records.get(key),
    put: (value: boolean, key: string) => records.set(key, value),
  }),
}));

const account = { id: "secret@example.test", alias: "Secret", status: "ACTIVE" };
const connected = { connected: true, accounts: [account] };
const inventory = { authoritative: true, services: { gmail: connected, outlook: connected, googlecalendar: connected } };
const offers = (apps: ConnectorInventory, owner = "owner", bot = "bot") => businessOffers(apps, owner, bot, undefined, []);

describe("business templates from live connections", () => {
  it("only suggests to a personal administrator or a local owner", () => {
    const session = { kind: "session" as const, id: "owner", label: "QA", scopes: ["admin"], expiresAt: 1 };
    expect(offerOwner(session)).toBe("owner");
    expect(offerOwner({ kind: "loopback" })).toBe("local");
    expect(offerOwner({ kind: "loopback", trust: "service" })).toBe("");
    expect(offerOwner({ ...session, scopes: ["client"] })).toBe("");
    expect(offerOwner({ ...session, cloudGuest: true })).toBe("");
    expect(offerOwner({ ...session, team: { id: "team", name: "Team", role: "owner" } })).toBe("");
  });

  it("has at most five relevant choices and keeps decisions local to each owner, bot and source account", async () => {
    const items = await offers(inventory);
    expect(items.map(item => [item.template, item.source])).toEqual([
      ["receivables", "Gmail"], ["invoices", "Gmail"], ["receivables", "Outlook"], ["invoices", "Outlook"], ["meetings", "Google Calendar"],
    ]);
    expect(records.size).toBe(0);
    await dismissOffer(items[0]);
    expect(await pendingOffers(await offers(inventory))).toEqual(items.slice(1));
    expect(await pendingOffers(await offers(inventory, "other"))).toHaveLength(5);
    expect(await pendingOffers(await offers(inventory, "owner", "different"))).toHaveLength(5);
    expect(await pendingOffers(await offers({ authoritative: true, services: {
      gmail: { connected: true, accounts: [{ ...account, id: "different" }] },
    } }))).toHaveLength(2);
    expect([...records.keys()]).toEqual([expect.stringMatching(/^business-offer:[0-9a-f]{64}$/)]);
  });

  it("omits unavailable inventory, restricted accounts, ambiguous mailboxes, personal connections and existing routines", async () => {
    expect(await offers({ ...inventory, refused: true })).toEqual([]);
    expect(await offers({ ...inventory, authoritative: false })).toEqual([]);
    expect(await offers(inventory, "")).toEqual([]);
    for (const state of [{ ...connected, own: true }, { ...connected, pending: true }, { connected: true },
      { ...connected, accounts: [account, { ...account, id: "second" }] },
      { ...connected, accounts: [{ ...account, status: "EXPIRED" }] }]) {
      expect(await offers({ authoritative: true, services: { gmail: state } })).toEqual([]);
    }
    const scoped = await businessOffers(inventory, "owner", "bot", {
      apps: { gmail: "read", outlook: "write" }, accounts: { gmail: ["another"] },
    }, [{ botId: "other", access: "read-outlook", name: "Reports" }]);
    expect(scoped.map(offer => offer.source)).toEqual(["Outlook", "Outlook"]);
    const { name } = buildBusinessRoutine({ template: "invoices", source: "Gmail", recurrence: "weekdays", days: 7, timeZone: "UTC", time: "08:00" }, "bot");
    const covered = await businessOffers(inventory, "owner", "bot", undefined, [{ botId: "bot", access: "read-gmail", name }]);
    expect(covered.filter(item => item.source === "Gmail").map(item => item.template)).toEqual(["receivables"]);
    const anotherLanguage = await businessOffers(inventory, "another-browser", "bot", undefined, [{
      botId: "bot", access: "read-gmail", name: "Hóa đơn mới", businessReport: { template: "invoices", days: 7 },
    }]);
    expect(anotherLanguage.filter(item => item.source === "Gmail").map(item => item.template)).toEqual(["receivables"]);
  });

  it("previews the exact paused schedule across a weekend and daylight saving change", () => {
    const fields = { template: "invoices", source: "Gmail", recurrence: "weekdays", days: 7, timeZone: "America/New_York", time: "08:00" } as const;
    const { enabled, schedule } = buildBusinessRoutine(fields, "bot");
    expect(enabled).toBe(false);
    if (schedule.type !== "cron") throw new Error("missing cron");
    expect(nextCronRuns(schedule, Date.parse("2026-03-06T12:00:00Z"), 3).map(at => new Date(at).toISOString())).toEqual([
      "2026-03-06T13:00:00.000Z", "2026-03-09T12:00:00.000Z", "2026-03-10T12:00:00.000Z",
    ]);
    expect(() => buildBusinessRoutine({ ...fields, timeZone: "+05:00" }, "bot")).toThrow();
  });
});
