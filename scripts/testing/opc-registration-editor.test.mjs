// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";
import nativeText from "../../electron/native-text.cjs";
import { goalText, setGoalLabels } from "../../electron/opc-goal-view.js";
import { leaveBusinessProfile } from "../../src/lib/leave-business-profile.ts";

afterEach(() => document.body.replaceChildren());

async function open({ desktop = false, locale = "en", refresh, save } = {}) {
  document.body.innerHTML = '<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const el = id => document.getElementById(id);
  const panel = el("opc"), content = el("opcContent"), notice = el("opcStatus");
  const original = { legalName: "Studio LLC", number: "100", authority: "", issuedOn: "" };
  const record = name => ({ id: "studio", revision: 4, profile: { name, goal: "Design" }, registrationAvailable: true,
    registrationRevision: 2, tasks: [], history: [] });
  let owner = "Alice";
  const calls = [], writes = [];
  const api = async (_, body) => {
    calls.push(body.action);
    if (body.action === "list") return Response.json({ companies: [{ id: "studio", name: owner }] });
    if (body.id !== "studio") throw Error("Unexpected company");
    if (body.action === "read") {
      if (writes.length && owner === "Alice") return Response.json(await refresh(record("Renamed")));
      return Response.json(record(owner));
    }
    if (body.action === "registrationRead") return Response.json({ id: body.id, revision: 2, registration: original });
    if (body.action === "registrationSave") {
      writes.push(body);
      const result = { id: body.id, revision: 3, registration: body.registration };
      return Response.json(save ? await save(result) : result);
    }
    throw Error(body.action);
  };
  if (desktop) setGoalLabels(nativeText.kenLabels(locale));
  const reset = installCompany({ el, api, owner: () => owner, profilesOnly: !desktop,
    locale, localOnly: desktop, privateProfile: desktop, goalText: desktop ? goalText : undefined });
  const button = label => Array.from(content.querySelectorAll("button")).find(b => b.textContent === label);
  const select = async account => {
    owner = account;
    reset(desktop ? "pilot" : "profiles");
    panel.open = true;
    panel.ontoggle();
    await vi.waitFor(() => expect(button(account)).toBeTruthy());
    button(account).click();
    await vi.waitFor(() => expect(content.querySelector("[data-registration-open]")).toBeTruthy());
  };
  const edit = async () => {
    content.querySelector("[data-registration-open]").click();
    await vi.waitFor(() => expect(content.querySelector("[name=legalName]")?.value).toBe(original.legalName));
    const form = content.querySelector("[data-registration]");
    form.querySelector("[name=legalName]").value = owner + " draft";
    return form;
  };
  await select(owner);
  return { content, notice, calls, writes, button, select, edit };
}

it.each(["de", "fa"])("uses localized desktop actions for company deletion and draft cancellation in %s", async locale => {
  const catalog = JSON.parse(readFileSync(new URL("../../src/locales/" + locale + ".json", import.meta.url), "utf8"));
  const { content, button, edit } = await open({ desktop: true, locale });
  button(catalog["browserCompany.delete"]).click();
  expect(document.activeElement.textContent).toBe(catalog["common.cancel"]);
  expect(content.textContent).not.toContain(catalog["kenGoal.company.confirm"]);
  button(catalog["common.cancel"]).click();
  const form = await edit();
  const leave = vi.fn();
  leaveBusinessProfile(content, leave);
  expect(content.querySelector("[data-discard]").textContent).toBe(catalog["common.cancel"] + catalog["memory.discard"]);
  button(catalog["common.cancel"]).click();
  expect(form.isConnected).toBe(true);
  expect(leave).not.toHaveBeenCalled();
});

it.each(["save", "remove"])("reads current company data after a confirmed registration %s", async operation => {
  const { content, edit, calls, writes, button } = await open({
    refresh: record => ({ ...record, revision: 5, paused: true, pauseAvailable: true,
      registrationRevision: operation === "remove" ? undefined : 3 }),
  });
  const form = await edit();
  if (operation === "remove") {
    button(companyText("en")("registrationClear")).click();
    button(companyText("en")("registrationClear")).click();
  } else form.requestSubmit();
  await vi.waitFor(() => expect(content.querySelector("h3")?.textContent).toBe("Renamed"));
  expect(button(companyText("en")("resume"))).toBeTruthy();
  expect(form.isConnected).toBe(false);
  expect(writes[0].registration).toEqual(operation === "remove" ? null : expect.objectContaining({ legalName: "Alice draft" }));
  expect(calls).toEqual(["list", "read", "registrationRead", "registrationSave", "read"]);
});

it.each([503, 409, "wrong company", "older revision"])("does not replay a confirmed registration after refresh fails with %s", async failure => {
  const { content, edit, notice, calls, writes } = await open({
    refresh: record => {
      if (failure === "wrong company") return { ...record, id: "other" };
      if (failure === "older revision") return { ...record, revision: 3 };
      throw Object.assign(Error(), { status: failure, code: failure === 409 ? "opc_changed" : "opc_unavailable" });
    },
  });
  const form = await edit();
  leaveBusinessProfile(content, vi.fn());
  expect(content.querySelector("[data-discard]")).toBeTruthy();
  form.requestSubmit();
  await vi.waitFor(() => expect(notice.textContent).toContain(companyText("en")("memoryUpdated")));
  expect(content.children).toHaveLength(0);
  const retry = notice.querySelector("button");
  expect(document.activeElement).toBe(retry);
  retry.click();
  await vi.waitFor(() => expect(content.querySelector("button")?.textContent).toBe("Alice"));
  expect(calls).toEqual(["list", "read", "registrationRead", "registrationSave", "read", "list"]);
  expect(writes).toHaveLength(1);
});

it.each(["save", "refresh"])("keeps the new account's draft after a late registration %s", async stage => {
  const pending = Promise.withResolvers();
  const { select, edit, calls, writes, notice } = await open({
    save: async result => { if (stage === "save") await pending.promise; return result; },
    refresh: async record => { await pending.promise; return record; },
  });
  (await edit()).requestSubmit();
  await vi.waitFor(() => expect(calls.at(-1)).toBe(stage === "save" ? "registrationSave" : "read"));
  await select("Bob");
  const next = await edit();
  const field = next.querySelector("[name=legalName]");
  field.focus();
  const before = [...calls];
  pending.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("Bob draft");
  expect(notice.textContent).toBe("");
  expect(calls).toEqual(before);
  expect(writes).toHaveLength(1);
});
