// @vitest-environment happy-dom
import { afterEach,expect,it,vi } from "vitest";
import { botApiField } from "../../apps/ai-pilot/zalo-hub-ui.js";

afterEach(()=>document.body.replaceChildren());

it("checks only an explicit valid paste once, wipes the field and waits for a separate approval",async()=>{
  const panel=document.body.appendChild(document.createElement("section"));
  const paused=Promise.withResolvers(),verify=vi.fn(()=>paused.promise),announce=vi.fn();
  botApiField(panel,verify,announce);
  const field=panel.querySelector("input"),submit=panel.querySelector("button");
  expect(field.type).toBe("password");
  expect(field.autocomplete).toBe("off");
  const paste=text=>{
    const preventDefault=vi.fn();
    field.onpaste({clipboardData:{getData:()=>text},preventDefault});
    expect(preventDefault).toHaveBeenCalledOnce();
  };
  paste("OA other value");
  expect(announce).toHaveBeenCalledOnce();
  expect(verify).not.toHaveBeenCalled();
  paste(" 17:synthetic-only\n");
  expect(field.value).toBe("");
  expect(submit.disabled).toBe(true);
  expect(verify).toHaveBeenCalledExactlyOnceWith("begin",{token:"17:synthetic-only"});
  field.form.onsubmit({preventDefault(){}});
  expect(verify).toHaveBeenCalledTimes(1);
  paused.resolve();
  await paused.promise;
  expect(submit.disabled).toBe(false);
  expect(panel.innerHTML).not.toContain("synthetic-only");
  panel.remove();
  field.value="17:synthetic-only";
  field.form.onsubmit({preventDefault(){}});
  expect(verify).toHaveBeenCalledTimes(1);
});
