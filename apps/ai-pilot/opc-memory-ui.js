import {companySuffixes} from "./opc-copy.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const chunk=12288;
const mime={pdf:"application/pdf",jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",
  txt:"text/plain",md:"text/markdown",markdown:"text/markdown"};
const fileType=file=>mime[file.name.split(".").at(-1).toLowerCase()];
const kinds=["note","skill","license","image","file"];

function check(ok) {
  if (!ok) throw Object.assign(Error(),{code:"opc_invalid",status:400});
}

function sameIds(actual,expected) {
  if (!Array.isArray(actual) || actual.length!==expected.length) return false;
  const ids=new Set(actual);
  return ids.size===expected.length && expected.every(id=>ids.has(id));
}

function sameSource(result,item,file) {
  return ["kind","title","location","note","approved"].every(key=>result[key]===item[key]) &&
    sameIds(result.companyIds,item.companyIds) && sameIds(result.workIds,item.workIds) &&
    (file ? ["name","type","size"].every(key=>result.file?.[key]===file[key]) : result.file===undefined);
}

function savedSource(result,item,file,items) {
  return result && result.revision===item.revision+1 && (item.key ? result.key===item.key :
    typeof result.key==="string" && uuid.test(result.key) && !items.some(row=>row.key===result.key)) &&
    sameSource(result,item,file);
}

export async function memoryPages(send,id,action="memoryList") {
  const items=[],keys=new Set(),cursors=new Set();
  let first,cursor;
  for (;;) {
    const {items:rows,next,version,...metadata}=await send({action,id,...cursor});
    check(metadata.id===id && Array.isArray(rows));
    first ??= metadata;
    check(JSON.stringify(metadata)===JSON.stringify(first));
    check(rows.length || (!cursor && next===undefined));
    for (const row of rows) {
      check(typeof row?.key==="string" && row.key && !keys.has(row.key));
      keys.add(row.key);
      items.push(row);
    }
    if (next===undefined) {
      check(version===undefined);
      return {...first,items};
    }
    check([next,version].every(value=>typeof value==="string" && value.trim() && new TextEncoder().encode(value).length<=256));
    check(!cursors.has(next) && cursors.size<127 && (!cursor || version===cursor.version));
    cursors.add(next);
    cursor={after:next,version};
  }
}

const batch=7;
async function attach(send,id,file,upload) {
  const type=fileType(file);
  check(typeof type==="string" && file.name.length<=160 && file.size>0 && file.size<=4194304);
  for (let start=0;start<file.size;start+=chunk*batch) {
    const part=start/chunk;
    const bytes=new Uint8Array(await file.slice(start,start+chunk*batch).arrayBuffer());
    const count=Math.ceil(bytes.length/chunk);
    let data="";
    for (let i=0;i<bytes.length;i+=chunk) data+=btoa(String.fromCharCode(...bytes.subarray(i,i+chunk)));
    const ack=await send({action:"memoryPart",id,upload,part,data,...(count>1?{count}:{})});
    check(ack.id===id && ack.upload===upload && ack.part===part && (ack.count??1)===count);
  }
  return {upload,file:{name:file.name,size:file.size,type}};
}

async function download(send,id,{file,key,revision},action="memoryFile") {
  check(file.size>0 && file.size<=4194304);
  const bytes=new Uint8Array(file.size);
  for (let start=0;start<file.size;start+=chunk*batch) {
    const part=start/chunk,count=Math.min(batch,Math.ceil((file.size-start)/chunk));
    const result=await send({action,id,key,revision,part,...(count>1?{count}:{})});
    check(result.id===id && result.key===key && result.revision===revision && result.part===part && (result.count??1)===count);
    const raw=atob(result.data);
    check(raw.length===Math.min(chunk*batch,file.size-start));
    for (let i=0;i<raw.length;i++) bytes[start+i]=raw.charCodeAt(i);
  }
  return new Blob([bytes],{type:"application/octet-stream"});
}

function saveFile(name,blob) {
  const link=document.createElement("a");
  link.download=name;
  link.href=URL.createObjectURL(blob);
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}

