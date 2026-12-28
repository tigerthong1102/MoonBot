// @vitest-environment happy-dom
import { afterEach,expect,it,vi } from "vitest";
import { accountTitle,botApiField } from "../../apps/ai-pilot/zalo-hub-ui.js";

it("hides generated slot numbers but retains a matching paper code for ambiguous accounts",()=>{
  const a={name:"Bếp Mây",slot:"shop17",label:"shop17",thread:"private",bot:"17"};
  expect(accountTitle(a)).toBe("Bếp Mây");
  expect(accountTitle({...a,name:"Zalo · Bếp Mây"})).toBe("Zalo · Bếp Mây");
  expect(accountTitle({...a,shopCode:"5F8862934A"})).toBe("Bếp Mây · 5F8862934A");
  expect(accountTitle({...a,name:"17",shopCode:"5F8862934A"})).toBe("Zalo · 5F8862934A");
  expect(accountTitle({...a,label:"Chi nhánh Huế"})).toBe("Chi nhánh Huế · Bếp Mây");
});

afterEach(()=>{
  document.body.replaceChildren();
  document.documentElement.removeAttribute("lang");
});

it.each([
  ["vi-VN","Hướng dẫn lấy mã Bot","Tạo bot","Kết nối Zalo","Create bot"],
  ["en-US","How to get your bot token","Create bot","Connect Zalo","Tạo bot"],
])("shows the in-app token guide in %s without submitting the form", (lang,title,create,verify,foreign)=>{
  document.documentElement.lang=lang;
  const panel=document.body.appendChild(document.createElement("section")), request=vi.fn();
  botApiField(panel,request,vi.fn());
  const guide=panel.querySelector("details");
  expect(guide.querySelector("summary").textContent).toBe(title);
  const submit=panel.querySelector("button");
  expect(submit.textContent).toBe(verify);
  expect(submit.nextElementSibling).toBe(guide);
  expect(panel.querySelector("input").placeholder).toBe(lang==="vi-VN"?"Mã Bot (Token)":"Bot token");
  expect(panel.querySelector("#zaloTokenHelp").textContent).toBe(lang==="vi-VN"
    ?"Giữ kín mã, đừng chia sẻ với ai.":"Keep your token private. Never share it with anyone.");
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

it("checks a pasted token only on submit, wipes the field and waits for a separate approval",async()=>{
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
  expect(announce).toHaveBeenLastCalledWith("");
  expect(verify).not.toHaveBeenCalled();
  announce.mockClear();
  field.form.onsubmit({preventDefault(){}});
  expect(announce).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^(Không thể kết nối Zalo|Couldn’t connect to Zalo)/));
  expect(verify).not.toHaveBeenCalled();
  paste(" 17:synthetic-only\n");
  expect(verify).not.toHaveBeenCalled();
  expect(announce).toHaveBeenLastCalledWith("");
  expect(field.value).toBe("17:synthetic-only");
  field.form.onsubmit({preventDefault(){}});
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
