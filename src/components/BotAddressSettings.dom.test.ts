// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { activeLocale, loadLocale, setLocale, t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { TEXTING_TERMS } from "../../shared/imessage";
import { AGENTMAIL_CONSENT, EMAIL_READ_TOOL_NAMES } from "../../shared/email";
import { BotAddressSettings } from "./BotAddressSettings";

vi.mock("@/state/api", async load => ({ ...await load<object>(), api: vi.fn() }));
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("grants Email read access before a first connection, preserving other apps and account limits", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const scopes = { apps: { gmail: "read" as const }, accounts: { gmail: ["ca_work"] } };
  const bot = { id: "b1", name: "Mai", connectorScopes: scopes };
  const patch = vi.fn();
  vi.mocked(api).mockResolvedValue({ allowed: false, routines: [] });
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot, patch })));
    await act(async () => host.querySelector("button")!.click());
    expect(patch).not.toHaveBeenCalled();
    expect(host.textContent).toContain(t("botAddress.grantRead", { bot: bot.name }));
    const read = host.querySelector<HTMLButtonElement>("[data-grant-mail-read]");
    expect(read).toBeTruthy();
    await act(async () => read!.click());
    expect(patch).toHaveBeenCalledExactlyOnceWith({ connectorScopes: { apps: { gmail: "read", email: "read" }, accounts: { gmail: ["ca_work"] } } });
    expect(host.querySelector("form")).toBeNull();
    expect(vi.mocked(api).mock.calls.every(([, init]) => init?.method === "GET")).toBe(true);
    vi.mocked(api).mockResolvedValue({ allowed: true, routines: [] });
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === t("organization.refresh"))!.click());
    expect(host.querySelector("fieldset")?.disabled).toBe(true);
    expect(host.querySelector("[data-grant-mail-read]")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it("keeps other tool grants, requires explicit approval and never offers read access after owner denial", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const bot = { id: "b1", name: "Mai", connectorTools: { gmail: { tools: ["GMAIL_FETCH_EMAILS"] } } };
  const patch = vi.fn();
  vi.mocked(api).mockResolvedValueOnce({ allowed: false, routines: [] }).mockRejectedValueOnce(new ApiError("denied", 403, { error: "bot_address_unavailable" }));
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot, patch })));
    await act(async () => host.querySelector("button")!.click());
    await act(async () => host.querySelector<HTMLButtonElement>("[data-grant-mail-read]")!.click());
    expect(patch).toHaveBeenCalledExactlyOnceWith({ connectorTools: { ...bot.connectorTools, email: { tools: [...EMAIL_READ_TOOL_NAMES] } } });
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === t("organization.refresh"))!.click());
    expect(host.querySelector("[data-grant-mail-read]")).toBeNull();
    expect(host.textContent).toContain(t("imessage.ownerOnly"));
  } finally { await act(async () => root.unmount()); }
});

async function submitMailbox(fieldset: HTMLFieldSetElement, address: string) {
  for (const [type, value] of [["email", address], ["password", "synthetic-credential"]]) {
    const field = fieldset.querySelector<HTMLInputElement>('input[type="' + type + '"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await act(async () => { fieldset.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}

it.each(["en", "vi"])("requires separate mailbox consent and links the %s policy before posting credentials", async locale => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const oldLocale = activeLocale();
  await loadLocale(locale);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const address = "bot@example.test";
  const status = { allowed: true, sending: true, routines: [] };
  vi.mocked(api).mockImplementation(async (_path, init) => init?.method === "POST" ? { ok: true, value: { ...status, address } } : status);
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "b1", name: "Mai" } })));
    await act(async () => host.querySelector("button")!.click());
    const fieldset = host.querySelector("fieldset")!;
    expect(fieldset.disabled).toBe(true);
    expect([...host.querySelectorAll("a")].map(a => a.href)).toEqual([
      "https://startupbot.ai/" + locale + "/terms/#texting", "https://startupbot.ai/" + locale + "/privacy/#texting",
    ]);
    expect(vi.mocked(api).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(fieldset.disabled).toBe(false);
    await submitMailbox(fieldset, address);
    const post = vi.mocked(api).mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("/api/email/bot-address/b1");
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ address, password: "synthetic-credential", accept: TEXTING_TERMS });
    expect(host.textContent).toContain(address);
    expect(host.querySelector('input[type="password"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setLocale(oldLocale);
  }
});

