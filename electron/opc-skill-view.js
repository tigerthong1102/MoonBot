export function skillPanel({node,t,box,api,scope,brief,button,selected,launch,savePlace,data,request,skipSkill=false}) {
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
  const libraryStatus=node("div"),onlineStatus=node("div");
  for (const status of [libraryStatus,onlineStatus]) status.setAttribute("role","status");
  let reopen=false,keyword;
  function clearSearch() {
    clearTimeout(timer);
    sequence++;
    keyword=undefined;
    results.replaceChildren();
    libraryStatus.replaceChildren();
    onlineStatus.replaceChildren();
    title.textContent=t("kenGoal.skills");
  }
  function failed(share,expired,restoreFocus) {
    const losingFocus=expired && (document.activeElement===local || document.activeElement===online);
    clearSearch();
    const feedback=share?onlineStatus:libraryStatus;
    if (expired) {
      reopen=true;
      local.disabled=online.disabled=true;
      feedback.tabIndex=-1;
    }
    feedback.textContent=t(expired?"kenGoal.skillReopen":"kenGoal.skillFailed");
    if (panel.open && (losingFocus || (restoreFocus && document.activeElement===document.body))) {
      const target=expired?feedback:share?online:local;
      target.focus({preventScroll:true});
      target.scrollIntoView?.({block:"center",inline:"nearest"});
      feedback.scrollIntoView?.({block:"nearest",inline:"nearest"});
    }
  }
  function display(skill,term,share) {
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
      const install=button(t(skill.automatic?"kenGoal.useSkill":"kenGoal.installSkill"),async()=>{
        if (!install.isConnected || box.inert || box.closest("[hidden],[inert]")) return;
        const model=selected(),task=brief();
        if(!model || !task || task.length>400 || !box.isConnected) {
          row.append(node("p",t("kenGoal.skillNeedsGoal")));
          return;
        }
        const fields={autoTeam:true,goal:task,model,skill:skill.digest};
        if(skill.automatic) return launch("kenPlan",fields);
        if(!skill.ticket || !term) return;
        const restoreFocus=document.activeElement===install;
        let failure;
        box.inert=true;
        try {
          // Share the company's request lock. A concurrent export or destructive
          // action must not take over between installing the skill and planning.
          let saved;
          await request("kenSkillInstall",{...scope,ticket:skill.ticket,digest:skill.digest},result=>{ saved=result; });
          if(!box.isConnected || box.closest("details#opc")?.open===false) return;
          if(!saved || saved.id!==scope.id || saved.revision!==scope.revision+1) {
            failure="unverified";
            return;
          }
          await launch("kenPlan",{...fields,revision:saved.revision});
        } catch (error) { failure=error?.code || "unverified"; }
        finally {
          box.inert=false;
          if (failure && box.isConnected && box.closest("details#opc")?.open!==false)
            failed(share,failure==="opc_stale",restoreFocus);
        }
      },row);
    }
    results.append(row);
  }
  async function find(term,share=false,fromKeyword=share) {
    if(reopen || !term.trim() || term.length>400) return;
    clearSearch();
    const n=sequence;
    if (fromKeyword) keyword=term;
    results.replaceChildren(node("p",t("kenGoal.searchingSkills")));
    try {
      const items=await (await api("opc",{...scope,action:share?"kenSkillSearch":"kenSkillFind",term,share})).json();
      if(sequence!==n || !box.isConnected) return;
      results.replaceChildren();
      title.textContent=t("kenGoal.skills")+" · "+(items[0]?.name??t("kenGoal.noSkill"));
      if(!items.length) results.append(node("p",t("kenGoal.noSkill")));
      for(const item of items) display(item,term,share);
    } catch (error) {
      if(n===sequence && box.isConnected) failed(share,error?.code==="opc_stale" || error?.code==="opc_changed",false);
    }
  }
  const local=button(t("kenGoal.findLocal"),()=>{
    const term=input.value.trim();
    return find(term||brief(),false,!!term);
  },panel);
  panel.append(libraryStatus,node("p",t("kenGoal.skillPrivacy")));
  const online=button(t("kenGoal.findOnline"),()=>find(input.value.trim(),true),panel);
  online.disabled=true;
  input.oninput=()=>{
    if (keyword!==undefined && input.value.trim()!==keyword) clearSearch();
    online.disabled=reopen || !/^[\p{L}\p{N}][\p{L}\p{N} -]{2,47}$/u.test(input.value.trim());
  };
  panel.append(onlineStatus,opt,results);
  for(const skill of data.skills??[]) button(t("kenGoal.removeSkill")+" "+skill.name,
    ()=>savePlace("kenSkillRemove",{...scope,digest:skill.digest}),panel);
  let previous;
  function refresh(task) {
    if(reopen || task===previous)return;
    previous=task;
    clearSearch();
    timer=setTimeout(()=>{if(box.isConnected) void find(brief());},350);
  }
  return {refresh,preference:()=>disabled?{skill:null}:{}};
}
