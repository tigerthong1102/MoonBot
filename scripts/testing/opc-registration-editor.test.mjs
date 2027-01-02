// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";
import nativeText from "../../electron/native-text.cjs";
import { goalText, setGoalLabels } from "../../electron/opc-goal-view.js";
import { leaveBusinessProfile } from "../../src/lib/leave-business-profile.ts";

afterEach(() => document.body.replaceChildren());

async function open({ desktop = false, locale = "en", refresh, save, onList, reread, sibling, id = "studio" } = {}) {
  document.body.innerHTML = '<details id="opc"><summary id="opcTitle"></summary><div id="opcStatus"></div><div id="opcContent"></div></details>';
  const el = id => document.getElementById(id);
  const panel = el("opc"), content = el("opcContent"), notice = el("opcStatus");
  const original = { legalName: "Studio LLC", number: "100", authority: "", issuedOn: "" };
  const record = name => ({ id, revision: 4, profile: { name, goal: "Design" }, registrationAvailable: true,
    registrationRevision: 2, tasks: [], history: [] });
  let owner = "Alice";
  const calls = [], writes = [];
  const api = async (_, body) => {
    calls.push(body.action);
    if (body.action === "list") {
      onList?.(writes.length);
      return Response.json({ companies: [{ id, name: owner }, ...(sibling ? [sibling] : [])] });
    }
    if (body.id !== id) throw Error("Unexpected company");
    if (body.action === "read") {
      if (writes.length && owner === "Alice") return Response.json(await refresh(record("Renamed")));
      if (sibling) return Response.json({ ...record(owner), renameAvailable: true, editAvailable: true });
      return Response.json(record(owner));
    }
    if (body.action === "rename" && sibling) return Response.json({ ...record(body.name), revision: body.revision + 1 });
    if (body.action === "registrationRead") return Response.json(writes.length && reread ? await reread() : { id: body.id, revision: 2, registration: original });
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
  const edit = async (dirty = true) => {
    content.querySelector("[data-registration-open]").click();
    await vi.waitFor(() => expect(content.querySelector("[name=legalName]")?.value).toBe(original.legalName));
    const form = content.querySelector("[data-registration]");
    const name = form.querySelector("[name=legalName]");
    if (dirty) {
      name.value = owner + " draft";
      name.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return form;
  };
  await select(owner);
  return { content, notice, calls, writes, button, select, edit };
}

it("distinguishes a newly duplicated name in the profile and deletion confirmation", async () => {
  const { content, button } = await open({ sibling: { id: "studio22", name: "Kite" } });
  const t = companyText("en");
  button(t("rename")).click();
  content.querySelector("form input").value = "Kite";
  content.querySelector("form").requestSubmit();
  await vi.waitFor(() => expect(content.querySelector("h3")?.textContent).toBe("Kite · studio"));
  button(t("delete")).click();
  expect(content.querySelector("p").textContent).toContain("Kite · studio · ");
});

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

it.each([true, false])("protects unsaved license fields during delete confirmation, desktop=%s", async desktop => {
  const { edit, button, writes } = await open({ desktop });
  const form = await edit(false);
  const remove = companyText("en")("registrationClear");
  const number = form.querySelector("[name=number]");
  expect(number.dir).toBe("auto");
  button(remove).click();
  const pending = button(remove);
  number.value = "جدید";
  number.dispatchEvent(new Event("input", { bubbles: true }));
  expect(pending.isConnected).toBe(false);
  expect(button(remove).disabled).toBe(true);
  pending.click();
  expect(writes).toEqual([]);
  expect(number.value).toBe("جدید");
  number.value = "100";
  number.dispatchEvent(new Event("input", { bubbles: true }));
  expect(button(remove).disabled).toBe(false);
});

it("brings the refreshed profile into the actual Settings scroll area", async () => {
  const { content, edit } = await open({ refresh: record => record });
  const viewport = document.createElement("div");
  viewport.dataset.settingsScroll = "";
  document.body.append(viewport);
  const panel = content.closest("details");
  viewport.append(panel);
  Object.defineProperty(viewport, "clientHeight", { value: 500 });
  viewport.getBoundingClientRect = () => ({ top: 120 });
  const form = await edit();
  viewport.scrollTop = 800;
  content.getBoundingClientRect = () => ({ top: -480 });
  form.requestSubmit();
  await vi.waitFor(() => expect(content.querySelector("h3")?.textContent).toBe("Renamed"));
  expect(viewport.scrollTop).toBe(200);
});

it.each(["save", "remove"])("reads current company data after a confirmed registration %s", async operation => {
  const { content, edit, calls, writes, button } = await open({
    refresh: record => ({ ...record, revision: 5, paused: true, pauseAvailable: true,
      registrationRevision: operation === "remove" ? undefined : 3 }),
  });
  const form = await edit(operation !== "remove");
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

it.each([false, true])("keeps an acknowledged write through repeated list errors, desktop=%s", async desktop => {
  const failed = () => { throw Object.assign(Error(), { status: 503 }); };
  let remaining = 2;
  const { edit, notice, content, calls, writes } = await open({
    desktop, refresh: failed, onList: count => { if (count && remaining-- > 0) failed(); },
  });
  (await edit()).requestSubmit();
  for (let retries = 0; retries < 3; retries++) {
    await vi.waitFor(() => expect(notice.textContent).toContain(companyText("en")("memoryUpdated")));
    expect(content.children).toHaveLength(0);
    expect(calls.filter(name => name === "list")).toHaveLength(retries + 1);
    notice.querySelector("button").click();
  }
  await vi.waitFor(() => expect(content.textContent).toContain("Alice"));
  expect(notice.textContent).toBe("");
  expect(writes).toHaveLength(1);
});

it("drops confirmation if authorization expires during reload", async () => {
  const { edit, notice, content, calls, writes } = await open({
    refresh: () => { throw Object.assign(Error(), { status: 503 }); },
    onList: count => { if (count) throw Object.assign(Error(), { status: 403, code: "opc_disabled" }); },
  });
  (await edit()).requestSubmit();
  const message = companyText("en")("memoryUpdated");
  await vi.waitFor(() => expect(notice.textContent).toContain(message));
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(notice.textContent).toContain(companyText("en")("opc_disabled")));
  expect(notice.textContent).not.toContain(message);
  expect(content.children).toHaveLength(0);
  expect(calls.at(-1)).toBe("list");
  expect(writes).toHaveLength(1);
});

it.each([true, false])("compares the edited field after a registration conflict without replay, desktop=%s", async desktop => {
  const { edit, content, notice, writes, calls } = await open({
    desktop,
    save: () => { throw Object.assign(Error(), { code: "opc_changed", status: 409 }); },
    reread: () => ({ id: "studio", revision: 3, registration: { legalName: "New <name>", number: "200" } }),
  });
  const form = await edit();
  form.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  expect(form.querySelector("[name=legalName]").readOnly).toBe(true);
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(form.querySelector("[data-registration-saved] bdi")?.textContent).toBe("New <name>"));
  expect(form.querySelector("[name=legalName]").value).toBe("Alice draft");
  expect(form.querySelector("[name=number]").value).toBe("200");
  expect(notice.textContent).toBe("");
  expect(content.querySelector("button").textContent).toBe(companyText("en")("memoryBack"));
  expect(form.querySelectorAll("[data-registration-saved]")).toHaveLength(1);
  form.requestSubmit();
  const leave = vi.fn();
  leaveBusinessProfile(content, leave);
  expect(content.querySelector("[data-discard]")).toBeTruthy();
  expect(leave).not.toHaveBeenCalled();
  expect(writes).toHaveLength(1);
  expect(calls.at(-1)).toBe("registrationRead");
});

it.each([true, false])("continues a compared draft on the new revision only on explicit save, desktop=%s", async desktop => {
  const { edit, content, notice, writes } = await open({
    desktop, id: "studio001", sibling: { id: "studio002", name: "Renamed" },
    save: result => {
      if (writes.length === 1) throw Object.assign(Error(), { code: "opc_changed", status: 409 });
      return { ...result, revision: 4 };
    },
    reread: () => ({ id: "studio001", revision: 3, registration: { legalName: "Other", number: "204" } }),
    refresh: record => ({ ...record, revision: 5, registrationRevision: writes.length === 1 ? 3 : 4 }),
  });
  const old = await edit();
  old.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(content.querySelector("[data-registration-edit]")).toBeTruthy());
  const resume = content.querySelector("[data-registration-edit]");
  resume.click();
  await vi.waitFor(() => expect(old.isConnected).toBe(false));
  const form = content.querySelector("[data-registration]");
  const name = form.querySelector("[name=legalName]");
  expect(document.activeElement).toBe(name);
  expect(name.readOnly).toBe(false);
  expect(form.querySelector("p").textContent).toBe("Renamed · studio001");
  expect(name.value).toBe("Alice draft");
  expect(form.querySelector("[name=number]").value).toBe("204");
  expect(old.isConnected).toBe(false);
  expect(writes).toHaveLength(1);
  name.value = "Combined";
  resume.click();
  expect(form.isConnected).toBe(true);
  form.requestSubmit();
  await vi.waitFor(() => expect(form.isConnected).toBe(false));
  expect(writes).toHaveLength(2);
  expect(writes[1]).toMatchObject({ revision: 3, registration: { legalName: "Combined", number: "204" } });
});

it.each([true, false])("keeps a compared draft read-only while its company is paused elsewhere, desktop=%s", async desktop => {
  let paused = true;
  const { edit, content, notice, writes } = await open({
    desktop,
    save: () => { throw Object.assign(Error(), { code: "opc_changed", status: 409 }); },
    reread: () => ({ id: "studio", revision: 3, registration: { legalName: "Saved", number: "220" } }),
    refresh: record => ({ ...record, revision: paused ? 5 : 6, registrationRevision: 3, paused }),
  });
  const old = await edit();
  old.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(content.querySelector("[data-registration-edit]")).toBeTruthy());
  const resume = content.querySelector("[data-registration-edit]");
  resume.click();
  await vi.waitFor(() => expect(notice.textContent).toBe(companyText("en")("opc_locked")));
  expect(old.isConnected).toBe(true);
  expect(old.querySelector("[name=legalName]").readOnly).toBe(true);
  old.requestSubmit();
  expect(writes).toHaveLength(1);
  paused = false;
  resume.click();
  await vi.waitFor(() => expect(old.isConnected).toBe(false));
  expect(content.querySelector("[name=legalName]").value).toBe("Alice draft");
  expect(content.querySelector("[name=number]").value).toBe("220");
  expect(content.querySelector("[name=legalName]").readOnly).toBe(false);
  expect(writes).toHaveLength(1);
});

