function present(node,tag,text) {
  const value=node(tag,text);
  value.dir="auto";
  return value;
}

export function marketPanel(data,{node,t,button,request,locale}) {
  const {id,revision,competitors=[],competitorIdeas=[]}=data;
  const box=node("details");
  box.dataset.competitors="";
  const due=competitors.filter(item=>item.due).length;
  box.append(node("summary",t("marketTitle")+" · "+competitors.length+(due?" · "+t("marketDue")+" "+due:"")));
  box.append(node("p",t("marketHelp")));
  const send=(action,fields)=>request(action,{id,revision,...fields});
  function field(key,max,row) {
    const label=node("label",t(key)),input=node("input");
    input.maxLength=max;
    input.dir="auto";
    input.autocomplete="off";
    label.append(input);
    row.append(label);
    return input;
  }
  if (!data.paused && !data.stale) {
    const area=field("marketArea",90,box);
    const previous=data.marketArea??"";
    area.value=previous || (data.location?.operates?.length<=90 ? data.location.operates : "");
    const save=button(t("save"),()=>send("competitorArea",{area:area.value.trim()}),box);
    area.oninput=()=>{save.disabled=previous===area.value.trim() || /[|｜◇]/u.test(area.value);};
    area.oninput();
  } else if (data.marketArea) box.append(present(node,"p",data.marketArea));
  if (!data.paused && !data.stale && competitors.length<12) {
    const name=field("marketName",80,box);
    const add=button(t("marketAdd"),()=>send("competitorAdd",{name:name.value.trim()}),box);
    const key=s=>s.normalize("NFKC").toLowerCase().replace(/\s+/gu," ").trim();
    add.disabled=true;
    name.oninput=()=>{add.disabled=!key(name.value) || competitors.some(x=>key(x.name)===key(name.value));};
    if (competitorIdeas.length) box.append(node("strong",t("marketIdeas")));
    for (const idea of competitorIdeas) {
      const item=node("div");
      item.dataset.kenSection="";
      item.append(present(node,"strong",idea.name),present(node,"p",idea.reason));
      button(t("marketAdd"),()=>send("competitorAdd",{name:idea.name}),item);
      box.append(item);
    }
  }
  for (const entry of competitors) {
    const row=node("details"),title=node("summary");
    title.append(present(node,"bdi",entry.name));
    if (entry.due) title.append(node("span"," · "+t("marketDue")));
    row.append(title);
    for (const observation of entry.observations) {
      const section=node("div");
      section.dataset.kenSection="";
      section.append(node("strong",new Date(observation.at).toLocaleDateString(locale)),
        present(node,"p",observation.note),present(node,"small",observation.source));
      if (observation.area) section.append(present(node,"small",observation.area));
      row.append(section);
    }
    if (!data.paused) {
      const note=field("marketNote",180,row),source=field("source",160,row);
      const save=button(t("marketSave"),()=>send("competitorNote",{entry:entry.id,note:note.value,source:source.value}),row);
      save.disabled=true;
      note.oninput=source.oninput=()=>{save.disabled=!note.value.trim() || !source.value.trim();};
      const confirm=node("details");
      confirm.append(node("summary",t("marketRemove")));
      button(t("marketDelete"),()=>send("competitorRemove",{entry:entry.id,confirm:entry.id}),confirm);
      row.append(confirm);
    }
    box.append(row);
  }
  return box;
}

export function suggestCompetitors({goal,t,button,parent,node,marketArea,competitors=[],update}) {
  const options=[];
  function choice(label,text,container) {
    const control=button(label,()=>{
      if (control.disabled) return;
      goal.value=goal.value.trim() ? goal.value.trim()+"\n"+text : text;
      goal.focus();
      update();
    },container);
    options.push({control,text});
  }
  if (marketArea) choice(t("marketAsk")+" · "+marketArea,t("marketPrompt").replace("◇",()=>marketArea),parent);
  else {
    const ask=button(t("marketAsk"),()=>{
      const panel=parent.querySelector("[data-competitors]");
      if (!panel) return;
      panel.open=true;
      panel.querySelector("input")?.focus();
    },parent);
    ask.title=t("marketArea");
  }
  if (competitors.length) {
    const insert=node("details");
    insert.append(node("summary","+ "+t("marketTitle")));
    for (const {name} of competitors) choice("+ "+name,t("marketTitle")+" · "+name,insert);
    parent.append(insert);
  }
  return ()=>{
    const current=goal.value.trim();
    for (const {control,text} of options) {
      control.disabled=current.split("\n").includes(text) || current.length+text.length+(current?1:0)>goal.maxLength;
    }
  };
}
