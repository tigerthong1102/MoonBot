import labels from "../shared/localization/ken-investment.json" with {type:"json"};

const fields=["market","goal","assets","style","risk"];
const prefix="kenGoal.invest.";
export function regionName(region,locale) {
  if(!/^[A-Z]{2}$/.test(region??"")||region==="ZZ")return "";
  try{return new Intl.DisplayNames([locale],{type:"region",fallback:"none"}).of(region)??"";}
  catch{return "";}
}
// Two languages can share a title. Match each answer against all matching rows.
export function previousAnswers(previous) {
  const lines=previous?.split("\n")??[];
  const index=lines.findLastIndex(line=>Object.values(labels).some(row=>row.title===line));
  const saved={};
  if(index<0)return saved;
  const possible=Object.values(labels).filter(row=>row.title===lines[index]);
  for(const line of lines.slice(index+1)){
    const separator=line.indexOf(" · ");
    if(separator<0)break;
    const name=line.slice(0,separator);
    if(possible.some(row=>row.region===name))continue;
    const key=fields.find(k=>possible.some(row=>row[k]===name));
    if(!key)break;
    saved[key]=line.slice(separator+3);
  }
  return saved;
}

export function investmentPanel(parent,{node,t,locale,previous,draft,onChange}){
  const label=k=>labels[locale]?.[k]??t(prefix+k);
  const region=regionName(new URLSearchParams(globalThis.location?.search).get("region"),locale);
  const toggle=node("input");
  toggle.type="checkbox";
  toggle.dataset.investToggle="";
  toggle.checked=!!draft?.enabled;
  const title=node("label");
  title.append(toggle,document.createTextNode(" "+label("title")));
  const body=node("div");
  body.hidden=!toggle.checked;
  body.append(node("p",label("hint")));
  const inputs={};
  const saved=previousAnswers(previous);
  if(Object.keys(saved).length){
    const reuse=node("button",label("reuse"));
    reuse.className="ui-button";
    reuse.type="button";
    reuse.onclick=()=>{
      for(const k of fields)inputs[k].value=saved[k]??"";
      update();
    };
    body.append(reuse);
  }
  for(const k of fields){
    const field=node("label",label(k)),input=node("input");
    input.type="text";
    input.autocomplete="off";
    input.dir="auto";
    input.value=draft?.answers?.[k]??"";
    input.dataset.invest=k;
    field.append(input);
    body.append(field);
    inputs[k]=input;
  }
  const hint=node("p",region?label("region")+" · "+region:"");
  const count=node("small");
  count.setAttribute("role","status");
  body.append(hint,count);
  const connect=node("details");
  connect.append(node("summary",label("connect")),node("p",label("access")));
  if(typeof globalThis.window?.company?.run==="function"){
    const status=node("p");
    status.setAttribute("role","status");
    for(const [section,name] of [["plugins","Plugins"],["mcp","MCP"],["skills","Skills"]]){
      const button=node("button",name);
      button.type="button";
      button.className="ui-button";
      button.dataset.connection=section;
      button.onclick=async()=>{
        status.textContent="";
        button.disabled=true;
        try {
          // Fixed navigation only. No profile, draft, market or broker data leaves this window.
          const response=await window.company.run({action:"investmentTools",section});
          if(!response?.opened)status.textContent=t("kenGoal.localUnavailable");
        } catch {status.textContent=t("kenGoal.localUnavailable");}
        finally {button.disabled=false;}
      };
      connect.append(button,document.createTextNode(" "));
    }
    connect.append(status);
  }
  body.append(connect);
  parent.append(title,body);
  const snapshot=()=>({enabled:toggle.checked,answers:Object.fromEntries(fields.map(k=>[k,inputs[k].value.trim()]))});
  function update(){
    body.hidden=!toggle.checked;
    hint.hidden=!region||!!inputs.market.value.trim();
    onChange();
  }
  body.oninput=update;
  toggle.onchange=update;
  hint.hidden=!region||!!inputs.market.value.trim();
  return {snapshot,compose(text){
    const base=text.trim();
    if(!toggle.checked)return base;
    const {answers}=snapshot();
    const lines=[base,label("title")].filter(Boolean);
    if(!answers.market&&region)lines.push(label("region")+" · "+region);
    for(const k of fields)if(answers[k])lines.push(label(k)+" · "+answers[k]);
    const message=lines.join("\n");
    count.textContent=message.length+"/400";
    count.style.color=message.length>400?"var(--error, currentColor)":"";
    return message;
  }};
}
