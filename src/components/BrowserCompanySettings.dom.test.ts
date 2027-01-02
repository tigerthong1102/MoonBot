// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { profileMessage, profileMessageKeys } from "@/lib/browser-company-messages";
import { setLocale, t } from "@/lib/i18n";
import { serverFetch } from "@/lib/relay-server";
import { TOUCH_SCREEN } from "@/lib/use-media-query";
import { locales } from "@/locales";
import { pickOption, selectBehind, selectTrigger } from "@/testing/select";
import languageNames from "../../shared/app-language-names.json";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { AccountCompanySettings } from "./BrowserCompanySettings";

vi.mock("@/lib/relay-server", () => ({
  browserStorageOwner: () => owner, serverFetch: vi.fn(),
}));

let owner = "fixture";
let root: Root | undefined;
const host = document.createElement("div");
const profile = {
  name: "Studio", locale: "vi", stage: "existing", template: "agency", goal: "G", audience: "A",
  product: "P", source: "S", cashSource: "CSV", cash: "2026-01,EUR,10,12\n2026-01-02,A1,in,2",
};
const company = {
  id: "studio", name: profile.name,
  work: [{ id: "goal:1", title: "Plan" }, { id: "work:1", title: "Plan" }],
};
const source = {
  key: "source", revision: 1, title: "Brief", kind: "note", note: "Notes",
  approved: true, companyIds: [company.id], workIds: [],
};

afterEach(async () => {
  await act(async () => root?.unmount());
  vi.useRealTimers();
  owner = "fixture";
  root = undefined;
  host.remove();
  setLocale("en");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(serverFetch).mockReset();
});

function button(text: string) {
  const control = [...host.querySelectorAll("button")].find(btn => btn.textContent === text);
  expect(control, text).toBeTruthy();
  return control!;
}

const click = (text: string) => act(async () => { button(text).click(); });

async function open(locale: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale(locale);
  const saved = vi.fn();
  vi.mocked(serverFetch).mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    switch (body.action) {
      case "discover": return Response.json({ opc: "profiles", historyGeneration: 1, scope: owner });
      case "list": return Response.json({ companies: [company], version: 1 });
      case "replace": saved(body.profile); break;
      case "memoryList": return Response.json({ id: company.id, companies: [company], items: [source] });
      case "privateExport": return Response.json({ id: company.id, items: [source] });
      case "export": return Response.json({ id: company.id, profile, history: [], tasks: [{ kind: "brief" }] });
      case "read": break;
      default: throw Error("Unexpected request");
    }
    return Response.json({ id: company.id, profile, revision: 1, editAvailable: true, registrationAvailable: true, memoryRevision: 1 });
  });
  root = createRoot(document.body.appendChild(host));
  await act(async () => { root!.render(createElement(AccountCompanySettings)); });
  const toggle = button(t("browserCompany.businessProfiles"));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const region = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(region.hidden).toBe(true);
  await click(t("browserCompany.businessProfiles"));
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(region.hidden).toBe(false);
  await act(async () => { await vi.dynamicImportSettled(); });
  const panel = host.querySelector("details")!;
  if (!host.querySelector("[data-field=opcContent] button")) {
    await act(async () => { panel.dispatchEvent(new Event("toggle")); });
  }
  await click(profile.name);
  return saved;
}

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const content = () => host.querySelector<HTMLElement>("[data-field=opcContent]")!;
const actions = () => vi.mocked(serverFetch).mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action);
const lastSignal = () => vi.mocked(serverFetch).mock.calls.at(-1)![1]!.signal!;

function stall(phase: "request" | "body", data: unknown, status = 200) {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<void>();
  const response = Response.json(data, { status });
  const read = vi.spyOn(response, "json").mockImplementation(async () => {
    if (phase === "body") await gate.promise;
    return data;
  });
  vi.mocked(serverFetch).mockClear().mockImplementationOnce(async () => {
    if (phase === "request") await gate.promise;
    return response;
  });
  return { read, release: () => act(async () => { gate.resolve(); }) };
}