it("never compares unrelated registration data after losing access", async () => {
  const { edit, content, notice, writes } = await open({
    save: () => { throw Object.assign(Error(), { code: "opc_changed", status: 409 }); },
    reread: () => { throw Object.assign(Error(), { status: 403, code: "opc_disabled" }); },
  });
  (await edit()).requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(content.children).toHaveLength(0));
  expect(notice.textContent).toContain(companyText("en")("opc_disabled"));
  expect(writes).toHaveLength(1);
});

it.each([false,true])("reloads a conflicting removal without a replay using the current paused state (%s)", async paused => {
  const { edit, content, button, notice, writes } = await open({
    save: () => { throw Object.assign(Error(), { code: "opc_changed", status: 409 }); },
    reread: () => ({ id: "studio", revision: 3, registration: { legalName: "Retained LLC" } }),
    refresh: record => ({ ...record, revision: 5, registrationRevision: 3, paused }),
  });
  await edit(false);
  const t = companyText("en");
  button(t("registrationClear")).click();
  button(t("registrationClear")).click();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(content.querySelector("[name=legalName]")?.value).toBe("Retained LLC"));
  expect(notice.textContent).toBe(paused ? t("opc_locked") + t("retry") : "");
  expect(content.querySelector("[data-registration-saved]")).toBeNull();
  expect(content.querySelector("[name=legalName]").readOnly).toBe(paused);
  expect(Boolean(button(t("registrationClear")))).toBe(!paused);
  if (paused) content.querySelector("[data-registration]").requestSubmit();
  expect(writes).toHaveLength(1);
  expect(writes[0].registration).toBeNull();
});

