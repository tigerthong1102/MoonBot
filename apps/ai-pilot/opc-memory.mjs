import { kenWorkId, textForControlCheck } from "./opc-ken-turn.mjs";
import { sensitiveTwinLesson } from "../../shared/ai-twin-sensitive.ts";
import { createHash, randomUUID } from "node:crypto";
import { Fault } from "./fault.mjs";

export const memoryActions = new Set(["memoryList","memorySave","memoryDelete","memoryFile","memoryPart"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const partSize = 12288;
const maxFile = 4 * 1024 * 1024;
const pageBytes = 512 * 1024;
const responseBytes = 4 * 1024 * 1024;
const minimumPayload = pageBytes / 2;
const maxPages = 128;
const kinds = new Set(["note","skill","file","image","license"]);
const fields = ["key","revision","kind","title","note","location","approved","companyIds","workIds"];
function check(ok, status=400, code="opc_invalid") {
  if (!ok) throw new Fault(status,code);
}
function exact(object, names) {
  check(object && typeof object==="object" && !Array.isArray(object) &&
    Object.keys(object).length===names.length && names.every(k=>Object.hasOwn(object,k)));
}
function text(input, max, multi=false, natural=true) {
  check(typeof input==="string" && input.length<=max);
  const checked=natural ? textForControlCheck(input) : input;
  check(!/[\p{Cc}\p{Cs}\p{Cf}\p{Zl}\p{Zp}]/u.test(multi ? checked.replace(/[\r\n\t]/g,"") : checked));
  return input.trim();
}
function validIds(values) {
  return Array.isArray(values) && values.length===new Set(values).size &&
    values.every(key=>typeof key==="string" && key.length>0 && key.length<=100);
}
function sameAssignments(before,after) {
  if (before.size!==after.size) return false;
  for (const [company,work] of after) {
    const prior=before.get(company);
    if (prior?.length!==work.length || !work.every(key=>prior.includes(key))) return false;
  }
  return true;
}

function sensitiveReference({title,note,location,file}) {
  return sensitiveTwinLesson({question:location,answer:note,aliases:file ? [title,file.name] : [title]});
}

export function memoryRevision(db,owner,id) {
  const rows=db.prepare("SELECT m.key,m.revision FROM opc_memory_links l JOIN opc_memory m ON l.owner=m.owner AND l.key=m.key "+
    "WHERE l.owner=? AND l.company=? ORDER BY m.key").all(owner,id);
  if (rows.length) return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

export function approvedRevision(db,owner,id) {
  const rows=db.prepare("SELECT m.key,m.revision FROM opc_memory_links l JOIN opc_memory m ON l.owner=m.owner AND l.key=m.key "+
    "WHERE l.owner=? AND l.company=? AND json_extract(m.body,'$.approved')=1 ORDER BY m.key").all(owner,id);
  if (rows.length) return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function approvedRows(db,owner,id) {
  return db.prepare("SELECT m.key,m.revision,m.body,l.work,json_extract(c.state,'$.memoryGoalId') goal FROM opc_memory m JOIN opc_memory_links l ON l.owner=m.owner AND l.key=m.key "+
    "JOIN opc_companies c ON c.owner=l.owner AND c.id=l.company "+
    "WHERE l.owner=? AND l.company=? AND json_extract(m.body,'$.approved')=1 "+
    "AND COALESCE(json_extract(c.state,'$.profile.revoked'),0)=0 AND json_extract(c.state,'$.paused')=0 "+
    "ORDER BY m.changed DESC,m.key").all(owner,id);
}

function scopedContext(rows,id,workId,includeGoal=workId===undefined) {
  const references=[],memorySources=[];
  for (const row of rows) {
    const work=JSON.parse(row.work);
    if (work.length && !work.includes(workId) && !(includeGoal && work.includes(row.goal ?? "goal:"+id))) continue;
    const value=JSON.parse(row.body);
    if (sensitiveReference(value)) continue;
    const {kind,note,location}=value;
    references.push({kind,note,location});
    memorySources.push({key:row.key,revision:row.revision});
  }
  check(Buffer.byteLength(JSON.stringify(references))<=4000,409,"opc_limit");
  return {references,memorySources};
}

export function profileContext(db,owner,id,workId,includeGoal) {
  return scopedContext(approvedRows(db,owner,id),id,workId,includeGoal).references;
}

// The quote covers all approvals. A prior turn depends only on sources actually sent
// in its own scope. Keep this snapshot local to one company read transaction.
export function kenMemory(db,owner,id) {
  const memoryRevision=approvedRevision(db,owner,id);
  let rows;
  function context(workId) {
    rows ??= approvedRows(db,owner,id);
    return scopedContext(rows,id,workId);
  }
  function current(task) {
    if (task.memorySources===undefined) return !task.memoryRevision || task.memoryRevision===memoryRevision;
    if (!Array.isArray(task.memorySources)) return false;
    if (!task.memorySources.length) return true;
    const {memorySources}=context(task.contextFrom ?? task.outcomeFrom);
    return task.memorySources.every(source=>memorySources.some(row=>
      row.key===source?.key && row.revision===source.revision));
  }
  return {memoryRevision,context,current};
}

function choices(db, owner, id, state, profilesOnly) {
  const work=[{id:state.memoryGoalId ?? "goal:"+id, title:state.profile.goal}];
  if (!profilesOnly && state.objective?.id && state.objective.goal)
    work.push({id:state.objective.id,title:Array.from(state.objective.goal).slice(0,150).join("")});
  const task=!profilesOnly && state.tasks.some(t=>t.ken) && kenWorkId(state,kenMemory(db,owner,id));
  if (task) work.push({id:task,title:"ken · "+task.slice(0,8)});
  return {id,name:state.profile.name,paused:state.paused,work};
}

function validateFile(file, chunks) {
  exact(file,["name","size","type"]);
  const name=text(file.name,160,false,false);
  check(name && name===file.name && !/[\\/:]/.test(name) && Number.isSafeInteger(file.size) && file.size>0 && file.size<=maxFile);
  check(chunks.length===Math.ceil(file.size/partSize));
  const bytes=Buffer.concat(chunks.map((row,i)=>{
    check(row.part===i);
    const data=Buffer.from(row.data,"base64");
    check(data.length===Math.min(partSize,file.size-i*partSize));
    return data;
  }));
  const signature=bytes.subarray(0,12).toString("hex");
  switch (file.type) {
    case "image/jpeg": check(/\.jpe?g$/i.test(name) && signature.startsWith("ffd8ff")); break;
    case "image/png": check(/\.png$/i.test(name) && signature.startsWith("89504e470d0a1a0a")); break;
    case "image/webp": check(/\.webp$/i.test(name) && /^52494646.{8}57454250/.test(signature)); break;
    case "application/pdf": check(/\.pdf$/i.test(name) && signature.startsWith("255044462d")); break;
    case "text/plain":
    case "text/markdown":
      check(/\.(?:txt|md|markdown)$/i.test(name) && !bytes.includes(0));
      try { new TextDecoder("utf-8",{fatal:true}).decode(bytes); } catch { check(false); }
      break;
    default: check(false);
  }
}

export function expireCompanyUploads(db,now=Date.now()) {
  db.prepare("DELETE FROM opc_memory_uploads WHERE rowid IN (SELECT rowid FROM opc_memory_uploads WHERE expires<=? ORDER BY expires LIMIT 1024)").run(now);
}

export function companyMemory(db, pending) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS opc_memory(
      owner TEXT NOT NULL,key TEXT NOT NULL,revision INTEGER NOT NULL,body TEXT NOT NULL,changed INTEGER NOT NULL,
      PRIMARY KEY(owner,key));
    CREATE INDEX IF NOT EXISTS opc_memory_order ON opc_memory(owner,changed DESC,key);
    CREATE TABLE IF NOT EXISTS opc_memory_links(
      owner TEXT NOT NULL,key TEXT NOT NULL,company TEXT NOT NULL,work TEXT NOT NULL,PRIMARY KEY(owner,key,company));
    CREATE INDEX IF NOT EXISTS opc_memory_by_company ON opc_memory_links(owner,company);
    CREATE TABLE IF NOT EXISTS opc_memory_files(
      owner TEXT NOT NULL,key TEXT NOT NULL,part INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(owner,key,part));
    CREATE TABLE IF NOT EXISTS opc_memory_uploads(
      owner TEXT NOT NULL,company TEXT NOT NULL,upload TEXT NOT NULL,part INTEGER NOT NULL,data TEXT NOT NULL,
      expires INTEGER NOT NULL, PRIMARY KEY(owner,company,upload,part));
    CREATE INDEX IF NOT EXISTS opc_memory_expiry ON opc_memory_uploads(expires);
    CREATE TRIGGER IF NOT EXISTS opc_memory_cleanup AFTER DELETE ON opc_memory BEGIN
      DELETE FROM opc_memory_files WHERE owner=OLD.owner AND key=OLD.key;
      DELETE FROM opc_memory_links WHERE owner=OLD.owner AND key=OLD.key;
    END;
  `);
  for (const [name,event] of [["delete","DELETE"],["revoke","UPDATE OF state"]]) {
    const when=name==="revoke" ? "WHEN json_extract(NEW.state,'$.profile.revoked')=1" : "";
    db.exec(`CREATE TRIGGER IF NOT EXISTS opc_memory_${name} AFTER ${event} ON opc_companies ${when} BEGIN
      DELETE FROM opc_memory_uploads WHERE owner=OLD.owner AND company=OLD.id;
      UPDATE opc_memory SET revision=revision+1 WHERE owner=OLD.owner AND key IN
        (SELECT key FROM opc_memory_links WHERE owner=OLD.owner AND company=OLD.id);
      DELETE FROM opc_memory_links WHERE owner=OLD.owner AND company=OLD.id;
      DELETE FROM opc_memory WHERE owner=OLD.owner AND NOT EXISTS
        (SELECT 1 FROM opc_memory_links l WHERE l.owner=OLD.owner AND l.key=opc_memory.key);
    END;`);
  }
  const links=db.prepare("SELECT company,work FROM opc_memory_links WHERE owner=? AND key=? ORDER BY company");
  const scope="opc_memory_links l ON m.owner=l.owner AND m.key=l.key WHERE l.owner=? AND l.company=?";
  const linked=" FROM opc_memory m JOIN "+scope;
  const cursor=db.prepare("SELECT m.changed"+linked+" AND m.key=?");
  // SQLite keeps the left table of a CROSS JOIN outermost, avoiding a temporary sort of every body.
  const visible=db.prepare("SELECT m.* FROM opc_memory m CROSS JOIN "+scope+
    " AND m.changed<=? AND (m.changed<? OR m.key>?) ORDER BY m.changed DESC,m.key");
  const many=db.prepare("SELECT 1 FROM opc_memory_links WHERE owner=? AND company=? LIMIT 1 OFFSET "+maxPages);
  // Include the UUID, revision and JSON framing plus all links, even in other companies.
  const librarySize=db.prepare("SELECT SUM(length(CAST(m.body AS BLOB))+128+"+
    "(SELECT SUM(length(CAST(a.work AS BLOB))+length(a.company)+4) FROM opc_memory_links a "+
    "WHERE a.owner=m.owner AND a.key=m.key)) AS bytes"+linked);
  const files=db.prepare("SELECT part,data FROM opc_memory_uploads WHERE owner=? AND company=? AND upload=? AND expires>? ORDER BY part");
  const removeUpload=db.prepare("DELETE FROM opc_memory_uploads WHERE owner=? AND company=? AND upload=?");
  function assignments(row) {
    return new Map(links.all(row.owner,row.key).map(({company,work})=>[company,JSON.parse(work)]));
  }
  function item(row,assigned=assignments(row)) {
    return {key:row.key,revision:row.revision,...JSON.parse(row.body),
      companyIds:[...assigned.keys()],workIds:[...assigned.values()].flat()};
  }
  function page(owner,body,metadata) {
    const {id,after,version}=body;
    const snapshot=()=>createHash("sha256").update(JSON.stringify([owner,metadata,memoryRevision(db,owner,id)])).digest("hex");
    let changed=Number.MAX_SAFE_INTEGER;
    if (Object.hasOwn(body,"after") || Object.hasOwn(body,"version")) {
      check(typeof after==="string" && uuid.test(after) && typeof version==="string" && /^[a-f0-9]{64}$/.test(version));
      const row=cursor.get(owner,id,after);
      check(row && snapshot()===version,409,"opc_changed");
      changed=row.changed;
    }
    const items=[];
    let bytes=Buffer.byteLength(JSON.stringify({...metadata,items,next:"0".repeat(36),version:"0".repeat(64)}));
    // Native clients compare the complete company choices on every page.
    const limit=Math.min(responseBytes,Math.max(pageBytes,bytes+minimumPayload));
    check(bytes<=limit,409,"opc_limit");
    for (const row of visible.iterate(owner,id,changed,changed,after ?? "")) {
      const value=item(row);
      bytes+=Buffer.byteLength(JSON.stringify(value))+(items.length?1:0);
      if (bytes>limit) {
        check(items.length,409,"opc_limit");
        return {...metadata,items,next:items.at(-1).key,version:version ?? snapshot()};
      }
      items.push(value);
    }
    check(!after || items.length,409,"opc_changed");
    return {...metadata,items};
  }
  return function handle(owner,body,state,profilesOnly,registration) {
    check(db.isTransaction && !state.profile.revoked,403,"opc_disabled");
    const {id,action,upload,part}=body;
    const now=Date.now();
    const meta=["action","id","account","historyGeneration"];
    if ((action==="memoryPart" || action==="memoryFile") && Object.hasOwn(body,"count")) {
      const {count,...single}=body;
      check(Number.isSafeInteger(count) && count>=1 && count<=7 && Number.isSafeInteger(part) && part>=0 &&
        part+count<=Math.ceil(maxFile/partSize));
      const writing=action==="memoryPart",width=partSize*4/3;
      if (writing) check(typeof single.data==="string" && single.data.length>(count-1)*width &&
        single.data.length<=count*width && !Object.hasOwn(single,"discard"));
      let data="";
      for (let offset=0;offset<count;offset++) {
        const request={...single,part:part+offset};
        if (writing) request.data=single.data.slice(offset*width,(offset+1)*width);
        const result=handle(owner,request,state,profilesOnly);
        if (!writing) data+=result.data;
      }
      return writing ? {id,upload,part,count} : {id,key:body.key,revision:body.revision,part,count,data};
    }
    if (action==="memoryPart" && body.discard===true) {
      check(typeof upload==="string" && uuid.test(upload) &&
        Object.keys(body).every(k=>meta.includes(k) || k==="upload" || k==="discard"));
      removeUpload.run(owner,id,upload);
      return {id,upload,discarded:true};
    }
    const attrs={memoryList:["after","version"],memoryPart:["part","data","upload"],memorySave:["item","file","upload"],
      memoryFile:["key","revision","part"],memoryDelete:["key","revision"]};
    check(Object.keys(body).every(k=>meta.includes(k) || attrs[action].includes(k)));
    const writable=(company,record)=>{
      check(record && !record.paused,409,"opc_paused");
      check(!pending?.(owner,company),409,"opc_busy");
    };
    if (action==="memoryPart") {
      writable(id,state);
      check(typeof upload==="string" && uuid.test(upload) && Number.isSafeInteger(part) && part>=0 &&
        part<Math.ceil(maxFile/partSize) && typeof body.data==="string" && body.data.length>0 &&
        body.data.length<=partSize*4/3 && Buffer.from(body.data,"base64").toString("base64")===body.data);
      if (part===0) db.prepare("DELETE FROM opc_memory_uploads WHERE owner=? AND expires<=?").run(owner,now);
      const stats=db.prepare("SELECT COUNT(*) n,MAX(part) last FROM opc_memory_uploads WHERE owner=? AND company=? AND upload=? AND expires>?")
        .get(owner,id,upload,now);
      check(stats.n===part && (!part || stats.last===part-1),409,"opc_changed");
      check(db.prepare("SELECT COUNT(*) n FROM opc_memory_uploads WHERE owner=?").get(owner).n<1024,409,"opc_limit");
      db.prepare("INSERT INTO opc_memory_uploads VALUES(?,?,?,?,?,?)").run(owner,id,upload,part,body.data,now+3600000);
      return {id,upload,part};
    }
    const priorKey=action==="memorySave" ? body.item?.key : body.key;
    const revision=action==="memorySave" ? body.item?.revision : body.revision;
    let prior,previous;
    if (action!=="memoryList" && !(action==="memorySave" && priorKey==="" && revision===0)) {
      check(typeof priorKey==="string" && uuid.test(priorKey));
      const row=db.prepare("SELECT m.* FROM opc_memory m JOIN opc_memory_links l ON m.owner=l.owner AND m.key=l.key "+
        "WHERE l.owner=? AND l.company=? AND m.key=?").get(owner,id,priorKey);
      check(row && row.revision===revision,409,"opc_changed");
      previous=assignments(row);
      prior=item(row,previous);
    }
    if (action==="memoryFile") {
      check(prior.file && Number.isSafeInteger(part) && part>=0);
      const chunk=db.prepare("SELECT data FROM opc_memory_files WHERE owner=? AND key=? AND part=?").get(owner,priorKey,part);
      check(chunk,404,"opc_missing");
      return {id,key:priorKey,revision,part,data:chunk.data};
    }
    if (action==="memoryList" && registration) return page(owner,body,registration);
    const companies=db.prepare("SELECT id,state FROM opc_companies WHERE owner=? AND COALESCE(json_extract(state,'$.profile.revoked'),0)=0 ORDER BY id")
      .all(owner).map(row=>choices(db,owner,row.id,JSON.parse(row.state),profilesOnly));
    if (action==="memoryList") return page(owner,body,{id,companies});
    writable(id,state);
    const available=new Map(companies.map(c=>[c.id,c]));
    for (const company of prior?.companyIds ?? [])
      writable(company,available.get(company));
    if (action==="memoryDelete") {
      db.prepare("DELETE FROM opc_memory WHERE owner=? AND key=?").run(owner,priorKey);
      return {id,key:priorKey,deleted:true};
    }
    check(action==="memorySave");
    const data=body.item;
    exact(data,fields);
    const {kind,approved,companyIds,workIds}=data;
    const title=text(data.title,120),note=text(data.note,3000,true),location=text(data.location,180);
    check(kinds.has(kind) && title && typeof approved==="boolean" && (!approved || note || location));
    check(validIds(companyIds) && companyIds.includes(id) && validIds(workIds));
    const value={kind,title,note,location,approved};
    const unchanged=prior && upload===undefined && body.file===undefined &&
      kind===prior.kind && title===prior.title && note===prior.note && location===prior.location;
    const withdrawal=unchanged && prior.approved && !approved;
    let selected=new Map(),retained=false;
    for (const company of companyIds) {
      const record=available.get(company);
      writable(company,record);
      const work=record.work.map(w=>w.id).filter(key=>workIds.includes(key));
      if (withdrawal || (!profilesOnly && prior && prior.approved===approved)) {
        for (const key of previous.get(company) ?? []) {
          if (!workIds.includes(key) || work.includes(key)) continue;
          work.push(key);
          retained=true;
        }
      }
      check(!workIds.length || work.length>0);
      selected.set(company,work);
    }
    check([...selected.values()].flat().length===workIds.length);
    if (retained) {
      check(unchanged && sameAssignments(previous,selected),409,"opc_changed");
      selected=previous;
    }
    const key=priorKey || randomUUID();
    if (upload!==undefined || body.file!==undefined) {
      check(typeof upload==="string" && uuid.test(upload));
      validateFile(body.file,files.all(owner,id,upload,now));
      value.file=body.file;
      db.prepare("DELETE FROM opc_memory_files WHERE owner=? AND key=?").run(owner,key);
      db.prepare("INSERT INTO opc_memory_files SELECT owner,?,part,data FROM opc_memory_uploads "+
        "WHERE owner=? AND company=? AND upload=? AND expires>?").run(key,owner,id,upload,now);
      removeUpload.run(owner,id,upload);
    } else if (prior?.file) value.file=prior.file;
    if (approved) check(!sensitiveReference(value),400,"opc_sensitive");
    check((note || location || value.file) && (kind!=="file" || value.file) &&
      (kind!=="image" || value.file?.type.startsWith("image/")));
    if (unchanged && approved===prior.approved && sameAssignments(previous,selected)) return prior;
    db.prepare("INSERT INTO opc_memory VALUES(?,?,?,?,?) ON CONFLICT(owner,key) DO UPDATE SET "+
      "revision=excluded.revision,body=excluded.body,changed=excluded.changed")
      .run(owner,key,revision+1,JSON.stringify(value),now);
    db.prepare("DELETE FROM opc_memory_links WHERE owner=? AND key=?").run(owner,key);
    for (const [company,work] of selected) {
      db.prepare("INSERT INTO opc_memory_links VALUES(?,?,?,?)").run(owner,key,company,JSON.stringify(work));
      if (approved || work.length) {
        const current=company===id ? state :
          JSON.parse(db.prepare("SELECT state FROM opc_companies WHERE owner=? AND id=?").get(owner,company).state);
        const eligible=choices(db,owner,company,current,false).work.map(w=>w.id);
        check(work.every(scope=>eligible.includes(scope) || (!approved && previous?.get(company)?.includes(scope))),
          409,"opc_changed");
        if (!approved) continue;
        const target=work.length ? work : new Set([...eligible,
          ...current.tasks.filter(task=>task.ken).map(task=>task.id)]);
        const rows=approvedRows(db,owner,company);
        for (const workId of target) scopedContext(rows,company,workId);
        if (current.objective?.id && current.objective.goal===current.profile.goal)
          scopedContext(rows,company,current.objective.id,true);
      }
    }
    const saved=item({owner,key,revision:revision+1,body:JSON.stringify(value)});
    check(Buffer.byteLength(JSON.stringify(saved))<=minimumPayload,409,"opc_limit");
    // Two consecutive greedy pages together exceed one payload. Keep every
    // linked library reachable within the native readers' 128-page bound.
    for (const company of selected.keys()) {
      if (many.get(owner,company))
        check(librarySize.get(owner,company).bytes<=minimumPayload*maxPages/2,409,"opc_limit");
    }
    return saved;
  };
}