it.each(["en", "vi"])("keeps %s sign-in guidance inside the dedicated mailbox flow without offering a shared connector", async locale => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const oldLocale = activeLocale();
  await loadLocale(locale);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const appPasswordUrl = "https://myaccount.google.com/apppasswords";
  vi.mocked(api).mockResolvedValueOnce({ allowed: true, routines: [] })
    .mockResolvedValueOnce({ ok: false, signIn: { provider: "Google", appPasswordUrl } })
    .mockResolvedValueOnce({ ok: false, signIn: { provider: "Microsoft", app: "outlook" } });
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    const fieldset = host.querySelector("fieldset")!;
    await submitMailbox(fieldset, "alias@example.test");
    expect(fieldset.querySelector('[role="alert"]')?.textContent).toBe(t("email.needsAppPassword", { provider: "Google" }));
    expect(fieldset.querySelector("a")?.href).toBe(appPasswordUrl);
    expect(fieldset.textContent).not.toContain(t("email.signInGoogle"));
    await submitMailbox(fieldset, "another@example.test");
    expect(fieldset.querySelector('[role="alert"]')?.textContent).toBe(t("botAddress.noPassword"));
    expect(fieldset.querySelector('[role="alert"]')?.textContent).toContain("Outlook");
    expect(fieldset.querySelector("a")).toBeNull();
    expect(fieldset.textContent).not.toContain(t("email.signInMicrosoft"));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setLocale(oldLocale);
  }
});

it("removes the dedicated mailbox and QR when a refresh loses owner access", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const address = "owner@example.test";
  vi.mocked(api).mockResolvedValueOnce({ allowed: true, sending: true, address, routines: [] })
    .mockRejectedValueOnce(new ApiError("Private diagnostic", 403, { error: "bot_address_unavailable" }));
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "b", name: "Mai" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain(address);
    expect(host.querySelector("svg[width='144']")).not.toBeNull();
    const refresh = [...host.querySelectorAll("button")].find(button => button.textContent === t("organization.refresh"))!;
    await act(async () => refresh.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("imessage.ownerOnly"));
    expect(host.textContent).not.toContain(address);
    expect(host.textContent).not.toContain("Private diagnostic");
    expect(host.querySelector("svg[width='144'], input, a")).toBeNull();
    expect(host.querySelectorAll("button")).toHaveLength(1);
    expect(vi.mocked(api).mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET"]);
  } finally { await act(async () => root.unmount()); }
});

