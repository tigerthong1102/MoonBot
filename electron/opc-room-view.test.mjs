// @vitest-environment happy-dom
import {expect,it,vi} from "vitest";
import {roomPanel} from "./opc-room-view.js";

it("uses the shared recipient picker and sends the selected department model",()=>{
  const node=(tag,text="")=>Object.assign(document.createElement(tag),{textContent:text});
  const launch=vi.fn();
  const button=(label,onclick,parent)=>{
    const el=node("button",label);
    el.onclick=onclick;
    parent.append(el);
    return el;
  };
  const panel=roomPanel({answers:[],roles:["marketing"],model:"lead:9b",team:{marketing:{name:"writer:3b"}},limit:4},
    {node,button,launch,t:key=>key,names:{ken:"Ken",marketing:"Marketing"}});
  document.body.append(panel);
  try {
    const input=panel.querySelector("opc-picker select");
    expect(input?.value).toBe("ken");
    input.value="marketing";
    input.dispatchEvent(new Event("change",{bubbles:true}));
    const question=panel.querySelector("textarea");
    question.value=" Who checks the copy? ";
    question.dispatchEvent(new Event("input",{bubbles:true}));
    panel.lastElementChild.click();
    expect(launch).toHaveBeenCalledWith("kenMeet",{target:"marketing",model:"writer:3b",question:"Who checks the copy?",limit:5});
  } finally { panel.remove(); }
});
