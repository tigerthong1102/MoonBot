export function skillPanel({node,t,box,api,scope,brief,button,selected,launch,savePlace,data,skipSkill=false}) {
  const panel=node("details"), title=node("summary",t("kenGoal.skills"));
  const label=node("label",t("kenGoal.keyword")), input=node("input"), results=node("div");
  input.maxLength=48;
  label.append(input);
  panel.append(title,label);
  box.append(panel);
  let sequence=0,timer,disabled=skipSkill;
  const off=node("input"),opt=node("label");
  off.type="checkbox";
  off.checked=disabled;
  opt.append(off,document.createTextNode(t("kenGoal.skipSkill")));
  off.onchange=()=>{disabled=off.checked;};
  function display(skill,term) {
    const row=node("section");
    const details=node("details");
    details.append(node("summary",t("kenGoal.skillExcerpt")),node("pre",skill.excerpt),node("pre","SHA-256 · "+skill.digest));
    row.append(node("strong",skill.name),node("p",skill.source),node("p",skill.license||t("kenGoal.licenseUnknown")),
      node("p",t("kenGoal.skillBenefit")+" "+skill.description),node("p",t("kenGoal.skillLimit")),
      details);
    if(skill.warnings.length) {
      row.append(node("p",t("kenGoal.skillAvoid")+" "+skill.warnings.join(", ")));
    } else {
      row.append(node("p",t(skill.automatic?"kenGoal.activeSkill":skill.license?"kenGoal.skillAdvice":"kenGoal.skillCaution")));
      button(t(skill.automatic?"kenGoal.useSkill":"kenGoal.installSkill"),async()=>{
        const model=selected(),task=brief();
        if(!model || !task || task.length>400 || !box.isConnected) {
          row.append(node("p",t("kenGoal.skillNeedsGoal")));
          return;
        }
        const fields={autoTeam:true,goal:task,model,skill:skill.digest};
        if(skill.automatic) return launch("kenPlan",fields);
        if(!skill.ticket || !term) return;
        box.inert=true;
        try {
          const saved=await (await api("opc",{...scope,action:"kenSkillInstall",ticket:skill.ticket,digest:skill.digest})).json();
          if(!box.isConnected || saved.id!==scope.id || saved.revision!==scope.revision+1) return;
          await launch("kenPlan",{...fields,revision:saved.revision});
        } catch { results.replaceChildren(node("p",t("kenGoal.skillFailed"))); }
        finally { box.inert=false; }
      },row);
    }
    results.append(row);
  }
  async function find(term,share=false) {
    const n=++sequence;
    clearTimeout(timer);
    if(!term.trim() || term.length>400) return;
    results.replaceChildren(node("p",t("kenGoal.searchingSkills")));
    try {
      const items=await (await api("opc",{...scope,action:share?"kenSkillSearch":"kenSkillFind",term,share})).json();
      if(sequence!==n || !box.isConnected) return;
      results.replaceChildren();
      title.textContent=t("kenGoal.skills")+" · "+(items[0]?.name??t("kenGoal.noSkill"));
      if(!items.length) results.append(node("p",t("kenGoal.noSkill")));
      for(const item of items) display(item,term);
    } catch { if(n===sequence) results.replaceChildren(node("p",t("kenGoal.skillFailed"))); }
  }
  button(t("kenGoal.findLocal"),()=>find(input.value.trim()||brief()),panel);
  panel.append(node("p",t("kenGoal.skillPrivacy")));
  const online=button(t("kenGoal.findOnline"),()=>find(input.value.trim(),true),panel);
  online.disabled=true;
  input.oninput=()=>{online.disabled=!/^[\p{L}\p{N}][\p{L}\p{N} -]{2,47}$/u.test(input.value.trim());};
  panel.append(opt,results);
  for(const skill of data.skills??[]) button(t("kenGoal.removeSkill")+" "+skill.name,
    ()=>savePlace("kenSkillRemove",{...scope,digest:skill.digest}),panel);
  let previous;
  function refresh(task) {
    if(task===previous)return;
    previous=task;
    clearTimeout(timer);
    sequence++;
    results.replaceChildren();
    title.textContent=t("kenGoal.skills");
    timer=setTimeout(()=>{if(box.isConnected) void find(brief());},350);
  }
  return {refresh,preference:()=>disabled?{skill:null}:{}};
}