it.each([true, false])("keeps the draft when the company pauses before save and resumes without a write, desktop=%s", async desktop => {
  let paused = true;
  const { edit, content, notice, calls, writes } = await open({
    desktop,
    save: () => { throw Object.assign(Error(), { status: 409, code: "opc_paused" }); },
    refresh: record => ({ ...record, revision: paused ? 5 : 6, paused }),
  });
  const form = await edit();
  form.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  expect(notice.textContent).toContain(companyText("en")("opc_locked"));
  expect(form.querySelector("[name=legalName]").readOnly).toBe(true);
  form.requestSubmit();
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(form.isConnected).toBe(false));
  const draft = () => content.querySelector("[name=legalName]");
  expect(draft().value).toBe("Alice draft");
  expect(draft().readOnly).toBe(true);
  paused = false;
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(draft().readOnly).toBe(false));
  expect(draft().value).toBe("Alice draft");
  expect(calls.slice(-4)).toEqual(["registrationRead", "read", "registrationRead", "read"]);
  expect(writes).toHaveLength(1);
});

it.each([true, false])("keeps remote edits for fields changed only by surrounding spaces, desktop=%s", async desktop => {
  const { edit, content, notice, writes } = await open({
    desktop,
    save: () => { throw Object.assign(Error(), { status: 409, code: "opc_changed" }); },
    reread: () => ({ id: "studio", revision: 3, registration: { legalName: "Updated", number: "200", authority: "Office" } }),
    refresh: record => ({ ...record, revision: 5, registrationRevision: 3 }),
  });
  const form = await edit();
  form.querySelector("[name=number]").value = " 100 ";
  form.querySelector("[name=authority]").value = "   ";
  form.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(content.querySelector("[data-registration-edit]")).toBeTruthy());
  expect(content.querySelectorAll("[data-registration-saved]")).toHaveLength(1);
  content.querySelector("[data-registration-edit]").click();
  await vi.waitFor(() => expect(form.isConnected).toBe(false));
  expect(content.querySelector("[name=legalName]").value).toBe("Alice draft");
  expect(content.querySelector("[name=number]").value).toBe("200");
  expect(content.querySelector("[name=authority]").value).toBe("Office");
  expect(writes).toHaveLength(1);
});

