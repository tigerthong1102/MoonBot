import { Window } from "happy-dom";
import { afterEach, expect, it, vi } from "vitest";
import { installCompany } from "../../apps/ai-pilot/opc-ui.js";
import { companyText } from "../../apps/ai-pilot/opc-copy.js";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const el = id => document.getElementById(id);
let f;
afterEach(async () => {
  vi.unstubAllGlobals();
  await f?.close();
});

it.each(["vi","en"])("creates a reviewed company, accepts a draft and revokes its source in %s", async locale => {
  vi.stubGlobal("document",new Window().document);
  f = await startMobileFixture();
  f.settings.opcOwners = ["alice"];
  const cookie = await f.login("alice");
  const t = companyText(locale);
  const api = async (path,body) => {
    const r = await f.call("/"+path,cookie,{account:"alice",...body});
    if (!r.ok) throw Error(await r.text());
    return r;
  };
  const page = await (await f.call("?lang="+locale,null)).text();
  document.body.innerHTML = page.split("<body>")[1].split('<script type="module"')[0];
  const reset = installCompany({el,api,locale,owner:()=>"alice"});
  expect(el("opc").hidden).toBe(true);
  reset("pilot");
  el("opc").open = true;
  el("opc").ontoggle();
  const click = async key => {
    const control = await vi.waitFor(()=>{
      const current = Array.from(el("opc").querySelectorAll("button")).find(b=>b.textContent===t(key));
      expect(current,el("opcStatus").textContent).toBeTruthy();
      return current;
    });
    control.click();
  };
  await click("add");
  const values = ["Công ty mẫu","Tăng trưởng","<b>App</b>","SaaS","Bảng giá số 1"];
  const fields = el("opc").querySelectorAll("input[required]");
  expect(fields).toHaveLength(values.length);
  fields.forEach((field,i)=>{ field.value = values[i]; });
  el("opc").open = false;
  el("opc").ontoggle();
  el("opc").open = true;
  el("opc").ontoggle();
  expect(el("opc").querySelector("input").value).toBe(values[0]);
  await click("preview");
  expect(el("opc").querySelector("b")).toBeNull();
  expect(f.ledger.db.prepare("SELECT count(*) AS n FROM opc_companies").get().n).toBe(0);
  await click("save");
  await click("marketing");
  await click("accept");
  await vi.waitFor(()=>expect(el("opc").textContent).toContain(t("accepted")));
  expect(el("opc").querySelector("pre").textContent).toContain("<b>App</b>");
  expect(el("opc").querySelector("b")).toBeNull();
  await click("revoke");
  await click("confirm");
  await vi.waitFor(()=>expect(el("opc").textContent).toContain(t("revoked")));
  expect(el("opc").textContent).not.toContain("Bảng giá");
  reset();
  expect(el("opcContent").textContent).toBe("");
  expect(f.generations).toEqual([]);
});
