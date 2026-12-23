import reserved from "../../shared/browser-reserved-commands.json" with {type:"json"};
import {fail,json} from "./auth.mjs";

const validName = name => typeof name==="string" && !reserved.includes(name) && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name);
const assigned = (skill,bot) => !skill.botOff.includes(bot.id) &&
  (skill.scope.allBots || skill.scope.bots.includes(bot.id) || skill.scope.departments.includes(bot.section));
const unique = list => [...new Set(list)];
function parseText(text) {
  if (typeof text!=="string" || text.length>32000 || text.includes("\0")) return;
  const doc=text.trim().replace(/\r\n/g,"\n");
  const header=/^---\n([\s\S]+?)\n---\n([\s\S]+)$/.exec(doc);
  if (!header || !header[2].trim()) return;
  const value=key=>header[1].split("\n").find(line=>line.startsWith(key+":"))?.slice(key.length+1).trim().replace(/^["']|["']$/g,"");
  const name=value("name"), description=value("description");
  if (validName(name) && description && description.length<=500) return {name,description,text:doc};
}

// Each account has its own SQLite overlay. Catalog content is immutable and
// does not enter a conversation unless explicitly invoked for an assigned bot.
export function skillsStore({sql,commit,agents,catalog,getGroup,saveGroup,canShare}) {
  const bundled=new Map(catalog.skills.map(entry=>[entry.name,entry]));
  const all=()=>{
    const items=new Map();
    for (const {name,data} of sql("SELECT name,data FROM skill_settings")) items.set(name,JSON.parse(data));
    const list=[...unique([...bundled.keys(),...items.keys()])];
    return list.map(name=>({
      name,enabled:false,scope:{allBots:false,bots:[],departments:[]},botOff:[],...items.get(name)
    }));
  };
  const save=skill=>sql("INSERT INTO skill_settings(name,data) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data",skill.name,JSON.stringify(skill));
  const content=(s,path="SKILL.md")=>{
    if (s.text && path==="SKILL.md") return s.text;
    const entry=bundled.get(s.attribution??s.name);
    if (!entry) return;
    return Object.hasOwn(entry.refs,path)?catalog.files[entry.refs[path]]:undefined;
  };
  function resolve(text,bot) {
    const name=/^\/([a-z0-9][a-z0-9_-]{0,63})[.,;:!?)]*(?:\s|$)/.exec(text)?.[1];
    if (!name) return;
    const s=all().find(x=>x.name===name);
    if (!s) return;
    if (!s.enabled || !assigned(s,bot)) return {error:true};
    const doc=content(s);
    return {doc,used(){
      const latest=all().find(x=>x.name===name);
      if (!latest || content(latest)!==doc) return;
      latest.usage={count:(latest.usage?.count||0)+1,lastUsedAt:Date.now(),lastBotId:bot.id};
      save(latest);
    }};
  }
  function removeBot(id) {
    for (const item of all()) if (item.scope.bots.includes(id) || item.botOff.includes(id)) {
      item.scope.bots=item.scope.bots.filter(b=>b!==id);
      item.botOff=item.botOff.filter(b=>b!==id);
      save(item);
    }
  }
  async function handle(url,method,data) {
    const bots=agents(), byId=id=>bots.find(b=>b.id===id);
    const [,,route,id,part,end,extra]=url.pathname.split("/");
    const finder=route==="workspace-skills", library=route==="skills-library", bot=route==="bots"?byId(id):null;
    if (route==="bots" && !bot) return fail(404,"Unknown agent");
    const read=method==="GET", patch=method==="PATCH", post=method==="POST", del=method==="DELETE";
    const list=all();
    const version=s=>s.importedAt??new Date(bots[0].createdAt).toISOString();
    const room=key=>{
      if (typeof key!=="string" || !/^[\w-]{1,128}$/.test(key)) return;
      const group=getGroup(key);
      return group && !group.dm ? group : undefined;
    };
    const linked=(group,name,at)=>group?.sharedSkills?.some(ref=>ref.name===name && ref.importedAt===at);
    // Share only a reference. A room link must never itself grant a bot the skill.
    if (library && post && id==="rooms" && part && !end && !extra) {
      if (!canShare()) return fail(403,"Sharing unavailable");
      const {name,importedAt,action,from}=data;
      if (!validName(name) || typeof importedAt!=="string" || !importedAt || importedAt.length>64 ||
          !["share","forward","remove"].includes(action)) return fail(400,"Invalid skill reference");
      const target=room(part);
      if (!target) return fail(404,"Unknown room");
      const refs=target.sharedSkills??[];
      let sharedSkills;
      if (action==="remove") {
        sharedSkills=refs.filter(ref=>ref.name!==name || ref.importedAt!==importedAt);
        if (sharedSkills.length===refs.length) return json({sharedSkills});
      } else {
        if (action==="forward" && (from===part || !linked(room(from),name,importedAt)))
          return fail(404,"Unknown shared skill");
        const skill=list.find(s=>s.name===name);
        if (!skill?.enabled || version(skill)!==importedAt) return fail(409,"Skill unavailable");
        if (linked(target,name,importedAt)) return json({sharedSkills:refs});
        sharedSkills=[...refs.filter(ref=>ref.name!==name),{name,importedAt}];
        if (sharedSkills.length>200) return fail(422,"Too many shared skills");
      }
      commit(()=>saveGroup({...target,sharedSkills}));
      return json({sharedSkills});
    }
    const view=s=>{
      const entry=bundled.get(s.attribution??s.name);
      return {id:"workspace:"+s.name,name:s.name,description:s.description??entry?.description,
        source:entry?.source??"StartupBot",license:entry?.license,tags:entry?[entry.category]:[],
        sourceKind:entry?"github":"created",origin:"workspace",files:entry?["SKILL.md",...Object.keys(entry.refs).filter(f=>f!=="SKILL.md")]:["SKILL.md"],
        enabled:s.enabled,editable:!bundled.has(s.name),readOnly:bundled.has(s.name),warnings:[],scope:s.scope,botOff:s.botOff,
        departments:s.scope.departments,everyBot:s.scope.allBots,
        assignedBots:bots.filter(b=>assigned(s,b)).map(({id,name})=>({id,name})),
        importedAt:version(s),usage:s.usage,
        usageCount:s.usage?.count||0,lastUsedAt:s.usage?.lastUsedAt};
    };
    const setScope=(s,scope={})=>{
      if (!scope || typeof scope!=="object" || scope.devices?.length) return false;
      if (scope.allBots!==undefined) {
        if (typeof scope.allBots!=="boolean") return false;
        s.scope.allBots=scope.allBots;
      }
      if (scope.bots!==undefined) {
        if (!Array.isArray(scope.bots) || !scope.bots.every(byId)) return false;
        s.scope.bots=unique(scope.bots);
        s.botOff=s.botOff.filter(id=>!s.scope.bots.includes(id));
      }
      if (scope.departments!==undefined) {
        if (!Array.isArray(scope.departments) || !scope.departments.every(d=>typeof d==="string" && d && d.length<=100)) return false;
        s.scope.departments=unique(scope.departments);
      }
      return true;
    };
    const setBot=(s,id,on)=>{
      s.botOff=s.botOff.filter(b=>b!==id);
      s.scope.bots=s.scope.bots.filter(b=>b!==id);
      if (on) s.scope.bots.push(id);
      else if (assigned(s,byId(id))) s.botOff.push(id);
    };
    if (read && !id && library) return json({skills:list.map(view)});
    if (read && !id && finder) return json({skills:list.map(view),computerLocations:[],linkedFolders:[],devices:[],localAvailable:false});
    if (read && bot && !end) {
      const mine=list.filter(s=>assigned(s,bot));
      return json({skills:mine.map(s=>({...view(s),origin:"library"})),library:list.map(view),assignedSkills:mine.map(s=>s.name),staged:[]});
    }
    const invalid=()=>fail(422,"Use a unique skill name, a description and text instructions in SKILL.md");
    const create=(parsed,scope)=>{
      if (!parsed || list.length>=catalog.skills.length+100) return invalid();
      if (list.some(s=>s.name===parsed.name)) return fail(409,"Skill already exists");
      const item={...parsed,enabled:false,scope:{allBots:false,bots:[],departments:[]},botOff:[],importedAt:new Date().toISOString()};
      if (!setScope(item,scope)) return invalid();
      commit(()=>save(item));
      return json({skill:view(item),skills:[view(item)],errors:[]});
    };
    if (post && finder && id==="create") {
      if (!validName(data.name) || /[\n\r]/.test(data.description||"")) return invalid();
      return create(parseText("---\nname: "+data.name+"\ndescription: "+(data.description||data.name)+"\n---\n"+(data.instructions||data.description||data.name)),data.scope);
    }
    if (post && ((library && !id) || (finder && id==="import"))) return create(parseText(data.text),data.scope);
    if (bot && part==="skills-library" && method==="PUT" && !end) {
      if (!Array.isArray(data.skills) || !data.skills.every(n=>list.some(s=>s.name===n))) return invalid();
      commit(()=>{for (const s of list) if (data.skills.includes(s.name)!==assigned(s,bot)) {setBot(s,id,!assigned(s,bot));save(s);}});
      return json({ok:true});
    }
    let name;
    try {
      name=finder && id==="item"?decodeURIComponent(part).replace(/^workspace:/,""):
        library?decodeURIComponent(id):bot && end?decodeURIComponent(end):data.name;
    } catch { return invalid(); }
    const item=list.find(s=>s.name===name);
    if (!item || extra) return fail(404,"Unknown skill");
    if (finder && end==="duplicate" && post) {
      const stem=name.slice(0,50)+"-copy";
      let next=stem;
      for (let i=2;list.some(s=>s.name===next);i++) next=stem+"-"+i;
      const source=content(item);
      const parsed=parseText(source.replace(/^name:.+$/m,"name: "+next));
      if (parsed && (bundled.has(name)||item.attribution)) parsed.attribution=item.attribution??name;
      return create(parsed,data.scope);
    }
    if (bot && part==="skills-library" && ((patch && !end && typeof data.assigned==="boolean") || (del && end))) {
      if (Object.hasOwn(data,"sharedIn")) {
        if (!canShare()) return fail(403,"Sharing unavailable");
        const group=room(data.sharedIn?.id);
        if (!patch || !data.assigned || !item.enabled || !group?.memberIds.includes(id) ||
            data.sharedIn.importedAt!==version(item) || !linked(group,name,version(item)))
          return fail(409,"Shared skill unavailable");
      }
      setBot(item,id,patch && data.assigned);
    } else if (read && ((library && !part) || (bot && part==="skills"))) {
      return json({text:content(item),skill:view(item)});
    } else if (finder && end==="file" && read) {
      const file=content(item,url.searchParams.get("path"));
      return typeof file==="string"?json({content:file}):fail(404,"Unknown file");
    } else if (finder && end==="file" && method==="PUT" && !bundled.has(name) && data.path==="SKILL.md") {
      const parsed=parseText(data.content);
      if (parsed?.name!==name) return invalid();
      if (parsed.text!==item.text) item.importedAt=new Date(Math.max(Date.now(),Date.parse(version(item))+1)).toISOString();
      Object.assign(item,parsed,{enabled:false});
    } else if (del && finder && !end && !bundled.has(name)) {
      commit(()=>sql("DELETE FROM skill_settings WHERE name=?",name));
      return json({ok:true});
    } else if (patch && ((finder && !end) || (library && !part))) {
      // A draft can be changed by another tab between saving and the explicit activation.
      if (Object.hasOwn(data,"webReviewedInstructions") || Object.hasOwn(data,"webReviewedDescription")) {
        if (item.enabled || bundled.has(name) || item.botOff.length || item.scope.allBots ||
            item.scope.bots.length || item.scope.departments.length ||
            typeof data.webReviewedDescription!=="string" || typeof data.webReviewedInstructions!=="string" ||
            item.text!=="---\nname: "+name+"\ndescription: "+data.webReviewedDescription+"\n---\n"+data.webReviewedInstructions)
          return fail(409,"Review the latest instructions first");
      }
      if (typeof data.rename==="string") {
        if (bundled.has(name)) return fail(409,"Bundled skill names are fixed");
        if (!validName(data.rename) || list.some(s=>s.name===data.rename)) return invalid();
        if (library) {
          const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(item.text));
          const current=sql("SELECT data FROM skill_settings WHERE name=?",name)[0];
          if (Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("")!==data.sha256 ||
            !current || JSON.parse(current.data).text!==item.text ||
            sql("SELECT 1 FROM skill_settings WHERE name=?",data.rename).length) return fail(409,"Skill changed");
          Object.assign(item,JSON.parse(current.data));
        }
        item.name=data.rename;
        item.text=item.text.replace(/^name:.+$/m,"name: "+item.name);
        commit(()=>{sql("DELETE FROM skill_settings WHERE name=?",name);sql("INSERT INTO skill_settings VALUES(?,?)",item.name,JSON.stringify(item));});
        return json({skill:view(item)});
      }
      if (typeof data.enabled==="boolean") item.enabled=data.enabled;
      if (!setScope(item,finder?data.scope:{allBots:data.everyBot,departments:data.departments})) return invalid();
      if (data.botToggle) {
        if (!byId(data.botToggle.botId) || typeof data.botToggle.enabled!=="boolean") return invalid();
        setBot(item,data.botToggle.botId,data.botToggle.enabled);
        if (data.botToggle.enabled) item.enabled=true;
      }
    } else return fail(422,"Only text skills can be managed in the browser");
    commit(()=>save(item));
    return json({skill:view(item),ok:true});
  }
  function renameDepartment(before,after) {
    for (const item of all()) if (item.scope.departments.includes(before)) {
      item.scope.departments=item.scope.departments.map(d=>d===before?after:d).filter(Boolean);
      save(item);
    }
  }
  return {handle,resolve,removeBot,renameDepartment};
}
