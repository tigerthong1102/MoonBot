import {createElement} from "react";
import {createRoot} from "react-dom/client";
import {flushSync} from "react-dom";
import {Select} from "../src/components/Select.tsx";

export function companySelect(label,options=[],value="",disabled=false) {
  if (!customElements.get("opc-picker")) customElements.define("opc-picker",class extends HTMLElement {
    disconnectedCallback() {
      queueMicrotask(()=>{if (!this.isConnected) this.dispose?.();});
    }
  });
  const host=document.createElement("opc-picker");
  const root=createRoot(host);
  let disposed=false;
  host.dispose=()=>{
    disposed=true;
    root.unmount();
  };
  const render=()=>{
    if (disposed) return;
    flushSync(()=>root.render(createElement(Select,{
      "aria-label":label,className:"w-full",size:"lg",value,disabled,
      onChange:event=>{value=event.target.value;render();},
    },options.map(item=>createElement("option",{
      key:item.value,value:item.value,disabled:!!item.disabled,
    },item.label)))));
  };
  Object.defineProperties(host,{
    value:{get:()=>host.querySelector("select")?.value??value},
    disabled:{get:()=>disabled},
    selectedOptions:{get:()=>host.querySelector("select")?.selectedOptions??[]},
  });
  host.update=(choices,selected,locked=false)=>{
    options=choices;
    value=selected;
    disabled=locked;
    render();
  };
  host.setLabel=next=>{label=next;render();};
  host.lock=()=>{
    value=host.value;
    disabled=true;
    render();
  };
  render();
  return host;
}