it("unlocks a stalled registration save and checks the saved version without replaying it", async () => {
  await open("en");
  const details = { id: company.id, revision: 1, registration: null };
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json(details));
  await click(t("browserCompany.registration"));
  const name = host.querySelector<HTMLInputElement>("[name=legalName]")!;
  name.value = "Draft LLC";
  const pending = stall("request", { id: company.id, revision: 2 });
  await click(t("common.save"));
  const signal = lastSignal();
  await advance(29_999);
  expect(content().inert).toBe(true);
  expect(signal.aborted).toBe(false);
  await advance(1);
  expect(content().inert).toBe(false);
  expect(signal.aborted).toBe(true);
  expect(name.readOnly).toBe(true);
  expect(name.value).toBe("Draft LLC");
  expect(actions()).toEqual(["registrationSave"]);
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json(details));
  await click(t("kenGoal.company.retry"));
  await pending.release();
  const resumed = host.querySelector<HTMLInputElement>("[name=legalName]")!;
  expect(resumed.readOnly).toBe(false);
  expect(resumed.value).toBe("Draft LLC");
  expect(actions()).toEqual(["registrationSave", "registrationRead", "read"]);
});

it("bounds a stalled source response body and reconciles the committed edit exactly once", async () => {
  await open("en");
  await click(t("browserCompany.memoryLibrary"));
  host.querySelector("section[data-memory-library] details")!.setAttribute("open", "");
  await click(t("kenGoal.company.edit"));
  const note = host.querySelector("textarea")!;
  note.value = "Edited note";
  note.dispatchEvent(new Event("input", { bubbles: true }));
  const saved = { ...source, note: note.value, location: "", approved: false, revision: 2 };
  const pending = stall("body", saved);
  await click(t("common.save"));
  expect(pending.read).toHaveBeenCalledOnce();
  const signal = lastSignal();
  await advance(30_000);
  expect(content().inert).toBe(false);
  expect(signal.aborted).toBe(true);
  expect(note.value).toBe(saved.note);
  expect(button(t("common.save")).disabled).toBe(true);
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json({ id: company.id, companies: [company], items: [saved] }));
  await click(t("kenGoal.company.retry"));
  await pending.release();
  expect(host.querySelector("[data-memory-library]")).toBeTruthy();
  expect(actions()).toEqual(["memorySave", "memoryList"]);
});

it.each(["create", "replace"])("allows guarded exit after a stalled %s without submitting again", async action => {
  await open("en");
  if (action === "create") {
    await click(t("kenGoal.company.back"));
    await click(t("kenGoal.company.add"));
    const required = host.querySelectorAll<HTMLInputElement>("form input[required]");
    expect(required).toHaveLength(5);
    for (const field of required) field.value = "New";
  } else await click(t("kenGoal.company.edit"));
  await click(t("kenGoal.company.preview"));
  const pending = stall(action === "create" ? "request" : "body", { error: "opc_unavailable" }, 503);
  await click(t("kenGoal.company.save"));
  const title = t("browserCompany.businessProfiles");
  await click(title);
  expect(host.querySelector("[data-discard]")).toBeNull();
  await advance(30_000);
  expect(content().inert).toBe(false);
  expect(host.querySelector("[data-preview]")).toBeTruthy();
  expect(host.textContent).toContain(t("browserCompany.error"));
  await click(title);
  await click(t("memory.discard"));
  await pending.release();
  expect(button(title).getAttribute("aria-expanded")).toBe("false");
  expect(actions()).toEqual([action]);
});

it("honors the shorter cancellation deadline of a destructive action", async () => {
  await open("en");
  await click(t("browserCompany.delete"));
  const pending = stall("request", {});
  await click(t("approval.action.confirm"));
  const signal = lastSignal();
  await advance(15_000);
  expect(signal.aborted).toBe(true);
  expect(content().inert).toBe(false);
  await pending.release();
  expect(actions()).toEqual(["delete"]);
});