export function privateExport({id,content,node,t,button,request,back}) {
  const open=button("exportPrivate",()=>{
    const cancel=button("cancel",back);
    const downloadPrivate=()=>request("privateExport",send=>memoryPages(send,id,"privateExport"),result=>{
      check(result.id===id && Array.isArray(result.items));
      const attachments=result.items.filter(item=>item.file);
      content.replaceChildren(button("memoryBack",back),node("h3",open.textContent),
        button("exportPrivate",()=>saveFile("startupbot-company-private.json",new Blob([JSON.stringify(result,null,2)],{type:"application/json"}))));
      for (const item of attachments) {
        const original=button("memoryDownload",()=>request("privateExport",send=>download(send,id,item,"privateExport"),
          blob=>saveFile(item.file.name,blob)));
        original.append(document.createTextNode(" · "+item.title+" · "+item.file.name));
        content.append(original);
      }
      content.querySelector("button").focus();
    });
    content.replaceChildren(node("p",open.textContent),cancel,button("memoryDownload",downloadPrivate));
    cancel.focus();
  });
  open.textContent=t("exportPrivate")+" · "+t("registration")+" + "+t("memoryLibrary");
  return open;
}

export function memoryLibrary({id,content,node,t,button,request,guardEditor,picker,back,pdfText}) {
  const open=()=>request("memoryList",send=>memoryPages(send,id),show);
  function show({companies,items,id:company}) {
    check(id===company && companies.some(row=>row.id===id));
    const suffixes=companySuffixes(companies);
    const sourceSuffixes=companySuffixes(items.map(item=>({id:item.key,name:item.title})));
    const sourceTitle=item=>sourceSuffixes.has(item.key) ? item.title+" · "+sourceSuffixes.get(item.key) : item.title;
    const names=new Map(companies.map(c=>[c.id,c.name+(suffixes.has(c.id) ? " · "+suffixes.get(c.id) : "")]));
    const enabled=new Set(companies.filter(c=>!c.paused).map(c=>c.id));
    const labels=new Map(companies.flatMap(c=>c.work.map(w=>{
      const duplicate=c.work.some(other=>w.id!==other.id && w.title===other.title);
      const prefix=w.id.startsWith("goal:") ? t("goalField") : t("memoryWork");
      const title=duplicate ? prefix+" · "+w.title : w.title;
      return [w.id,{name:names.get(c.id),title}];
    })));
    const library=node("section");
    library.dataset.memoryLibrary="";
    const header=()=>node("h3",t("memoryLibrary")+" · "+names.get(id));
    library.append(button("memoryBack",back),header());
    if (enabled.has(id)) library.append(button("memoryAdd",()=>edit()));
    else library.append(node("p",t("paused")));
    for (const item of items) {
      const row=node("details"),summary=node("summary",sourceTitle(item));
      const linkedNames=item.companyIds.map(key=>names.get(key)).join(" · ");
      row.append(summary,node("p",t("memory_"+item.kind)+" · "+t(item.approved?"memoryApproved":"memoryPrivate")),
        node("p",linkedNames));
      if (!item.workIds.length) row.append(node("p",t("memoryAllWork")));
      for (const key of item.workIds) {
        const label=labels.get(key);
        row.append(node("p",label ? (item.companyIds.length>1 ? label.name+" · " : "")+label.title : t("memoryMissing")));
      }
      if (item.location) row.append(node("p",item.location));
      if (item.note) row.append(node("p",item.note));
      if (item.file) {
        const file=button("memoryDownload",()=>request("memoryFile",send=>download(send,id,item),blob=>saveFile(item.file.name,blob)));
        file.append(document.createTextNode(" · "+item.file.name));
        row.append(file);
      }
      if (item.companyIds.every(key=>enabled.has(key))) {
        const remove=button("memoryRemove",()=>{
          const confirm=node("div");
          confirm.append(node("p",t("memoryConfirm")+" "+sourceTitle(item)),node("p",linkedNames),
            button("cancel",()=>{confirm.replaceWith(remove);remove.focus();}),
            button("memoryRemove",()=>request("memoryDelete",async (send,confirmWrite)=>{
              const receipt=await send({action:"memoryDelete",id,key:item.key,revision:item.revision});
              check(receipt.id===id && receipt.key===item.key && receipt.deleted===true);
              confirmWrite();
              row.remove();
              return memoryPages(send,id);
            },show)));
          remove.replaceWith(confirm);
          confirm.querySelector("button").focus();
        });
        row.append(button("edit",()=>edit(item)),remove);
      }
      library.append(row);
    }
    content.replaceChildren(library);

    function edit(prior) {
      const form=node("form");
      form.autocomplete="off";
      form.spellcheck=false;
      form.dataset.memoryEditor="";
      form.append(header());
      if (prior && sourceSuffixes.has(prior.key)) form.append(node("p",sourceTitle(prior)));
      let dirty=false, extracting=false;
      const leave=guardEditor(form,()=>dirty);
      function field(key,tag="input",limit) {
        const label=node("label",t("memory_"+key)),control=node(tag);
        control.name=key;
        if (limit) control.maxLength=limit;
        if (key!=="file") control.value=prior?.[key] ?? "";
        label.append(control);
        form.append(label);
        return control;
      }
      const kindOptions=kinds.map(value=>({value,label:t("memory_"+value)}));
      const kindLabel=node("label",t("memory_kind"));
      const kind=picker(t("memory_kind"),kindOptions,prior?.kind ?? "note");
      (kind.querySelector("select") ?? kind).name="kind";
      kindLabel.append(kind);
      form.append(kindLabel);
      const title=field("title","input",120);
      title.required=true;
      const file=field("file");
      file.type="file";
      const pick=node("span");
      const initialFile=prior?.file?.name || t("chooseFile");
      pick.dataset.memoryFile=initialFile;
      file.setAttribute("aria-label",t("chooseFile"));
      if (prior?.file) file.setAttribute("aria-description",initialFile);
      file.replaceWith(pick);
      pick.append(file);
      form.append(node("small",t("memoryUpload")));
      file.accept=Object.keys(mime).map(ext=>"."+ext).join(",");
      const location=field("location","input",180);
      const note=field("noteText","textarea",3000);
      const originalNote=prior?.note ?? "";
      const displayedNote=originalNote.replace(/\r\n?/g,"\n");
      note.value=displayedNote;
      note.rows=4;
      function group(key) {
        const section=node("fieldset");
        section.append(node("legend",t(key)));
        form.append(section);
        return section;
      }
      const selection=group("memoryCompanies"),work=group("memoryWork");
      const approved=field("approved");
      approved.type="checkbox";
      approved.parentElement.prepend(approved);
      approved.checked=prior?.approved ?? false;
      form.append(node("small",t("memoryExplain")));
      const validation=node("small");
      validation.setAttribute("role","status");
      validation.hidden=true;
      work.after(validation);
      const scopeChanged=()=>{
        validation.textContent="";
        validation.hidden=true;
        approved.checked=false;
      };
      const originalCompanies=prior?.companyIds ?? [id],originalWork=prior?.workIds ?? [];
      const picked=new Set(originalCompanies);
      const selected=new Set(originalWork);
      let allWork=!selected.size;
      const sameScope=()=>allWork===!selected.size &&
        originalCompanies.length===picked.size && originalCompanies.every(key=>picked.has(key)) &&
        originalWork.length===selected.size && originalWork.every(key=>selected.has(key));
      const toggle=(section,label,key,set,locked,after)=>{
        const control=node("input");
        control.type="checkbox";
        control.value=key;
        control.checked=set.has(key);
        control.disabled=locked;
        control.onchange=()=>{
          scopeChanged();
          if (control.checked) set.add(key);
          else set.delete(key);
          after?.();
        };
        const entry=node("label",label);
        entry.prepend(control);
        section.append(entry);
      };
      function refresh() {
        work.replaceChildren(node("legend",t("memoryWork")));
        const all=node("input");
        all.type="checkbox";
        all.name="allWork";
        all.checked=allWork;
        const label=node("label",t("memoryAllWork"));
        label.prepend(all);
        work.append(label);
        all.onchange=()=>{
          scopeChanged();
          allWork=all.checked;
          if (allWork) selected.clear();
          for (const box of work.querySelectorAll("input:not([name=allWork])")) box.checked=selected.has(box.value);
        };
        const scoped=()=>{ all.checked=allWork=false; };
        for (const c of companies) if (picked.has(c.id)) {
          for (const w of c.work) toggle(work,(picked.size>1 ? names.get(c.id)+" · " : "")+labels.get(w.id).title,w.id,selected,false,scoped);
        }
        for (const key of selected) if (!labels.has(key)) toggle(work,t("memoryMissing"),key,selected,false,scoped);
      }
      for (const c of companies) if (enabled.has(c.id)) {
        toggle(selection,names.get(c.id),c.id,picked,c.id===id,()=>{
          if (!picked.has(c.id)) for (const w of c.work) selected.delete(w.id);
          refresh();
        });
      }
      refresh();
      const message=node("p");
      message.setAttribute("role","status");
      const save=button("memorySave",null);
      save.classList.add("ui-button-primary");
      const saveLocked=()=>form.hasAttribute("data-committed") || form.hasAttribute("data-save-uncertain");
      save.type="submit";
      form.append(message,button("cancel",()=>leave(open)),save);
      let generatedTitle,generatedNote,kindBeforeFile;
      const generated=(field,text)=>text!==undefined && field.value.trim()===text.trim();
      function setKind(value) {
        if (kind.update) kind.update(kindOptions,value);
        else kind.value=value;
      }
      form.oninput=event=>{
        dirty=true;
        if ([note,location,file].includes(event.target) || kind.contains(event.target)) approved.checked=false;
      };
      form.onchange=event=>{
        dirty=true;
        if (kind.contains(event.target)) kindBeforeFile=undefined;
      };
      const undoFile=button("undoFile",()=>{
        if (extracting || saveLocked() || !form.isConnected) return;
        file.value="";
        resetSelection();
        dirty=!sameScope() || kind.value!==(prior?.kind ?? "note") || title.value!==(prior?.title ?? "") ||
          location.value!==(prior?.location ?? "") || note.value!==displayedNote || approved.checked!==(prior?.approved ?? false);
        file.focus();
      });
      undoFile.dataset.memoryUndoFile="";
      function resetSelection() {
        undoFile.remove();
        pick.dataset.memoryFile=initialFile;
        if (prior?.file) file.setAttribute("aria-description",initialFile);
        approved.checked=false;
        dirty=true;
        if (generated(title,generatedTitle)) title.value="";
        if (generated(note,generatedNote)) note.value="";
        if (kindBeforeFile!==undefined) setKind(kindBeforeFile);
        generatedTitle=generatedNote=kindBeforeFile=undefined;
        message.textContent="";
      }
      file.onchange=async()=>{
        if (extracting) return;
        const source=file.files[0];
        resetSelection();
        if (!source) return;
        const type=fileType(source);
        if (typeof type!=="string" || !source.size || source.size>4194304) {
          file.value="";
          message.textContent=t("memoryUpload");
          return;
        }
        pick.dataset.memoryFile=source.name;
        file.removeAttribute("aria-description");
        undoFile.disabled=saveLocked();
        undoFile.setAttribute("aria-label",undoFile.textContent+" · "+source.name);
        pick.parentElement.after(undoFile);
        if (!title.value) {
          title.value=source.name.slice(0,120).replace(/[\ud800-\udbff]$/,"");
          generatedTitle=title.value;
        }
        const image=type.startsWith("image/");
        if (kind.value==="note" || (kind.value==="image" && !image)) {
          kindBeforeFile=kind.value;
          setKind(image?"image":"file");
        }
        if (note.value || (!type.startsWith("text/") && !(pdfText && type==="application/pdf"))) return;
        extracting=true;
        file.disabled=save.disabled=undoFile.disabled=true;
        message.textContent=t("loading");
        try {
          const bytes=await source.arrayBuffer();
          const raw=type==="application/pdf" ? (await pdfText(bytes)).text : new TextDecoder("utf-8",{fatal:true}).decode(bytes);
          message.textContent="";
          if (!form.isConnected || file.files[0]!==source || note.value) return;
          note.value=raw.replaceAll("\f","\n").trim().slice(0,3000).replace(/[\ud800-\udbff]$/,"");
          generatedNote=note.value;
          approved.checked=false;
          message.textContent=raw.length>3000 ? t("memoryExcerpt") : "";
        } catch { message.textContent=t("memoryManual"); }
        finally {
          extracting=false;
          file.disabled=false;
          save.disabled=undoFile.disabled=saveLocked();
        }
      };
      function showConflict() {
        const draft=node("section");
        draft.dataset.memoryDraft="";
        draft.append(node("p",t("opc_changed")));
        const fields=[
          [title,prior?.title,generatedTitle],
          [note,displayedNote,generatedNote],
          [location,prior?.location],
        ].filter(([field,before,text])=>!generated(field,text) && field.value.trim()!==(before ?? "").trim());
        if (fields.length) draft.append(node("h3",t("registrationDraft")+" · "+t("memoryPrivate")));
        for (const [field] of fields) {
          const value=node("pre",field.value.trim() ? field.value : "—");
          value.dir="auto";
          draft.append(node("strong",t("memory_"+field.name)),value);
        }
        const exit=guardEditor(draft,()=>fields.length>0);
        draft.append(button("memoryLibrary",()=>exit(open)));
        content.replaceChildren(draft);
      }
      function recover(item,source,rejected) {
        // File metadata alone cannot confirm which bytes were stored.
        if (source && !rejected) return;
        dirty=true;
        const controls=[...form.querySelectorAll('input[type=checkbox],input[type=file],select')].filter(control=>!control.disabled);
        const lock=value=>{
          for (const control of controls) control.disabled=value;
          for (const control of [title,note,location]) control.readOnly=value;
        };
        lock(true);
        kind.lock?.();
        const previousKeys=new Set(items.map(row=>row.key));
        const verify=()=>form.parentNode===content && request("memoryList",send=>memoryPages(send,id),fresh=>{
          check(fresh.companies.some(company=>company.id===id));
          const active=new Set(fresh.companies.filter(company=>!company.paused).map(company=>company.id));
          const writable=[...originalCompanies,...item.companyIds].every(key=>active.has(key));
          const candidates=prior ? fresh.items.filter(row=>row.key===prior.key) :
            fresh.items.filter(row=>!previousKeys.has(row.key));
          if (writable && !rejected && candidates.length===1 && savedSource(candidates[0],item,prior?.file,items))
            return show(fresh);
          const unchanged=prior ? candidates[0]?.revision===prior.revision && sameSource(candidates[0],prior,prior.file)
            : !candidates.length;
          if (!writable || !unchanged || JSON.stringify(companies)!==JSON.stringify(fresh.companies))
            return showConflict();
          delete form.dataset.saveUncertain;
          delete form.dataset.committed;
          lock(false);
          if (kind.update) setKind(item.kind);
          save.disabled=undoFile.disabled=false;
        },verify);
        return verify;
      }
      form.onsubmit=event=>{
        event.preventDefault();
        if (extracting || save.disabled || saveLocked() || form.parentNode!==content) return;
        const source=file.files[0];
        const editedNote=note.value.trim();
        const item={key:prior?.key ?? "",revision:prior?.revision ?? 0,kind:kind.value,title:title.value.trim(),
          location:location.value.trim(),note:editedNote===displayedNote ? originalNote : editedNote,
          approved:approved.checked,companyIds:[...picked],workIds:[...selected]};
        const unchanged=prior && !source && sameScope() &&
          ["kind","title","note","location"].every(key=>item[key]===prior[key]);
        if (unchanged && item.approved===prior.approved) {
          dirty=false;
          return void open();
        }
        const withdrawing=unchanged && prior.approved && !item.approved;
        if (!withdrawing && !allWork && (item.workIds.some(key=>!labels.has(key)) ||
          companies.some(c=>picked.has(c.id) && !c.work.some(w=>selected.has(w.id))))) {
          validation.hidden=false;
          validation.textContent=t("memoryWorkHelp");
          return;
        }
        const type=source ? fileType(source) : prior?.file?.type;
        if (item.kind==="image" && !type?.startsWith("image/")) {
          message.textContent=t("memory_image")+" · JPEG, PNG, WebP";
          return;
        }
        if (item.kind==="file" && !type) {
          message.textContent=t("memoryUpload");
          return;
        }
        if ((!item.note && !item.location && (item.approved || !(source || prior?.file))) || !item.title) {
          message.textContent=t("memoryManual");
          return;
        }
        void request("memorySave",async (send,confirmWrite)=>{
          const upload=source && crypto.randomUUID();
          let result,attachment;
          try {
            attachment=source ? await attach(send,id,source,upload) : {};
            result=await send({action:"memorySave",id,item,...attachment});
          } catch (error) {
            if (upload) await send({action:"memoryPart",id,upload,discard:true}).catch(()=>{});
            throw error;
          }
          form.dataset.committed="";
          undoFile.disabled=true;
          save.disabled=true;
          check(savedSource(result,item,attachment.file ?? prior?.file,items));
          confirmWrite();
          if (form.parentNode===content) content.replaceChildren();
          return memoryPages(send,id);
        },show,rejected=>recover(item,source,rejected));
      };
      content.replaceChildren(form);
      title.focus();
    }
  }
  return open;
}
