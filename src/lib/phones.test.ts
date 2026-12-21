import { describe, expect, it } from "vitest";

import { loadLocale } from "./i18n";
import { effectivePhoneApps, nextPhoneApps, phoneAppChips, phoneAppRows, phoneNames, phonePlatformLabel, phoneRemovePath, type PublicPhone } from "./phones";

function phone(name: string, capabilities: PublicPhone["registration"]["capabilities"]): PublicPhone {
  return {
    key: name,
    registration: { installId: name, name, platform: "ios", appVersion: "1", timeZone: "UTC", capabilities },
    registeredAt: 0,
    seen: 0,
    lastUsedAt: null,
    online: true,
    busy: false,
  };
}

describe("phone apps card decisions", () => {
  it("lists six rows and marks none on the phone when no phone is registered", () => {
    const rows = phoneAppRows({}, []);
    expect(rows.map((r) => r.cap)).toEqual(["calendar", "reminders", "contacts", "location", "home", "messages"]);
    expect(rows.every((r) => !r.onPhone && r.grant === "write")).toBe(true);
    expect(phoneAppRows({ phoneApps: {} }, []).every((r) => r.grant === null)).toBe(true);
  });

  it("defaults every bot to every grant, the Chief or not; an explicit list wins", () => {
    const chief = { chiefOfStaff: true, phoneApps: undefined };
    expect(Object.keys(effectivePhoneApps({}))).toHaveLength(6);
    expect(effectivePhoneApps({}).home).toBe("write");
    expect(effectivePhoneApps(chief)).toEqual(effectivePhoneApps({}));
    expect(effectivePhoneApps({ phoneApps: {} })).toEqual({});
    expect(effectivePhoneApps({ phoneApps: { calendar: "read" } })).toEqual({ calendar: "read" });
  });

  it("flags rows the phone allows", () => {
    const rows = phoneAppRows({ phoneApps: { calendar: "read" } }, [phone("A", { calendar: "granted" })]);
    expect(rows[0]).toEqual({ cap: "calendar", grant: "read", onPhone: true });
    expect(rows[1]!.onPhone).toBe(false);
  });

  it("raises calendar to write keeping the other defaults, and Off deletes the key", () => {
    const raised = nextPhoneApps({ phoneApps: { contacts: "read" } }, "calendar", "write");
    expect(raised).toEqual({ contacts: "read", calendar: "write" });
    const fromDefault = nextPhoneApps({}, "location", null);
    expect(fromDefault.location).toBeUndefined();
    expect(fromDefault.calendar).toBe("write");
    expect("location" in fromDefault).toBe(false);
  });

  it("joins phone names", () => {
    expect(phoneNames([phone("Pixel", {}), phone("iPhone", {})])).toBe("Pixel and iPhone");
  });
});

describe("phone list helpers", () => {
  it("lists allowed apps in capability order", () => {
    expect(phoneAppChips(phone("P", { messages: "x", calendar: "y", home: "z" }))).toEqual(["calendar", "home", "messages"]);
    expect(phoneAppChips(phone("P", {}))).toEqual([]);
  });

  it("labels platforms", () => {
    expect(phonePlatformLabel("ios")).toBe("iPhone");
    expect(phonePlatformLabel("android")).toBe("Android");
  });

  it("encodes the key in the remove path", () => {
    expect(phoneRemovePath("session:abc")).toBe("/api/phones/session%3Aabc");
    expect(phoneRemovePath("companion:d1")).toBe("/api/phones/companion%3Ad1");
  });
});

it("formats paired names in the active locale and isolates mixed-direction names", async () => {
  const paired = [phone("Pixel", {}), phone("iPhone", {})];
  try {
    await loadLocale("ja");
    expect(phoneNames(paired)).toBe(new Intl.ListFormat("ja").format(["Pixel", "iPhone"]));
    await loadLocale("fa");
    expect(phoneNames(paired)).toBe(new Intl.ListFormat("fa").format(["\u2068Pixel\u2069", "\u2068iPhone\u2069"]));
  } finally {
    await loadLocale("en");
  }
});