it("aborts a pending save on account change and ignores the old response body", async () => {
  await open("en");
  await click(t("kenGoal.company.edit"));
  await click(t("kenGoal.company.preview"));
  const pending = stall("body", { id: company.id, profile: { ...profile, name: "Old account" }, revision: 2 });
  await click(t("kenGoal.company.save"));
  const signal = lastSignal();
  expect(pending.read).toHaveBeenCalledOnce();
  owner = "next";
  await act(async () => { root!.render(createElement(AccountCompanySettings)); });
  expect(signal.aborted).toBe(true);
  await pending.release();
  await advance(30_000);
  expect(host.textContent).not.toContain("Old account");
  expect(host.querySelector("[data-preview]")).toBeNull();
  expect(host.querySelector("[role=alert]")).toBeNull();
  expect(actions().filter(action => action === "replace")).toHaveLength(1);
});

it("has app catalog entries for profile labels and cash previews in every shipping language", () => {
  for (const locale of Object.keys(languageNames)) {
    const missing = [...profileMessageKeys.values()].filter(key => !locales[locale]?.[key]);
    expect(missing, locale).toEqual([]);
  }
  setLocale("de");
  expect(profileMessage("opc_busy")).toBe(t("browserCompany.opc_locked"));
  expect(profileMessage("opc_paused")).toBe(t("browserCompany.opc_locked"));
  expect(profileMessage("unknown_server_code")).toBe(t("browserCompany.error"));
});

it("keeps the disclosure expanded until the user agrees to discard a draft", async () => {
  await open("de");
  const title = t("browserCompany.businessProfiles");
  const toggle = button(title);
  const region = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  await click(t("kenGoal.company.edit"));
  const name = region.querySelector("input")!;
  name.value = "Draft";
  await click(title);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(region.hidden).toBe(false);
  await click(t("common.cancel"));
  expect(name.isConnected).toBe(true);
  expect(name.value).toBe("Draft");
  await click(title);
  await click(t("memory.discard"));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-controls")).toBe(region.id);
  expect(region.isConnected && region.hidden).toBe(true);
  expect(name.isConnected).toBe(false);
});

it("downloads a full export explicitly and refuses a projected response", async () => {
  await open("de");
  const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fixture");
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await click(t("browserCompany.export"));
  const request = vi.mocked(serverFetch).mock.calls.at(-1)![1]!;
  expect(JSON.parse(String(request.body))).toEqual({
    action: "export", id: company.id, scope: "fixture", historyGeneration: 1,
  });
  const payload = create.mock.calls[0]![0] as Blob;
  expect(JSON.parse(await payload.text()).tasks).toEqual([{ kind: "brief" }]);
  expect(download).toHaveBeenCalledTimes(1);
  vi.mocked(serverFetch).mockResolvedValueOnce(Response.json({
    id: company.id, profile, history: [], tasks: [], profilesOnly: true,
  }));
  await click(t("browserCompany.export"));
  expect(host.textContent).toContain(t("browserCompany.error"));
  expect(download).toHaveBeenCalledTimes(1);
});

it("edits, previews and saves profile choices through the desktop menus in German", async () => {
  const saved = await open("de");
  expect(button("Unternehmensdaten exportieren")).toBeTruthy();
  await click(t("kenGoal.company.edit"));
  expect(host.textContent).toContain(t("browserCompany.intro"));
  const triggers = [...host.querySelectorAll<HTMLButtonElement>("[data-select-trigger]")];
  expect(triggers.map(el => el.getAttribute("aria-label"))).toEqual([
    t("kenGoal.company.stage"), t("kenGoal.company.template"), "Unternehmenssprache",
  ]);
  const [stage, type, language] = triggers;
  expect(selectBehind(language)!.value).toBe("vi");
  await pickOption(stage, "new");
  await pickOption(type, "custom");
  const custom = [...host.querySelectorAll("form label")].find(
    label => label.textContent === t("kenGoal.company.businessLabel"),
  )!.querySelector("input")!;
  expect(custom.required && !custom.disabled).toBe(true);
  custom.value = "Atelier";
  custom.dispatchEvent(new Event("input", { bubbles: true }));
  await pickOption(language, "fa");
  await click(t("kenGoal.company.preview"));
  const preview = host.querySelector("[data-preview]")!;
  expect(preview.textContent).toContain(t("kenGoal.company.new"));
  expect(preview.textContent).toContain(t("kenGoal.company.custom"));
  expect(preview.textContent).toContain(t("kenGoal.cash.count", { count: 1 }));
  expect(preview.textContent).not.toContain(t("browserCompany.error"));
  await click(t("kenGoal.company.save"));
  expect(saved).toHaveBeenCalledWith(expect.objectContaining({
    locale: "fa", stage: "new", template: "custom", businessLabel: "Atelier",
  }));
});

