// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { TEXTING_TERMS } from "../../shared/imessage";
import { smsNumber, type SmsState } from "../../shared/sms";
import { SmsInboxSettings } from "./SmsInboxSettings";
import { textingPhoneNumber } from "./TextingPhoneField";

vi.mock("@/state/api", async load => ({ ...await load<object>(), api: vi.fn() }));
const destination = "+12025550100", first = "+390212345678", second = "+12025550102";
const path = "/api/bots/Taylor%2Fdemo/imessage?thread=Weekend%20work";
const makeState = (): SmsState => ({
  destination, until: Date.now() + 30 * 60_000, joinUntil: Date.now() + 5 * 60_000,
  peers: [{ number: first, phrase: "JOIN TESTALPHA" }, { number: second, phrase: "JOIN TESTBRAVO" }], messages: [],
});
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(() => { vi.mocked(api).mockReset(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function render() {
  setLocale("en");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(SmsInboxSettings, { bot: { id: "Taylor/demo", threadId: "Weekend work" } })));
  const button = (label: string) => {
    const found = [...host.querySelectorAll("button")].find(b => b.textContent === label || b.getAttribute("aria-label") === label);
    if (!found) throw new Error("Missing button " + label);
    return found;
  };
  const click = async (label: string) => act(async () => button(label).click());
  const toggle = async () => act(async () => host.querySelector<HTMLButtonElement>("[data-settings-disclosure] button")!.click());
  const input = (label: string) => {
    const id = [...host.querySelectorAll("label[for]")].find(l => l.textContent === label)?.getAttribute("for");
    const field = [...host.querySelectorAll("input")].find(el => el.id === id);
    if (!field) throw new Error("Missing field " + label);
    return field;
  };
  const fill = async (label: string, value: string) => act(async () => {
    const field = input(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { host, button, click, toggle, input, fill, dispose: async () => { await act(async () => root.unmount()); host.remove(); } };
}

it("links the selected senders to separate JOIN phrases, reads their new messages, and removes a sender's texts after STOP", async () => {
  let state: SmsState | null = null;
  const requests: Record<string, unknown>[] = [];
  vi.mocked(api).mockImplementation(async (url, init) => {
    expect(url).toBe(path); expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    if (body.action === "sms-open") state = makeState();
    if (body.action === "sms-close") state = null;
    return { sms: structuredClone(state) };
  });
  const ui = await render();
  try {
    expect(requests).toEqual([]);
    await ui.toggle();
    expect(requests).toEqual([{ action: "sms-check" }]);
    expect(ui.host.textContent).toContain("suspected verification codes");
    expect(ui.host.textContent).toContain("Carrier charges");
    expect([...ui.host.querySelectorAll("a")].map(a => a.href)).toEqual(["https://startupbot.ai/en/terms/#texting", "https://startupbot.ai/en/privacy/#texting"]);
    await ui.fill("Receiving number", "+1 (202) 555-0100");
    const country = ui.host.querySelector<HTMLSelectElement>('select[aria-label="Country or region for the sender"]')!;
    expect(country.options.length).toBeGreaterThan(200);
    expect(country.options[country.selectedIndex]?.textContent).toBe("+1 · United States");
    const names = [...country.options].map(o => o.textContent!.split(" · ")[1]!);
    expect(names).toEqual([...names].sort(new Intl.Collator("en").compare));
    await act(async () => { country.value = "IT"; country.dispatchEvent(new Event("change", { bubbles: true })); });
    await ui.fill("Sender number", "0212345678");
    await act(async () => { ui.input("Sender number").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(ui.host.textContent).toContain(first);
    expect(document.activeElement).toBe(ui.input("Sender number"));
    await ui.fill("Sender number", first);
    expect(ui.button("Add sender").disabled).toBe(true);
    expect(ui.host.textContent).toContain("already on your list");
    await ui.fill("Sender number", destination);
    expect(ui.host.textContent).toContain("different from the receiving number");
    await ui.fill("Sender number", second);
    const consent = () => [...ui.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(ui.button("Open SMS inbox").disabled).toBe(true);
    await act(async () => consent()[0]!.click());
    expect(ui.button("Open SMS inbox").disabled).toBe(true);
    await act(async () => consent()[1]!.click());
    await ui.click("Remove " + first);
    expect(consent().every(c => !c.checked)).toBe(true);
    expect(document.activeElement).toBe(ui.input("Sender number"));
    await ui.fill("Sender number", first);
    await ui.click("Add sender");
    await ui.fill("Sender number", second);
    await act(async () => { for (const c of consent()) c.click(); });
    expect(ui.button("Open SMS inbox").disabled).toBe(false);
    await ui.click("Open SMS inbox");
    expect(requests.at(-1)).toEqual({ action: "sms-open", destination, senders: [first, second], accept: TEXTING_TERMS, consent: true });
    expect(ui.host.textContent).toContain("Waiting for senders");
    expect(ui.host.textContent).toContain("JOIN TESTALPHA");
    expect(ui.host.textContent).toContain("JOIN TESTBRAVO");
    expect(document.activeElement).toBe(ui.host.querySelector("section"));
    state = { ...makeState(), peers: [{ number: first }, { number: second, phrase: "JOIN TESTBRAVO" }],
      messages: [{ from: first, at: Date.now(), text: "Arrival at the west door." }] };
    await ui.click("Refresh inbox");
    expect(ui.host.textContent).toContain("Arrival at the west door.");
    expect(ui.host.textContent).not.toContain("JOIN TESTALPHA");
    expect(ui.host.textContent).toContain("JOIN TESTBRAVO");
    state = { ...state, peers: [{ number: second }], messages: [{ from: second, at: Date.now(), text: "I have the key." }] };
    await ui.click("Refresh inbox");
    expect(ui.host.textContent).not.toContain(first);
    expect(ui.host.textContent).not.toContain("west door");
    expect(ui.host.textContent).toContain("I have the key.");
    await ui.click("Stop and clear inbox");
    expect(requests.at(-1)).toEqual({ action: "sms-close" });
    expect(ui.host.textContent).not.toContain("I have the key.");
    expect(ui.button("Open SMS inbox").disabled).toBe(true);
  } finally { await ui.dispose(); }
});

it("only polls an open active pane, fetches fresh state on foreground and reopening, and ignores late data after stopping", async () => {
  vi.useFakeTimers();
  let state: SmsState | null = makeState(), pause = false;
  let resolveCheck: ((result: { sms: SmsState | null }) => void) | undefined;
  vi.mocked(api).mockImplementation(async (_, init) => {
    const { action } = JSON.parse(String(init?.body));
    if (action === "sms-close") state = null;
    if (action === "sms-check" && pause) return new Promise(resolve => { resolveCheck = resolve; });
    return { sms: structuredClone(state) };
  });
  const ui = await render();
  try {
    const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await advance(15_000);
    expect(api).not.toHaveBeenCalled();
    await ui.toggle();
    expect(ui.host.textContent).toContain("JOIN TESTALPHA");
    await advance(5000);
    expect(api).toHaveBeenCalledTimes(2);
    await ui.toggle();
    expect(ui.host.textContent).not.toContain("JOIN TESTALPHA");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await advance(30_000);
    expect(api).toHaveBeenCalledTimes(2);
    state = { ...makeState(), peers: [{ number: first }], messages: [{ from: first, at: Date.now(), text: "Meet in the lobby." }] };
    await ui.toggle();
    expect(ui.host.textContent).toContain("Meet in the lobby.");
    state.messages = [{ from: first, at: Date.now(), text: "The meeting has started." }];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(ui.host.textContent).toContain("The meeting has started.");
    const stale = structuredClone(state);
    pause = true;
    await advance(5000);
    expect(resolveCheck).toBeTypeOf("function");
    await ui.click("Stop and clear inbox");
    await act(async () => resolveCheck!({ sms: stale }));
    expect(ui.host.textContent).not.toContain("The meeting has started.");
    expect(ui.button("Open SMS inbox").disabled).toBe(true);
    const count = vi.mocked(api).mock.calls.length;
    await advance(30_000);
    expect(api).toHaveBeenCalledTimes(count);
  } finally { await ui.dispose(); }
});

it("preserves an international paste and significant zeroes when joining a selected country code", () => {
  expect(textingPhoneNumber({ region: "GB", value: "07700 900123" })).toBe("+447700900123");
  expect(textingPhoneNumber({ region: "GB", value: "0044 7700 900123" })).toBeNull();
  expect(textingPhoneNumber({ region: "GB", value: "+44 (0)7700 900123" })).toBeNull();
  expect(textingPhoneNumber({ region: "US", value: "07700 900123" })).toBeNull();
  expect(textingPhoneNumber({ region: "US", value: "1 (202) 555-0100" })).toBe("+12025550100");
  expect(textingPhoneNumber({ region: "IT", value: "02 1234 5678" })).toBe(first);
  expect(textingPhoneNumber({ region: "US", value: "+39 02 1234-5678" })).toBe(first);
  expect(textingPhoneNumber({ region: "VN", value: "0912345678" })).toBe("+84912345678");
  expect(textingPhoneNumber({ region: "US", value: "meeting tomorrow" })).toBeNull();
  expect(textingPhoneNumber({ region: "US", value: "+tag@example.test" })).toBeNull();
  expect(textingPhoneNumber({ region: "US", value: "+tag@example.test" }, smsNumber)).toBeNull();
});

it("discards the displayed session and stops polling when access to this Mac is revoked", async () => {
  vi.useFakeTimers();
  vi.mocked(api).mockResolvedValueOnce({ sms: makeState() }).mockRejectedValue(new ApiError("Forbidden", 403));
  const ui = await render();
  try {
    await ui.toggle();
    expect(ui.host.textContent).toContain("JOIN TESTALPHA");
    await ui.click("Refresh inbox");
    expect(ui.host.querySelector('[role="alert"]')).not.toBeNull();
    expect(ui.host.textContent).not.toContain("JOIN TESTALPHA");
    expect(ui.host.textContent).not.toContain(destination);
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(api).toHaveBeenCalledTimes(2);
  } finally { await ui.dispose(); }
});

it("limits invitations to twelve different numbers and allows a replacement after a chip is removed", async () => {
  vi.mocked(api).mockResolvedValue({ sms: null });
  const ui = await render();
  try {
    await ui.toggle();
    await ui.fill("Receiving number", destination);
    for (let i = 1; i <= 12; i++) {
      await ui.fill("Sender number", "+120255501" + String(i).padStart(2, "0"));
      await ui.click("Add sender");
    }
    await ui.fill("Sender number", "+12025550113");
    expect(ui.button("Add sender").disabled).toBe(true);
    expect(ui.host.textContent).toContain("12 senders at a time");
    await ui.click("Remove +12025550101");
    expect(ui.button("Add sender").disabled).toBe(false);
    await ui.click("Add sender");
    expect(ui.host.querySelectorAll('ul[aria-label="Invited senders"] li')).toHaveLength(12);
    expect(api).toHaveBeenCalledTimes(1);
  } finally { await ui.dispose(); }
});

it("hides an expired JOIN phrase while the next check is pending", async () => {
  vi.useFakeTimers();
  const state = { ...makeState(), joinUntil: Date.now() + 1000 };
  vi.mocked(api).mockResolvedValueOnce({ sms: state }).mockImplementation(() => new Promise(() => {}));
  const ui = await render();
  try {
    await ui.toggle();
    expect(ui.host.textContent).toContain("JOIN TESTALPHA");
    await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
    expect(ui.host.textContent).not.toContain("JOIN TESTALPHA");
    expect(ui.host.textContent).toContain("window to join has ended");
  } finally { await ui.dispose(); }
});

it("checks permission on request without disclosing the entered phone number or starting a session", async () => {
  const requests: object[] = [];
  let ready = false;
  vi.mocked(api).mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    return body.action === "sms-check" ? { sms: null } : { access: ready ? "ready" : "unavailable" };
  });
  const ui = await render();
  try {
    await ui.toggle();
    await ui.fill("Receiving number", destination);
    await ui.click("Check Messages access");
    expect(ui.host.textContent).toContain("restart StartupBot");
    ready = true;
    await ui.click("Check Messages access");
    expect(ui.host.textContent).toContain("Forwarding still needs a test text");
    expect(requests).toEqual([{ action: "sms-check" }, { action: "sms-access" }, { action: "sms-access" }]);
    expect(ui.input("Receiving number").value).toBe(destination);
  } finally { await ui.dispose(); }
});
