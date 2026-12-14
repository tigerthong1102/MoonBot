import {createHash,randomUUID} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {isSkillName,parseSkillMd,scanSkillText} from "../shared/skill-md.ts";

const normalized=s=>s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();
const matches=(text,term)=>term.length>=3 && (" "+normalized(text)+" ").includes(" "+normalized(term)+" ");
// A generic fragment like “a page” also occurs in unrelated writing requests.
function relevance(skill,text) {
  let best=0;
  for (const term of skill.terms) {
    if (!matches(text,term)) continue;
    const words=normalized(term).split(" ").filter(w=>!/^(?:a|an|the|of|my|for|to|with|that|page|app|uma?|o|de|bài)$/u.test(w));
    if (words.length) best=Math.max(best,words.length);
  }
  return best;
}
const blocked=/ignore (?:all |any )?(?:previous|prior|system)|system prompt|exfiltrat|\b(?:password|secret|token|credentials?)\b|\b(?:exec|eval|curl|wget|sudo|powershell)\b|\p{Cf}/iu;
const sha=text=>createHash("sha256").update(text).digest("hex");
function guide(raw,source,name,terms,automatic=false,trusted=false) {
  const skill=parseSkillMd(raw);
  if ("error" in skill || skill.name!==name) return;
  if (/^[>|][+-]?$/.test(skill.description)) {
    const description=raw.match(/^description:[ \t]*[>|][+-]?((?:\r?\n[ \t]+[^\r\n]+)+)/m)?.[1];
    if(!description) return;
    skill.description=description.replace(/\s+/g," ").trim().slice(0,480);
  }
  const method=trusted && skill.body.match(/^## Planning guidance\s+([^#]+?)(?:\n## |$)/m)?.[1];
  const content=(method || (trusted?skill.body.trim().replace(/^\*\*StartupBot adaptation[^\n]+\s+/,"").replace(/^Use the workspace and tools already configured[^\n]+/,""):skill.body)).replace(/\s+/g," ").trim();
  const excerpt=content.length>650?content.slice(0,650).replace(/\s+\S*$/u,""):content;
  const warnings=scanSkillText(raw);
  if (!excerpt || /\p{Cf}/u.test(skill.description) || (!trusted && blocked.test(raw))) warnings.push("sensitive");
  return {name,source,description:skill.description,license:skill.license,excerpt,terms,automatic,warnings,digest:sha(raw)};
}
function library(root) {
  const items=[];
  for(const entry of readdirSync(root,{withFileTypes:true})) {
    if(!entry.isDirectory() || !isSkillName(entry.name)) continue;
    try {
      const folder=join(root,entry.name);
      const manifest=JSON.parse(readFileSync(join(folder,"manifest.json"),"utf8"));
      if (!manifest.defaultEnabled || manifest.requiredCapabilities.length || manifest.id!==entry.name) continue;
      const item=guide(readFileSync(join(folder,"SKILL.md"),"utf8"),"StartupBot",entry.name,manifest.triggerTerms,true,true);
      if(item && !item.warnings.length) items.push(item);
    } catch { continue; }
  }
  const catalog=join(root,"catalog");
  for(const {name,source} of JSON.parse(readFileSync(join(catalog,"index.json"),"utf8"))) {
    if(!isSkillName(name)) continue;
    const item=guide(readFileSync(join(catalog,name,"SKILL.md"),"utf8"),source,name,[name],false,true);
    if(item) items.push(item);
  }
  return items;
}
async function read(http,url,signal,max) {
  const response=await http(url,{signal,redirect:"error",credentials:"omit",referrerPolicy:"no-referrer"});
  if([403,429].includes(response.status)) throw new RangeError("limited");
  if(!response.ok || !response.body || Number(response.headers.get("content-length"))>max) throw Error();
  let size=0;
  const chunks=[];
  for await (const chunk of response.body) {
    size+=chunk.length;
    if(size>max) throw Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function remote(http,term,signal) {
  const search=await read(http,"https://skills.sh/api/search?q="+encodeURIComponent(term)+"&limit=4",signal,32000);
  const candidates=JSON.parse(search).skills.slice(0,4).filter(s=>typeof s.source==="string" &&
    /^[a-z\d_-]+\/[a-z\d_-]+$/i.test(s.source) && typeof s.skillId==="string" && isSkillName(s.skillId));
  const results=await Promise.allSettled(candidates.map(async({source,skillId:name})=>{
    const repo="https://api.github.com/repos/"+source;
    let commit;
    try { commit=JSON.parse(await read(http,repo+"/commits/HEAD",signal,800000)).sha; }
    catch(error) {
      if(!(error instanceof RangeError)) throw error;
      const path=source+"/HEAD/skills/"+name+"/SKILL.md";
      const raw=await read(http,"https://raw.githubusercontent.com/"+path,signal,64000);
      return guide(raw,"https://github.com/"+source+"/blob/HEAD/skills/"+name+"/SKILL.md",name,[name,term]);
    }
    if(!/^[a-f0-9]{40}$/.test(commit)) return;
    const tree=JSON.parse(await read(http,repo+"/git/trees/"+commit+"?recursive=1",signal,1200000));
    if(!/^[a-f0-9]{40}$/.test(tree.sha)) return;
    const files=tree.tree.filter(f=>f.type==="blob" && f.mode==="100644" && (f.path===name+"/SKILL.md" || f.path.endsWith("/"+name+"/SKILL.md")) &&
      /^(?:[.\w-]+\/)+SKILL\.md$/.test(f.path) && !f.path.split("/").some(p=>p==="."||p===".."));
    if(files.length!==1) return;
    const path=source+"/"+commit+"/"+files[0].path;
    const raw=await read(http,"https://raw.githubusercontent.com/"+path,signal,64000);
    return guide(raw,"https://github.com/"+source+"/blob/"+commit+"/"+files[0].path,name,[name,term]);
  }));
  const items=results.map(r=>r.value).filter(Boolean).sort((a,b)=>a.warnings.length-b.warnings.length || Number(!!b.license)-Number(!!a.license));
  if(!items.length && results.some(r=>r.status==="rejected")) throw Error();
  return items;
}
export function companySkills(root,http) {
  let cached;
  const pending=new Map();
  function all(record) {
    try { cached??=library(root); } catch { cached=[]; }
    return [...record.skills??[],...cached];
  }
  function pick(record,goal,digest) {
    if(digest===null) return;
    const enabled=all(record).filter(s=>s.automatic);
    if (digest) return enabled.find(s=>s.digest===digest);
    const ranked=enabled.map(skill=>({skill,score:relevance(skill,goal)})).sort((a,b)=>b.score-a.score);
    // Leave tied matches for the owner's explicit choice.
    if (ranked[0]?.score && ranked[0].score!==ranked[1]?.score) return ranked[0].skill;
  }
  async function handle(body,record,execute,signal) {
    const {id,revision,action,term}=body;
    const installed=record.skills??[];
    const commit=skills=>execute({action:"kenSkillsCommit",id,revision},undefined,undefined,undefined,skills);
    if(action==="kenSkillRemove") return commit(installed.filter(s=>s.digest!==body.digest));
    if(action==="kenSkillInstall") {
      const item=pending.get(body.ticket);
      pending.delete(body.ticket);
      if(!item || item.id!==id || item.revision!==revision || item.until<Date.now() ||
        item.skill.digest!==body.digest || item.skill.warnings.length || installed.length>=12 ||
        installed.some(s=>s.name===item.skill.name)) return {error:"opc_changed"};
      return commit([...installed,{...item.skill,automatic:true}]);
    }
    if(typeof term!=="string" || !term.trim() || term.length>400) return {error:"opc_invalid"};
    let items;
    if(action==="kenSkillSearch") {
      if(body.share!==true || !/^[\p{L}\p{N}][\p{L}\p{N} -]{2,47}$/u.test(term)) return {error:"opc_invalid"};
      items=await remote(http,term,AbortSignal.any([signal,AbortSignal.timeout(12000)]));
    } else {
      items=all(record).map(skill=>({skill,score:relevance(skill,term)}))
        .filter(({skill,score})=>score || matches(skill.name,term) || matches(skill.description,term))
        .sort((a,b)=>b.score-a.score).slice(0,5).map(row=>row.skill);
    }
    if(signal.aborted) return {error:"opc_changed"};
    return {data:items.map(skill=>{
      if(skill.automatic || skill.warnings.length) return skill;
      const ticket=randomUUID();
      if(pending.size>=24) pending.delete(pending.keys().next().value);
      pending.set(ticket,{id,revision,skill,until:Date.now()+600000});
      return {...skill,ticket};
    })};
  }
  return {pick,handle};
}
