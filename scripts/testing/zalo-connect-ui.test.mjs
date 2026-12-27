// @vitest-environment happy-dom
import { afterEach,expect,it,vi } from "vitest";
import { botApiField } from "../../apps/ai-pilot/zalo-hub-ui.js";

afterEach(()=>{
  document.body.replaceChildren();
  document.documentElement.removeAttribute("lang");
});

it.each([
  ["vi-VN","Cách lấy mã bot","Tạo bot","Kiểm tra bot","Create bot"],
  ["en-US","How to get your bot token","Create bot","Verify bot","Tạo bot"],
])("shows the in-app token guide in %s without submitting the form", (lang,title,create,verify,foreign)=>{
  document.documentElement.lang=lang;
  const panel=document.body.appendChild(document.createElement("section")), request=vi.fn();
  botApiField(panel,request,vi.fn());
  const guide=panel.querySelector("details");
  expect(guide.querySelector("summary").textContent).toBe(title);
  const steps=[...guide.querySelectorAll("p")].map(step=>step.textContent);
  expect(steps).toHaveLength(4);
  for (const [index,term] of ["Zalo Bot Manager",create,"Bot Token",verify].entries())
    expect(steps[index]).toContain(term);
  expect(guide.textContent).not.toContain(foreign);
  expect(panel.querySelector("a")).toBeNull();
  const field=panel.querySelector("input");
  field.value="17:fixture";
  guide.querySelector("summary").click();
  expect(request).not.toHaveBeenCalled();
  expect(field.value).toBe("17:fixture");
  expect(guide.textContent).not.toContain("17:fixture");
});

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
