import {draftTitle,founderToday,revealDraftSection} from "./opc-today.js";
import {businessTypes,readyFor,isCompanyDraft,roleFor,workKinds} from "./opc-roles.js";
import {runPlan,workControls} from "./opc-plan.js";
import { reconcileCash } from "./opc-cash.js";
import { companyText } from "./opc-copy.js";

export function installCompany({el,api,owner,locale,languageNames,companySelect,localOnly=false,privateProfile=false,goalView,goalText,localModelPicker,reading}) {
  const panel = el("opc"), content = el("opcContent"), notice = el("opcStatus");
  const copy = companyText(locale);
  const label = key => (localOnly && goalText?.(locale,"kenGoal.company."+key)) || copy(key);
  const t = key => (localOnly && goalText?.(locale,key)) || (privateProfile && label(key+"Private")) || (localOnly && label(key+"Local")) || label(key);
  el("opcTitle").textContent = t("title");
  let generation = 0, access, pending = false;
  function reset(mode) {
    if (access === mode && mode) return;
    generation++;
    pending = false;
    access = mode;
    content.inert = false;
    panel.open = false;
    panel.hidden = !mode;
    content.replaceChildren();
    notice.replaceChildren();
  }
  const node = (tag,text) => {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    return element;
  };
  function reference(label,value) {
    if (!localOnly || !reading) return node("p",label+" · "+value);
    const field=node("div");
    field.dataset.kenSection="";
    field.append(node("strong",label),node("p",value));
    return field;
  }
  function button(key,run) {
    const control = node("button",t(key));
    control.type = "button";
    control.className = "ui-button";
    control.onclick = run;
    return control;
  }
  function editButton(run) {
    const control=button("edit",run);
    control.title=t("edit");
    control.setAttribute("aria-label",control.title);
    const label=node("span",control.title);
    label.hidden=true;
    const svg="http://www.w3.org/2000/svg";
    const icon=document.createElementNS(svg,"svg");
    icon.setAttribute("width","16");
    icon.setAttribute("height","16");
    icon.setAttribute("viewBox","0 0 24 24");
    icon.setAttribute("aria-hidden","true");
    const path=document.createElementNS(svg,"path");
    path.setAttribute("d","M4 16L17 3L21 7L8 20L3 21Z M14 6L18 10");
    path.setAttribute("stroke","currentColor");
    path.setAttribute("stroke-width","2");
    path.setAttribute("fill","none");
    icon.append(path);
    control.replaceChildren(label,icon);
    return control;
  }
  async function confirmChange(body) {
    // A timeout says nothing about whether the server already committed.
    const controller=new AbortController();
    let timer;
    try {
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>{
          reject(new Error("Unconfirmed change"));
          controller.abort();
        },15000);
      });
      const read=async()=> (await api("opc",body,controller.signal)).json();
      return await Promise.race([read(),deadline]);
    } finally {
      clearTimeout(timer);
    }
  }
  async function request(action,fields={},render=show) {
    if (pending || !access || !owner()) return;
    pending = true;
    const version = ++generation, account = owner();
    content.inert = true;
    notice.textContent = t("loading");
    try {
      const body={action,...fields};
      const data=action==="delete" || action==="revoke"
        ? await confirmChange(body) : await (await api("opc",body)).json();
      if (version !== generation || account !== owner()) return;
      notice.replaceChildren();
      render(data);
      panel.scrollTop = 0;
    } catch (error) {
      if (version !== generation || account !== owner()) return;
      if (action==="kenSkillInstall") {
        notice.replaceChildren();
        throw error;
      }
      if (action==="delete" || action==="revoke") {
        notice.textContent=t("changeUnconfirmed");
        if (error?.code==="opc_stale") notice.append(" "+t("opc_stale"));
        return;
      }
      notice.textContent = t(error?.code) || t("error");
      notice.append(button("retry",error?.code === "opc_stale" ? ()=>request("read",{id:fields.id}) : list));
      panel.scrollTop = 0;
    } finally {
      if (version === generation) { pending = false; content.inert = false; }
    }
  }
  async function start(data) {
    if (!panel.open) return;
    const version = ++generation, account = owner(), id = data.id;
    const current = () => panel.open && version===generation && owner()===account && access==="pilot";
    pending = false;
    content.inert = false;
    const progress = node("p");
    progress.setAttribute("role","status");
    content.replaceChildren(node("h3",data.profile.name),progress,node("p",t("workCost")),
      button("cancelWork",()=>request("cancelPlan",{id,plan:data.plan.id})));
    try {
      await runPlan(data,{
        current,device:globalThis.navigator,
        step:async body=>(await api("opc",body,AbortSignal.timeout(15000))).json(),
        progress:done=>{progress.textContent=t("prepared")+" · "+done+"/"+data.plan.kinds.length;},
      });
      if (current()) await request("read",{id});
    } catch (error) {
      if (!current()) return;
      progress.textContent = t(error.code) || t("error");
      content.append(button("retry",()=>request("read",{id})));
    }
  }
  function list() {
    return request("list",{},({companies,version}) => {
      content.replaceChildren();
      for (const company of companies) {
        const item = button("edit",()=>request(access === "pilot" ? "visit" : "read",{id:company.id}));
        item.textContent = company.name;
        content.append(item);
      }
      if (access !== "pilot") content.append(node("p",t("limited")));
      else content.append(button("add",()=>edit({version},{})));
    });
  }
  function roles() {
    const box=node("details");
    box.append(node("summary",t("roles")));
    for (const kind of workKinds) {
      const {role,fields}=roleFor(kind);
      const names=fields.map(key=>t(({goal:"goalField",consent:"consentField",cash:"cashField"})[key] ?? key));
      box.append(node("strong",t(role)+" · "+t(kind)),node("p",names.join(", ")));
    }
    return box;
  }
  function edit(scope,profile,original=profile) {
    const form = node("form"), optional = node("details");
    form.dataset.setup = "true";
    form.autocomplete = "off";
    optional.append(node("summary",t("more")));
    const inputs = {};
    function field(key,max,choices) {
      const label = node("label",t(key));
      const input = node(choices ? "select" : "input");
      if (choices) {
        for (const choice of choices) {
          const option = node("option",t(choice));
          option.value = choice;
          input.append(option);
        }
      } else if (key === "consent") {
        input.type = "checkbox";
        input.checked = profile.consent === true;
      } else if (key === "deadline") input.type = "date";
      else input.maxLength = max;
      if (key !== "consent" && profile[key]) input.value = profile[key];
      input.required = Boolean(max || choices) && !["priority","customer","question","blocker","quote","brand","performance","cashSource"].includes(key);
      inputs[key] = input;
      label.append(input);
      (input.required ? form : optional).append(label);
    }
    field("name",100);
    field("stage",0,["existing","new"]);
    field("template",0,businessTypes);
    field("businessLabel",100);
    const business = inputs.businessLabel;
    const refreshType = () => {
      const custom = inputs.template.value === "custom";
      business.parentElement.hidden = business.disabled = !custom;
      business.required = custom;
      business.setCustomValidity(custom && !business.value.trim() ? t("businessLabel") : "");
    };
    inputs.template.onchange = business.oninput = refreshType;
    refreshType();
    const languageLabel=goalText?.(locale,"kenGoal.profileLanguage") ?? t("profileLanguage");
    if (languageNames) {
      const options=Object.entries(languageNames).map(([value,label])=>({value,label}));
      const current=profile.locale??locale;
      const label=node("label",languageLabel);
      const picker=companySelect ? companySelect(languageLabel,options,current) : node("select");
      if (!companySelect) {
        for (const {value,label} of options) {
          const option=node("option",label);
          option.value=value;
          picker.append(option);
        }
        picker.value=current;
      }
      picker.dataset.companyLanguage="true";
      label.append(picker);
      form.append(label);
      inputs.locale=picker;
    }
    field("goal",300);
    field("product",300);
    field("audience",200);
    field("source",200);
    for (const [key,max] of Object.entries({priority:300,deadline:0,blocker:300,customer:120,question:500,
      consent:0,quote:200,brand:200,performance:300})) field(key,max);
    const cash = inputs.cash = node("textarea");
    field("cashSource",200);
    cash.rows = 5;
    cash.value = profile.cash ?? "";
    const sheet = node("label",t("sheet"));
    const cashError = node("span");
    cashError.setAttribute("role","alert");
    sheet.append(cash,cashError);
    optional.append(node("p",t("cashHelp")),node("pre","2026-01,VND,100000,130000\n2026-01-02,A1,in,50000\n2026-01-03,A2,ai,20000"),sheet);
    if (privateProfile) {
      const file=node("input");
      file.type="file";
      file.accept=".csv,.tsv";
      const label=node("label",t("kenGoal.importCash"));
      label.append(file);
      optional.append(label);
      file.onchange=async()=>{
        const item=file.files[0];
        if (!item) return;
        const old=cash.value;
        try {
          if (item.size>72000 || !/\.(csv|tsv)$/i.test(item.name)) throw Error();
          const text=await item.text();
          if (file.files[0]!==item || old!==cash.value) return;
          const report=reconcileCash(text,locale);
          if (!report.text) {
            cashError.textContent=t(report.error)+" · "+(report.delta??report.line);
            return;
          }
          cash.value=text;
          inputs.cashSource.value=item.name;
          cashError.textContent=report.text;
        } catch {cashError.textContent=t("opc_cash_invalid");}
      };
    }
    const resetConsent = () => { inputs.consent.checked = false; };
    let priorCustomer = inputs.customer.value.trim();
    inputs.customer.oninput = () => {
      const customer = inputs.customer.value.trim();
      if (customer === priorCustomer) return;
      if (priorCustomer) {
        inputs.question.value = "";
        inputs.quote.value = "";
      }
      priorCustomer = customer;
      resetConsent();
    };
    inputs.question.oninput = resetConsent;
    inputs.source.oninput = resetConsent;
    const submit = button("preview",null);
    submit.type = "submit";
    form.append(optional,submit);
    form.onsubmit = event => {
      event.preventDefault();
      if (Boolean(cash.value)!==Boolean(inputs.cashSource.value.trim())) {
        optional.open = true;
        cashError.textContent = t("cashPair");
        cash.focus();
        return;
      }
      const proposed = {locale:profile.locale ?? locale,version:1,approved:true};
      const preview = node("div");
      for (const [key,input] of Object.entries(inputs)) {
        if (key === "businessLabel" && inputs.template.value !== "custom") continue;
        const value = key === "consent" ? input.checked : key === "cash" ? input.value : input.value.trim();
        if (key === "locale") {
          proposed.locale=value;
          preview.append(node("p",languageLabel+" · "+languageNames[value]));
          continue;
        }
        if (key === "cash" && value) {
          const report = reconcileCash(value,locale);
          if (report.error) {
            cashError.textContent = t(report.error)+" · "+(report.line ?? report.delta);
            optional.open = true;
            cash.focus();
            return;
          }
          preview.append(node("pre",report.text),node("pre",value));
          proposed.cash = value;
          continue;
        }
        proposed[key] = value;
        const display = key === "consent" ? t(value ? "yes":"no") : input.tagName === "SELECT" ? t(value) : value;
        if (display) preview.append(reference(t(key),display));
      }
      preview.append(node("p",t("policy")),roles());
      if (scope.id) preview.append(node("p",t("replace")));
      const reviewedFor = {};
      const save = button("save",()=>request(scope.id ? "replace":"create",
        {...scope,profile:proposed,clearTasks:true,reviewedFor,consentFor:proposed.consent ? proposed.customer : undefined}));
      const repeated = ["question","quote"].filter(key => original.customer && original.customer !== proposed.customer &&
        proposed[key] && proposed[key] === original[key]);
      if (repeated.length) {
        save.disabled = true;
        const label = node("label",t("reviewContact")+" · "+proposed.customer);
        const checked = node("input");
        checked.type = "checkbox";
        checked.onchange = () => {
          save.disabled = !checked.checked;
          for (const key of repeated) reviewedFor[key] = checked.checked ? proposed.customer : undefined;
        };
        label.prepend(checked);
        preview.append(label);
      }
      preview.append(editButton(()=>edit(scope,proposed,original)),save);
      preview.dataset.preview = "true";
      content.replaceChildren(preview);
      panel.scrollTop = 0;
    };
    content.replaceChildren(button("back",list),node("p",t("intro")),form);
  }
  function outcomes(tasks) {
    const section = node("details");
    const count = status => tasks.filter(task=>task.status===status).length;
    const decided = tasks.filter(task=>task.status!=="review");
    const recorded = decided.filter(task=>task.measurement);
    const counts = ["review","accepted","rejected"].map(key=>t(key)+" "+count(key));
    section.append(node("summary",t("outcomes")+" · "+counts.join(" · ")));
    if (decided.length) {
      section.append(node("p",t("measured")+" · "+recorded.length+"/"+decided.length));
      if (recorded.length === decided.length) {
        const saved = recorded.reduce((total,{measurement:m})=>total+(m.manualMinutes ?? 0)-m.spentMinutes,0);
        section.append(node("p",t("estimated")+" · "+saved),node("p",t("sourceTime")));
      } else section.append(node("p",t("incomplete")));
    }
    return section;
  }
  function timing(task,scope) {
    const section = node("details"), form = node("form");
    const prior = task.measurement;
    section.append(node("summary",t("timing")));
    if (prior) section.append(node("p",t("lastTime")+" · "+new Date(prior.updatedAt).toLocaleString(locale)));
    function field(key,type) {
      const label = node("label",t(key)), input = node("input");
      input.type = type;
      if (type === "number") {
        input.min = "0";
        input.max = "1440";
        input.required = true;
        input.value = prior?.[key] ?? "";
      } else input.checked = prior?.[key] ?? false;
      label.append(input);
      form.append(label);
      return input;
    }
    const manual = task.status === "accepted" ? field("manualMinutes","number") : null;
    const spent = field("spentMinutes","number"), corrected = field("corrected","checkbox");
    const save = button("record",null);
    save.type = "submit";
    form.append(save);
    form.onsubmit = event => {
      event.preventDefault();
      request("measure",{...scope,task:task.id,manualMinutes:manual ? manual.valueAsNumber : null,
        spentMinutes:spent.valueAsNumber,corrected:corrected.checked});
    };
    section.append(form);
    return section;
  }
  function show(data,goalDraft) {
    const {id,revision,profile,tasks,paused,history} = data;
    const scope = {id,revision};
    content.replaceChildren(button("back",list),node("h3",profile.name));
    if (!profile.revoked && businessTypes.includes(profile.template)) {
      const value = profile.template === "custom" ? profile.businessLabel : t(profile.template);
      content.append(node("p",t("template")+" · "+value));
    }
    const items=new Map();
    if (profile.revoked) content.append(node("p",t("revoked")));
    else content.append(founderToday(data,{node,button,t,locale,access,items}));
    if (privateProfile && goalView && !profile.revoked) content.append(goalView(data,{node,t,request,locale,api,notice,show,goalDraft}));
    const confirmation = node("details");
    if (!profile.revoked && !paused && access === "pilot" && data.stale) {
      confirmation.append(node("summary",t("opc_stale")));
      for (const key of ["product","audience","brand","performance","priority","deadline","blocker","customer","question","quote"]) {
        if (profile[key]) confirmation.append(reference(t(key),profile[key]));
      }
      if (profile.cash) confirmation.append(node("p",profile.cashSource),node("pre",profile.cash));
      if (data.remaining?.length) confirmation.append(node("p",t("resetPlan")));
      confirmation.append(node("p",t("consent")+" · "+t(profile.consent ? "yes":"no")),
        button("verify",()=>request("verify",{...scope,confirm:id})));
      content.append(confirmation);
    }
    if (tasks.length) content.append(outcomes(tasks));
    if (!profile.revoked && data.pastOutcomes) {
      const past = data.pastOutcomes;
      const summary = node("details");
      summary.append(node("summary",t("archived")+" · "+past.total));
      for (const key of ["accepted","rejected","abandoned"]) summary.append(node("p",t(key)+" · "+past[key]));
      summary.append(node("p",past.savedMinutes===null ? t("incomplete") : t("estimated")+" · "+past.savedMinutes));
      const {modelCalls,providerCostMicros}=past;
      if (Number.isSafeInteger(modelCalls) && modelCalls>=0 && Number.isSafeInteger(providerCostMicros) &&
          providerCostMicros>=0 && (modelCalls>0 || providerCostMicros===0)) {
        const amount=(providerCostMicros/1_000_000).toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:6});
        summary.append(node("p",t("earlierCalls")+" · "+modelCalls+" · "+t("earlierFees")+" · USD "+amount));
      } else summary.append(node("p",t("unknownCosts")));
      if (past.local) summary.append(node("p","Ollama · "+past.local.calls+" × · "+past.local.input+" / "+past.local.output+" tokens · "+past.local.ms+" ms"));
      content.append(summary);
    }
    if (access === "pilot") {
      content.append(editButton(()=>edit(scope,profile)));
      if (!profile.revoked) {
        const change = paused ? "resume" : "pause";
        content.append(button(change,()=>request(change,scope)));
      }
      if (!paused) {
        if (localOnly && localModelPicker && !data.stale && !data.remaining?.length) {
          const kinds=["marketing","sales"].filter(kind=>readyFor(kind,profile) && !tasks.some(task=>task.kind===kind));
          if (kinds.length) {
            const ai=node("details"),field=node("label",t("kenGoal.installedModel"));
            const {select,refresh,status,selected}=localModelPicker({node,t,api});
            field.append(select);
            ai.append(node("summary",t("useLocal")),node("p",t("localConsent")),field,refresh,status);
            const actions=kinds.map(kind=>button(kind+"AI",()=>request("localDraft",
              {...scope,confirm:id,model:selected(),kind})));
            ai.append(...actions);
            ai.oninput=()=>{for (const action of actions) action.disabled=!selected();};
            ai.oninput();
            content.append(ai);
          }
        }
        content.append(node("p",t("policy")),roles());
        for (const kind of ["week","brief","sales","marketing",...(profile.cash ? ["cash"] : [])]) {
          if (!tasks.some(task=>task.kind===kind))
            content.append(button(kind,()=>request("draft",{...scope,kind})));
        }
      }
    } else content.append(node("p",t("limited")));
    if (access!=="pilot" && data.remaining?.length) {
      content.append(button("cancelWork",()=>request("cancelPlan",{id,plan:data.plan.id})));
    } else if (access==="pilot") {
      const controls = workControls(data,{node,button,t,request,start});
      if (controls) content.append(controls);
    }
    if (data.checks?.length) {
      const log=node("details");
      log.append(node("summary",t("nextHosted")+" · "+data.checks.length));
      for (const check of data.checks) log.append(node("p",new Date(check.due).toLocaleString(locale)+" · "+t(check.status==="prepared"?"briefPrepared":check.status)));
      content.append(log);
    }
    if (data.schedule) {
      content.append(button("unschedule",()=>request("unschedule",scope)));
    }
    if ((!data.schedule || data.schedule.inactive) && !paused && access === "pilot") {
      const schedule = node("details");
      const zone = data.schedule?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
      const label = node("label",t("daily")+" · "+zone);
      const time = node("input");
      time.type = "time";
      time.value = data.schedule?.time ?? "08:00";
      label.append(time);
      schedule.append(node("summary",t("daily")),node("p",t("schedulePolicy")),label,
        button("schedule",()=>request("schedule",{...scope,confirm:id,time:time.value,timeZone:zone})));
      if (!localOnly) {
        const frequency=node("select");
        frequency.setAttribute("aria-label",t("hosted"));
        const every=node("option",t("daily"));
        every.value="";
        frequency.append(every);
        for (let day=0;day<7;day++) {
          const option=node("option",new Date(Date.UTC(2023,0,1+day)).toLocaleDateString(locale,{weekday:"long",timeZone:"UTC"}));
          option.value=String(day);
          frequency.append(option);
        }
        if (data.schedule?.weekday != null) frequency.value=String(data.schedule.weekday);
        schedule.append(node("h4",t("hosted")),node("p",t("hostPolicy")),frequency,
          button("enableHosted",()=>request("schedule",{...scope,confirm:id,time:time.value,timeZone:zone,
            hosted:true,afterLogout:true,...(frequency.value ? {weekday:Number(frequency.value)} : {})})));
      }
      content.append(schedule);
    }
    for (const task of tasks) {
      const item = node("details");
      items.set(task,item);
      item.open = task === tasks[0];
      if (!isCompanyDraft(task)) {
        item.append(node("summary",t("unsupportedWork")));
        content.append(item);
        continue;
      }
      const output=localOnly && reading ? reading(node,task.output) : node("pre",task.output);
      if (localOnly && reading) item.dataset.kenDraft="";
      item.append(node("summary",draftTitle(task,tasks,t)+" · "+t(task.status)),output);
      if (task.local) {
        const {model,input,output,ms}=task.local;
        item.append(node("p",t("localGenerated")+" · "+model+" · "+input+" / "+output+" tokens · "+ms+" ms"));
      }
      if (task.ken) {
        if (task.question) item.querySelector("summary").after(node("p",task.question));
        if (task.outcomeFrom) {
          const prior=tasks.find(t=>t.ken && t.id===task.outcomeFrom && t.status==="accepted");
          if (prior?.outcome) output.before(node("strong",t("usedReport")),node("p",prior.outcome));
        }
        if (task.outcome) item.append(node("strong",t("ownerReport")),node("p",task.outcome));
        item.append(node("p","Ken · "+task.model+" · "+t("checkPriority")));
        const cost=task.providerCostMicros;
        if (task.modelCalls===1 && Number.isSafeInteger(cost) && cost>=0) {
          const amount=(cost/1_000_000).toLocaleString(locale,{minimumFractionDigits:2,maximumFractionDigits:6});
          item.append(node("p",t("draftFee")+" · USD "+amount));
        } else item.append(node("p",t("unknownCosts")));
      }
      else {
        const contract=roleFor(task.kind);
        if (task.roleVersion===contract.version && task.role===contract.role)
          item.append(node("p",t(task.role)+" · "+t(contract.approvalCheck)));
      }
      if (task.status === "review" && access === "pilot") {
        if (!data.stale && task.local) {
          const facts=task.kind==="marketing" ? ["source","product","audience","brand"] : ["source","customer","question","product","quote"];
          for (const key of facts) if (profile[key]) item.append(reference(t(key),profile[key]));
          const check=node("input"), label=node("label");
          check.type="checkbox";
          const accept=button("accept",()=>request("accept",{...scope,task:task.id,checkedFacts:check.checked}));
          accept.disabled=true;
          check.onchange=()=>{accept.disabled=!check.checked;};
          label.append(check,document.createTextNode(t("checkedFacts")));
          item.append(label,accept);
        } else if (!data.stale) item.append(button("accept",()=>request("accept",{...scope,task:task.id})));
        else if (paused) item.append(node("p",t("resumeFirst")));
        else item.append(button("opc_stale",()=>revealDraftSection(confirmation)));
        item.append(button("reject",()=>request("reject",{...scope,task:task.id})));
      }
      if (task.status !== "review" && access === "pilot") item.append(timing(task,scope));
      content.append(item);
    }
    if (history.length && access === "pilot") {
      const versions = node("details");
      versions.append(node("summary",t("previous")));
      for (const record of history) {
        if (!record.revoked) {
          const restore = button("edit",()=>edit(scope,{...record,consent:false},profile));
          restore.textContent += " · "+new Date(record.updatedAt).toLocaleString(locale);
          versions.append(restore);
        }
      }
      content.append(versions);
    }
    content.append(button("export",()=>request("read",{id},current=>{
      const link = node("a");
      link.download = "startupbot-company.json";
      link.href = URL.createObjectURL(new Blob([JSON.stringify(current,null,2)],{type:"application/json"}));
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    })));
    for (const action of profile.revoked ? ["delete"] : ["revoke","delete"]) {
      const trigger=button(action,()=>{
        if (pending || trigger.parentNode!==content) return;
        const savedNotice=[...notice.childNodes];
        const editor=node("div");
        editor.hidden=true;
        editor.inert=true;
        const description=node("p",profile.name+" · "+t(action));
        description.id="opcConfirmAction";
        description.dir="auto";
        const cancel=button("cancel",()=>{
          if (pending || editor.parentNode!==content) return;
          notice.replaceChildren(...(confirm.disabled ? [] : savedNotice));
          content.replaceChildren(...editor.childNodes);
          trigger.focus();
        });
        const confirm=button(localOnly ? action : "confirm",async()=>{
          if (pending || confirm.disabled || editor.parentNode!==content) return;
          confirm.disabled=true;
          await request(action,{...scope,confirm:id},action === "delete" ? listAfterDelete : show);
          if (editor.parentNode!==content) return;
          confirm.remove();
          content.prepend(cancel);
          cancel.setAttribute("aria-describedby","opcStatus opcConfirmAction");
          const active=document.activeElement;
          if (!active || active===document.body || active===document.documentElement || content.contains(active)) {
            cancel.focus({preventScroll:true});
            notice.scrollIntoView?.({block:"start"});
          }
        });
        cancel.dataset.opcCancel="";
        for (const control of [cancel,confirm]) control.setAttribute("aria-describedby",description.id);
        notice.replaceChildren();
        editor.append(...content.childNodes);
        content.append(description,cancel,confirm,editor);
        cancel.focus();
      });
      content.append(trigger);
    }
  }
  function listAfterDelete() {
    content.replaceChildren(button("back",list));
  }
  function dismissConfirmation(event) {
    const cancel=content.querySelector("[data-opc-cancel]");
    if (!cancel) return;
    event.preventDefault();
    event.stopPropagation();
    if (!pending) cancel.click();
  }
  panel.onkeydown=event=>{
    if (event.key==="Escape" && !event.isComposing) dismissConfirmation(event);
  };
  el("opcTitle").onclick=dismissConfirmation;
  panel.ontoggle = () => {
    if (content.querySelector("[data-setup],[data-preview]")) return;
    if (panel.open) void list();
    else { generation++; pending = false; content.inert = false; content.replaceChildren(); notice.replaceChildren(); }
  };
  return reset;
}
