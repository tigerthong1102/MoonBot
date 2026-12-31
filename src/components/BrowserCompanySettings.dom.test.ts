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
  browserStorageOwner: () => "fixture", serverFetch: vi.fn(),
}));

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
  root = undefined;
  host.remove();
  setLocale("en");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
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
      case "discover": return Response.json({ opc: "profiles", historyGeneration: 1, scope: "fixture" });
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
