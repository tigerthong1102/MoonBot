import { installZaloShop } from "./zalo-shop-ui.js";

const el=id=>document.getElementById(id);
async function api(path,body,signal) {
  const res=await fetch(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...body,slot:body.slot || el("labBranch").value}),signal,redirect:"error"});
  if(!res.ok) throw Object.assign(Error("Chưa thực hiện được"),{code:(await res.json()).error?.code});
  return res;
}
if (el("demoApi")) {
  new MutationObserver(()=>{
    const form=el("zaloContent").querySelector(".zalo-api");
    if (!form || form.querySelector("[data-sample]")) return;
    const input=form.querySelector("input"), demo=document.createElement("button");
    const code=(el("labBranch").value==="west"?"18":"17")+":synthetic-only";
    input.placeholder=code;
    form.querySelector("small").textContent="Mã giả lập trên máy. Không dùng mã bot thật.";
    demo.type="button";demo.className="ui-button primary";demo.dataset.sample="";
    demo.textContent="Dùng mã mẫu";
    demo.onclick=()=>{input.value=code;form.requestSubmit();};
    form.querySelector("button").classList.remove("primary");
    form.append(demo);
  }).observe(el("zaloContent"),{childList:true,subtree:true});
}
const panel=installZaloShop({el,api,owner:()=>"alice"});
panel.available(true);
const people={guest:"Khách",kitchen:"Bếp",driver:"Bên giao hàng"};
let step,working=false;
async function refresh(kind="sync",actor,text) {
  if (working) return;
  working=true;el("labBranch").disabled=true;
  try {
    const data=await (await api("lab",{kind,actor,text,consent:el("labConsent").checked})).json();
    const active=data.phase==="active",o=data.order;
    el("zaloShop").firstChild.textContent=data.phase==="off"?"＋ Kết nối Zalo":"Mở sổ đơn";
    el("labSend").disabled=!active;
    el("labBurst").disabled=!active || data.burst;
    el("labStatus").textContent=active?data.count+" đơn · "+data.models+" lượt gọi AI":"Mở sổ để kết nối và bật nhận đơn.";
    step=!o?["guest",el("labBranch").value==="west"?"1,5 kg xoài cát":"2 cơm gà"]:({
      missing:["guest","12 Lê Lợi, Quận 1"],quote:["guest","Chốt "+o.id+"-"+o.revision],
      kitchen:["kitchen","Xong "+o.id],shipping:["driver",(o.dispatched?"Đã giao ":"Đang giao ")+o.id],
    })[o.phase];
    el("labStep").disabled=!active || !step || data.burst || Boolean(o?.hold);
    el("labStep").textContent=data.burst?"Mở sổ để xem ca 100 khách":step?people[step[0]]+" · "+step[1]:"Đã xong, mở sổ để đối soát";
    el("labFeed").replaceChildren();
    for(const m of data.feed){
      const p=document.createElement("p");
      const to=m.chat_id.slice(5);
      p.textContent=(people[to] || "Khách mẫu "+to.replace("buyer",""))+" · "+m.text;
      if(m.image){
        const img=document.createElement("img");
        img.width=192;img.height=192;img.alt="QR chuyển khoản trong tin nhắn thử";
        img.src="data:image/png;base64,"+m.image;
        p.append(img);
      }
      el("labFeed").append(p);
    }
  } catch {el("labStatus").textContent="Kiểm tra bot đã kết nối và người nhắn đã ghép đúng vai trò. Nếu hết phiên, mở lại bản thử.";}
  finally {working=false;el("labBranch").disabled=false;}
}
el("labBranch").onchange=()=>{
  el("labText").value=el("labBranch").value==="west"?"1,5 kg xoài cát":"2 cơm gà";
  el("actor").value="guest";
  void refresh();
};
el("owner").onsubmit=e=>{
  e.preventDefault();
  el("ownerHint").textContent=panel.command(el("ownerText").value)?"Đã mở công cụ trong StartupBot.":"Thử “Hãy cài đặt StartupBot vào Zalo”, “Xem đơn Zalo” hoặc “Xuất sổ Zalo ra Excel”.";
};
el("labSend").onclick=()=>refresh("send",el("actor").value,el("labText").value);
el("labBurst").onclick=()=>refresh("burst");
el("labStep").onclick=()=>refresh("send",...step);
el("zaloPanel").addEventListener("close",()=>refresh());
void refresh();