it.each([
  [409, "opc_paused", 3],
  [409, "opc_changed", 3],
  [503, "opc_unavailable", 4],
])("does not infer a receipt from matching text after %s %s and revision %s", async (status, code, revision) => {
  let paused = code === "opc_paused";
  const { edit, content, notice, writes } = await open({
    save: () => { throw Object.assign(Error(), { status, code }); },
    reread: () => ({ id: "studio", revision: paused ? 2 : revision,
      registration: { legalName: paused ? "Studio LLC" : "Alice draft", number: "100", authority: "", issuedOn: "" } }),
    refresh: record => ({ ...record, revision: paused ? 5 : 6, registrationRevision: paused ? 2 : revision, paused }),
  });
  const initial = await edit();
  initial.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  notice.querySelector("button").click();
  if (paused) {
    await vi.waitFor(() => expect(initial.isConnected).toBe(false));
    paused = false;
    notice.querySelector("button").click();
  }
  await vi.waitFor(() => expect(content.querySelector("[data-registration-edit]")).toBeTruthy());
  expect(content.querySelector("[name=legalName]").readOnly).toBe(true);
  expect(writes).toHaveLength(1);
});

it.each([true, false])("recognizes a saved, trimmed registration after a pause without a second write, desktop=%s", async desktop => {
  let paused = true;
  const { edit, content, notice, writes } = await open({
    desktop,
    save: () => { throw Object.assign(Error(), { status: 503 }); },
    reread: () => ({ id: "studio", revision: paused ? 2 : 3,
      registration: { legalName: paused ? "Studio LLC" : "Alice draft", number: "100", authority: "", issuedOn: "" } }),
    refresh: record => ({ ...record, revision: paused ? 5 : 6, registrationRevision: paused ? 2 : 3, paused }),
  });
  const initial = await edit(false);
  initial.querySelector("[name=legalName]").value = " Alice draft ";
  initial.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  expect(writes[0].registration.legalName).toBe("Alice draft");
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(initial.isConnected).toBe(false));
  const draft = () => content.querySelector("[name=legalName]");
  expect(draft().value).toBe(" Alice draft ");
  expect(draft().readOnly).toBe(true);
  paused = false;
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(draft().readOnly).toBe(false));
  expect(draft().value).toBe("Alice draft");
  expect(content.querySelector("[data-registration-edit]")).toBeNull();
  expect(writes).toHaveLength(1);
});

it.each([true, false])("compares on the visible form after a paused retry and a newer revision, desktop=%s", async desktop => {
  let paused = true;
  const { edit, content, notice, writes } = await open({
    desktop,
    save: () => { throw Object.assign(Error(), { status: 503 }); },
    reread: () => ({ id: "studio", revision: paused ? 2 : 3,
      registration: { legalName: paused ? "Studio LLC" : "New legal name", number: paused ? "100" : "200" } }),
    refresh: record => ({ ...record, revision: paused ? 5 : 6, registrationRevision: paused ? 2 : 3, paused }),
  });
  const initial = await edit();
  initial.requestSubmit();
  await vi.waitFor(() => expect(notice.querySelector("button")).toBeTruthy());
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(initial.isConnected).toBe(false));
  const draft = () => content.querySelector("[name=legalName]");
  expect(draft().readOnly).toBe(true);
  expect(draft().value).toBe("Alice draft");
  paused = false;
  notice.querySelector("button").click();
  await vi.waitFor(() => expect(content.querySelector("[data-registration-saved] bdi")?.textContent).toBe("New legal name"));
  expect(draft().value).toBe("Alice draft");
  expect(content.querySelector("[name=number]").value).toBe("200");
  content.querySelector("[data-registration-edit]").click();
  await vi.waitFor(() => expect(draft().readOnly).toBe(false));
  expect(draft().value).toBe("Alice draft");
  expect(writes).toHaveLength(1);
});
