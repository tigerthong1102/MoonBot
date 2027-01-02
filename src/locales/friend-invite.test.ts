import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import titles from "../../cloudflare/startupbot-accounts/referral-titles.json";
import registry from "../../shared/localization/registry.json";
import { friendDownloadUrl, inviteEdition, inviteLanguages } from "../../shared/friend-invite";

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
    expect(row.strings).not.toHaveProperty("disclosure");
    expect(row.strings.lookupFailed).not.toBe(row.strings.failed);
    expect(row.strings.refLabel.trim(), id).toBeTruthy();
    expect(row.strings.refNotice.trim(), id).toBeTruthy();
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

it("invites friends to join without suggesting a trial in the source and Vietnamese copy", () => {
  const en = inviteEdition("en").strings;
  expect(en.title).toBe("Invite friends to use StartupBot");
  expect(en.intro).toBe("You’re invited to join StartupBot.");
  expect(en.draftSubject).toBe("Join me on StartupBot");
  const { title, subject } = inviteEdition("vi").strings;
  expect(title).toBe("Mời bạn bè sử dụng StartupBot");
  expect(subject).toBe("Bạn {sender} mời bạn tham gia StartupBot");
  expect(inviteEdition("vi").strings.intro).toBe("Bạn được mời tham gia StartupBot.");
  for (const key of ["title", "intro", "draftSubject", "stop", "stopped"] as const) {
    expect(inviteEdition("vi").strings[key]).not.toMatch(/dùng thử/i);
    expect(en[key]).not.toMatch(/\b(?:try|trial)\b/i);
  }
});

it("bundles the exact reviewed invitation catalog in Android", () => {
  const source = readFileSync(new URL("../../shared/friend-invites/invitations.json", import.meta.url));
  const bundled = readFileSync(new URL("../../android/app/src/main/assets/invitations.json", import.meta.url));
  expect(bundled.equals(source)).toBe(true);
});

it("uses the Messages recipient language label in all active and staged editions", () => {
  for (const { id, strings } of inviteLanguages) {
    const active = new URL(`./${id}.json`, import.meta.url);
    const staged = new URL(`../../localization/messages/${id}.json`, import.meta.url);
    const messages = existsSync(active)
      ? JSON.parse(readFileSync(active, "utf8"))
      : JSON.parse(readFileSync(staged, "utf8")).desktop;
    expect(strings.language, id).toBe(messages["personalInbox.recipientLanguage"]);
  }
});

it("uses all 69 Messages descriptions, signup actions and optional code labels", async () => {
  const {default: copy} = await import("../../cloudflare/control-plane/src/inbox-invitation-copy.json");
  const {default: labels} = await import("../../cloudflare/startupbot-accounts/referral-text.json");
  expect(Object.keys(labels)).toEqual(registry.map(row => row.id));
  for (const row of inviteLanguages) {
    const id = row.id as keyof typeof labels;
    expect(row.strings.body).toBe(copy[id].about);
    expect(row.strings.refLabel, id).toBe(labels[id].refLabel);
    expect(labels[id].join).toContain("StartupBot");
    expect(Object.keys(labels[id]).sort()).toEqual(["hint", "join", "lockedLabel", "refLabel"]);
    for (const text of Object.values(labels[id])) {
      expect(text.trim()).toBeTruthy();
      expect(text).not.toMatch(/[<>\p{Cc}\p{Bidi_Control}]/u);
    }
  }
});

it("uses the same dashboard labels and safe receipt placeholders across every edition", async () => {
  const {default: reports} = await import("../../shared/friend-invites/referral-dashboard.json");
  expect(Object.keys(reports)).toEqual(registry.map(row => row.id));
  for (const {id,strings} of inviteLanguages) {
    const report = reports[id as keyof typeof reports];
    expect(strings.refNotice, id).toBe(report.notice);
    expect(report.dashboard, id).toEqual(strings.dashboard);
    expect(Object.keys(report).sort(), id).toEqual(Object.keys(reports.en).sort());
    for (const [key, value] of Object.entries(report)) {
      expect(value.trim(), id).not.toBe("");
      expect(value, id).not.toMatch(/[<>\p{Cc}\p{Bidi_Control}]/u);
      expect(value.match(/\{\w+\}/g) ?? [], id).toEqual(key==="subject" ? ["{friend}"] : key==="shareCopy" ? ["{amount}"] : []);
    }
    expect(report.shareCopy, id).toContain("StartupBot");
    expect(report.subject, id).toContain("StartupBot");
    expect(report.freeNote, id).toContain("Free");
    expect(report.freeNote, id).toContain("10");
    expect(report).not.toHaveProperty("pending");
    for (const term of ["2FA", "KYC", "AML"]) expect(report.payoutRequirements, id).toContain(term);
  }
});

it("uses the exact app slogan on both referral cards in every invitation edition", () => {
  expect(Object.keys(titles)).toEqual(inviteLanguages.map(row => row.id));
  for (const { id } of inviteLanguages) {
    const local = new URL(`./${id}.json`, import.meta.url);
    const browser = new URL(`./browser/${id}.json`, import.meta.url);
    const slogan = JSON.parse(readFileSync(existsSync(local) ? local : browser, "utf8"))["brand.slogan"];
    expect(slogan, id).toBeTruthy();
    expect(titles[id as keyof typeof titles], id).toBe(slogan);
  }
});
