import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import registry from "./localization/registry.json";
import { friendDownloadUrl, inviteEdition, inviteLanguages } from "./friend-invite";

it("keeps the invitation pack aligned with all editions, including the unshipped app languages", () => {
  const en = inviteEdition("en").strings;
  const tokens = (s: string) => s.match(/\{\w+\}/g)?.sort() ?? [];
  expect(inviteLanguages.map(row => row.id)).toEqual(registry.map(row => row.id));
  expect(inviteLanguages).toHaveLength(69);
  for (const { id, tag, dir, aliases, native } of registry) {
    const row = inviteEdition(tag);
    expect(row).toMatchObject({ id, tag, native, dir, aliases });
    expect(Object.keys(row.strings)).toEqual(Object.keys(en));
    expect(row.apps.length).toBeGreaterThan(0);
    expect(friendDownloadUrl(id)).toBe(`https://startupbot.ai/${id === "zh" ? "zh-cn" : id}/download/`);
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      const text = row.strings[key];
      expect(text.trim(), id + "." + key).toBeTruthy();
      expect(text).not.toMatch(/[<>\p{Cc}\p{Bidi_Control}]/u);
      expect(tokens(text)).toEqual(tokens(en[key]));
      if (en[key].includes("StartupBot")) expect(text).toContain("StartupBot");
    }
    if (id !== "en") expect(row.strings.body).not.toBe(en.body);
  }
});

it("bundles the exact reviewed invitation catalog in Android", () => {
  const source = readFileSync(new URL("./friend-invites/invitations.json", import.meta.url));
  const bundled = readFileSync(new URL("../android/app/src/main/assets/invitations.json", import.meta.url));
  expect(bundled.equals(source)).toBe(true);
});
