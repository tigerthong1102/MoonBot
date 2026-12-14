const fold=s=>s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[.]/g,"").trim();
const region=s=>fold(s).replace(/^(tp|thanh pho|city of) +/,"");
export function nation(country) {
  const value=fold(country);
  if (["vn","vietnam","viet nam"].includes(value)) return "VN";
  if (["us","usa","united states","united states of america","hoa ky"].includes(value) || country.trim().normalize("NFC").toLowerCase()==="mỹ") return "US";
}
export function forms(country) {
  switch(nation(country)) {
    case "VN":return ["Hộ kinh doanh","Doanh nghiệp tư nhân","Công ty TNHH một thành viên","Công ty TNHH hai thành viên trở lên","Công ty cổ phần"];
    case "US":return ["Sole proprietorship","LLC","Corporation","Partnership"];
    default:return [];
  }
}

const sources={
  vn:["https://xaydungchinhsach.chinhphu.vn/toan-van-nghi-dinh-168-2025-nd-cp-ve-dang-ky-doanh-nghiep-119250702175708554.htm",/168\/2025\/NĐ-CP/iu],
  hanoi:["https://vanban.hanoi.gov.vn/van-ban-quy-pham-phap-luat/ve-quy-dinh-ve-viec-dieu-chinh-thu-tuc-hanh-chinh-linh-vuc-dang-ky-doanh-nghiep-tren-dia-ban-thanh--253672",/12\/2026\/NQ-HĐND/iu],
  saigon:["https://congbao.hochiminhcity.gov.vn/",/Công báo/iu],
  us:["https://www.irs.gov/businesses/small-businesses-self-employed/business-structures",/Business structures/i],
  ca:["https://www.sos.ca.gov/business-programs/business-entities/starting-business/types",/Entity Types/i],
  sf:["https://www.sftreasurer.org/business/register-business",/Register a Business/i],
};
export function references({country,state,city}) {
  const local=region(city),area=region(state),list=[];
  if (nation(country)==="VN") {
    list.push("vn");
    if (["ha noi","hanoi"].includes(local) && ["ha noi","hanoi"].includes(area)) list.push("hanoi");
    if (["ho chi minh","hcm","hcmc","ho chi minh city"].includes(local) &&
        ["ho chi minh","hcm","hcmc","ho chi minh city"].includes(area)) list.push("saigon");
  } else if (nation(country)==="US") {
    list.push("us");
    if (["ca","california"].includes(area)) {
      list.push("ca");
      if (local==="san francisco") list.push("sf");
    }
  }
  return list.map(id=>({id,url:sources[id][0]}));
}
export function validTitle(key,title) { return sources[key][1].test(title); }

export function placeEditor({box,location,t,node,button,request,scope}) {
  const panel=node("details");
  panel.open=!location;
  panel.append(node("summary",t("kenGoal.where")));
  const status=node("label",t("kenGoal.formation")),formation=node("select");
  for (const key of ["unknown","registered","planned"]) {
    const choice=node("option",t("kenGoal."+key));
    choice.value=key;
    formation.append(choice);
  }
  formation.value=location?.formation??"unknown";
  status.append(formation);
  panel.append(status);
  const fields={formation};
  for (const key of ["country","state","city","form","operates"]) {
    const label=node("label",t("kenGoal."+key));
    const input=node("input");
    input.maxLength=90;
    input.value=location?.[key]??"";
    fields[key]=input;
    label.append(input);
    panel.append(label);
  }
  const options=node("datalist"),notice=node("p");
  options.id="companyForms";
  fields.form.setAttribute("list",options.id);
  panel.append(options,notice);
  const place=()=>Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.value.trim()]));
  const save=button(t("kenGoal.savePlace"),()=>request("kenPlace",{...scope,place:place()}),panel);
  const lookup=button(t("kenGoal.lookup"),()=>request("kenPlace",{...scope,place:place(),lookup:true}),panel);
  function update() {
    const values=place();
    const links=references(values);
    options.replaceChildren(...forms(values.country).map(value=>{const x=node("option");x.value=value;return x;}));
    save.disabled=Object.values(values).some(x=>!x);
    lookup.disabled=save.disabled || !links.length;
    notice.textContent=[t("kenGoal.scopeLaw"),...links.map(link=>link.url)].join("\n");
  }
  panel.oninput=update;
  update();
  box.append(panel);
}

export function displayPlace(location,{line,t,box,node}) {
  const {country,state,city,form,operates,evidence}=location;
  line(t("kenGoal.where"),[t("kenGoal."+(location.formation??"unknown")),city,state,country,form].join(" · ")+"\n"+t("kenGoal.operates")+" · "+operates);
  for (const citation of evidence) {
    line(citation.title??t("kenGoal.notChecked"),[citation.url,citation.excerpt,new Date(citation.at).toLocaleString()].filter(Boolean).join("\n"));
  }
  box.append(node("p",t("kenGoal.scopeLaw")));
}