it("clears the form and distinguishes a revoked email grant from a non-owner session", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  vi.mocked(api).mockResolvedValueOnce({ allowed: true, routines: [] })
    .mockRejectedValueOnce(new ApiError("Private diagnostic", 403, { error: "bot_email_permission_required" }));
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "b", name: "Mai" } })));
    await act(async () => host.querySelector("button")!.click());
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await submitMailbox(host.querySelector("fieldset")!, "owner@example.test");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("botAddress.denied"));
    expect(host.textContent).not.toContain(t("imessage.ownerOnly"));
    expect(host.querySelector("input, fieldset, a")).toBeNull();
    expect(vi.mocked(api).mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST"]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("warns the owner when the inbox needs verification before monitoring can restart", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const interruptedAt = Date.now();
  vi.mocked(api).mockResolvedValueOnce({ allowed: true, address: "owner@example.test", routines: [],
    interruptedAt, checkAccess: true });
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    const warning = host.querySelector('[role="alert"]')?.textContent;
    expect(warning).toBe(t("botAddress.checkAccess", { time: new Date(interruptedAt).toLocaleTimeString(activeLocale()) }));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("only approves shared mail for the reviewed disconnection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const disconnectedRevision = "c".repeat(64);
  vi.mocked(api).mockResolvedValueOnce({ allowed: true, routines: [], disconnected: true, disconnectedRevision })
    .mockRejectedValueOnce(new Error("stale approval"));
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    const approve = [...host.querySelectorAll("button")].find(btn => btn.textContent === t("botAddress.shared"))!;
    expect(host.textContent).toContain(t("botAddress.sharedScope", { bot: "Alpha" }));
    await act(async () => approve.click());
    const actions = vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(actions).toHaveLength(1);
    expect(JSON.parse(String(actions[0]![1]?.body))).toEqual({ useShared: true, disconnectedRevision });
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["r&d@example.com", "ops?bcc=team@example.test", "a#b@example.test"])("offers a copyable address in place of an unsupported QR for %s", async address => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  vi.mocked(api).mockResolvedValueOnce({ allowed: true, sending: true, routines: [], address, assignment: "a".repeat(64) });
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector("code")?.textContent).toBe(address);
    expect(host.querySelector('button[aria-label="' + t("common.copy") + '"]')).not.toBeNull();
    expect(host.querySelector('svg[width="144"]')).toBeNull();
    expect(host.querySelector('a[href^="mailto:"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("binds start, pause and disconnect to the displayed mailbox without retrying a stale action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const assignment = "a".repeat(64), address = "alerts=ops@example.test";
  const routine = { id: "review", name: "Inbox review", revision: "b".repeat(64) };
  const status = { allowed: true, sending: true, routines: [routine], address, assignment };
  vi.mocked(api).mockResolvedValueOnce(status)
    .mockResolvedValueOnce({ ...status, active: routine.id, until: Date.now() + 60_000 })
    .mockResolvedValueOnce(status).mockRejectedValueOnce(new Error("stale mailbox"));
  const click = (label: string) => act(async () => {
    [...host.querySelectorAll("button")].find(button => button.textContent === label)!.click();
  });
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector('svg[width="144"]')).not.toBeNull();
    await click(t("botAddress.watch", { name: routine.name }));
    await click(t("botAddress.pause"));
    await click(t("email.disconnect", { address }));
    expect(vi.mocked(api).mock.calls.slice(1).map(([, init]) => [init?.method, JSON.parse(String(init?.body))])).toEqual([
      ["PUT", { assignment, routine: routine.id, revision: routine.revision }],
      ["PUT", { assignment, routine: null }],
      ["DELETE", { assignment }],
    ]);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(t("botAddress.failed"));
    expect(host.textContent).not.toContain(assignment);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["en", "vi"])("creates a hosted address only after confirming both disclosures in %s", async locale => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const oldLocale = activeLocale();
  await loadLocale(locale);
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  const status = { allowed: true, sending: true, routines: [], managed: { available: true, known: false, connected: false, domain: "mail.example.test" } };
  vi.mocked(api).mockImplementation(async (_path, init) => init?.method === "POST"
    ? { ok: true, value: { ...status, address: "hosted@mail.example.test", managed: { ...status.managed, connected: true, known: true } } } : status);
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "alpha", name: "Alpha" } })));
    await act(async () => host.querySelector("button")!.click());
    const boxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const create = [...host.querySelectorAll("button")].find(button => button.textContent.includes("mail.example.test"))!;
    expect(create.disabled).toBe(true);
    expect(host.querySelector('a[href="https://www.agentmail.to/pricing"]')).not.toBeNull();
    await act(async () => boxes[1]!.click());
    expect(create.disabled).toBe(true);
    await act(async () => boxes[0]!.click());
    expect(create.disabled).toBe(false);
    expect(vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "POST")).toEqual([]);
    await act(async () => create.click());
    const post = vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "POST");
    expect(post).toHaveLength(1);
    expect(post[0]?.[0]).toBe("/api/email/bot-address/alpha");
    expect(JSON.parse(String(post[0]?.[1]?.body))).toEqual({ provider: "agentmail", domain: "mail.example.test", accept: TEXTING_TERMS, consent: AGENTMAIL_CONSENT });
    expect(host.textContent).toContain("hosted@mail.example.test");
    await act(async () => root.render(createElement(BotAddressSettings, { bot: { id: "beta", name: "Beta" } })));
    expect(host.textContent).not.toContain("hosted@mail.example.test");
    await act(async () => host.querySelector("button")!.click());
    expect([...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].every(input => !input.checked)).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    setLocale(oldLocale);
  }
});

it("adds mailbox reads without replacing an explicit send grant or account restrictions", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const connectorScopes = { apps: { gmail: "read" as const, email: "write" as const }, accounts: { gmail: ["ca_work"] } };
  const connectorTools = { email: { tools: ["EMAIL_SEND_MESSAGE"] }, gmail: { tools: ["GMAIL_FETCH_EMAILS"] } };
  const bot = { id: "b1", name: "Mai", connectorScopes, connectorTools };
  const patch = vi.fn();
  vi.mocked(api).mockResolvedValue({ allowed: false, routines: [] });
  try {
    await act(async () => root.render(createElement(BotAddressSettings, { bot, patch })));
    await act(async () => host.querySelector("button")!.click());
    await act(async () => host.querySelector<HTMLButtonElement>("[data-grant-mail-read]")!.click());
    expect(patch).toHaveBeenCalledExactlyOnceWith({ connectorScopes,
      connectorTools: { ...connectorTools, email: { tools: ["EMAIL_SEND_MESSAGE", ...EMAIL_READ_TOOL_NAMES] } } });
  } finally { await act(async () => root.unmount()); }
});
