import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8").replace(/\r\n/g, "\n");

describe("docs/analytics.md", () => {
  it("has an Events row for every event the app sends, and for no other", () => {
    const desktop = read("electron/ga4.mjs").split("const events = new Set([")[1]!.split("]);")[0]!;
    const mobile = read("ios/App/ProductAnalytics.swift").split("enum Event: String {")[1]!.split("}")[0]!;
    const android = read("android/app/src/main/kotlin/com/openmausbot/companion/ProductAnalytics.kt").split("enum class Event")[1]!.split("}")[0]!;
    const names = (s: string) => [...s.matchAll(/"([a-z_]+)"/g)].map(m => m[1]!).sort();
    expect(names(android)).toEqual(names(mobile));
    const events = new Set([...names(desktop), ...names(mobile), "app_opened", "app_first_open", "app_updated", "desktop_engagement"]);
    const rows = [...read("docs/analytics.md").matchAll(/^\| `([a-z_]+)`/gm)].map(m => m[1]!);
    expect(rows.sort()).toEqual([...events].sort());
  });

  it("is the page the docs site shows", () => {
    const docs = read("docs/analytics.md");
    const site = read("apps/docs/content/docs/security/analytics.mdx");
    expect(site.slice(site.indexOf("\n---\n", 3) + "\n---\n".length)).toBe(docs.slice(docs.indexOf("\n") + 1));
  });
});