it.each([["pt-PT", "pt-br"], ["zh-HK", "zh-tw"], ["zh-MO", "zh-tw"], ["in-ID", "id"]])(
  "uses the browser language pack for %s after a confirmed deletion and failed refresh",
  async (locale, pack) => {
    await open(locale);
    await click(t("browserCompany.memoryLibrary"));
    host.querySelector("section[data-memory-library] details")!.setAttribute("open", "");
    await click(t("common.delete"));
    vi.mocked(serverFetch)
      .mockResolvedValueOnce(Response.json({ id: company.id, key: source.key, deleted: true }))
      .mockResolvedValueOnce(Response.json({ error: "opc_unavailable" }, { status: 503 }));
    await click(t("common.delete"));
    const status = host.querySelector("[data-field=opcStatus]")!;
    expect(status.textContent).toContain(companyText(pack)("memoryUpdated"));
    expect(status.querySelector("button")?.textContent).toBe(locales[pack]!["kenGoal.company.retry"]);
  },
);

it("localizes memory deletion, focuses Cancel and clears approval when changing the source type", async () => {
  await open("de");
  await click(t("browserCompany.memoryLibrary"));
  host.querySelector("section[data-memory-library] details")!.setAttribute("open", "");
  await click("Löschen");
  expect(document.activeElement).toBe(button(t("common.cancel")));
  expect(button("Löschen")).toBeTruthy();
  expect(host.textContent).not.toContain(t("kenGoal.company.confirm"));
  await click(t("common.cancel"));
  await click(t("kenGoal.company.edit"));
  expect(host.textContent).toContain(t("kenGoal.company.goalField") + " · Plan");
  expect(host.textContent).toContain(t("rail.localWork") + " · Plan");
  const kind = host.querySelector<HTMLSelectElement>("select[name=kind]")!;
  const approved = host.querySelector<HTMLInputElement>("input[name=approved]")!;
  expect(approved.checked).toBe(true);
  await pickOption(kind, "skill");
  expect(kind.value).toBe("skill");
  expect(approved.checked).toBe(false);
  await pickOption(kind, "note");
  const file = host.querySelector<HTMLInputElement>("input[type=file]")!;
  Object.defineProperty(file, "files", { value: [new File(["x"], "photo.png")] });
  await act(async () => { file.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(kind.value).toBe("image");
  expect(selectTrigger(kind)!.textContent).toBe(t("browserCompany.memory_image"));
});

it("localizes the private export confirmation and download actions", async () => {
  await open("de");
  await click(t("kenGoal.company.exportPrivate") + " · " + t("browserCompany.registration") + " + " + t("browserCompany.memoryLibrary"));
  expect(document.activeElement).toBe(button(t("common.cancel")));
  await click("Herunterladen");
  let filename = "";
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fixture");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function(this: HTMLAnchorElement) {
    filename = this.download;
  });
  await click(t("kenGoal.company.exportPrivate"));
  expect(filename).toBe("startupbot-company-private.json");
  await click("Zurück");
  expect(button("Unternehmensdaten exportieren")).toBeTruthy();
});

it("uses the shared platform picker on a Persian touch screen", async () => {
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation(query => {
    const result = media(query);
    if (query === TOUCH_SCREEN) Object.defineProperty(result, "matches", { value: true });
    return result;
  });
  await open("fa");
  await click(t("kenGoal.company.edit"));
  expect(document.documentElement.dir).toBe("rtl");
  expect(host.querySelectorAll("select[data-look=select]")).toHaveLength(3);
  expect(host.querySelector("[data-select-trigger]")).toBeNull();
});
