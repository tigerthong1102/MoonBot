import {json,fail} from "./auth.mjs";

// An account is a separate database. Compare normalized strings for
// matching accents and Unicode case, even with SQLite's ASCII-only lower().
export function search(sql,rooms,url) {
  const q=(url.searchParams.get("q")||"").trim().toLowerCase();
  if (q.length<2 || q.length>256) return json({hits:[]});
  const thread=url.searchParams.get("threadId");
  const limit=Math.min(100,Math.max(1,Number(url.searchParams.get("limit"))||40));
  const index=new Map(), leaves=new Map(), matches=new Map();
  for (const a of rooms) for (const t of a.tasks) {
    index.set(t.threadId,{...a.memberIds?{groupId:a.id}:{botId:a.id},name:a.name,task:t.title});
    leaves.set(t.threadId,t.webLeaf ?? null);
  }
  if (thread && !index.has(thread)) return json({hits:[]});
  const hits=[];
  let before=Number.MAX_SAFE_INTEGER;
  while(hits.length<limit) {
    const rows=thread?sql("SELECT seq,thread,data FROM messages WHERE thread=? AND seq<? ORDER BY seq DESC LIMIT 50",thread,before):
      sql("SELECT seq,thread,data FROM messages WHERE seq<? ORDER BY seq DESC LIMIT 50",before);
    if (!rows.length) break;
    for (const row of rows) {
      before=row.seq;
      const msg=JSON.parse(row.data);
      const offset=msg.text.toLowerCase().indexOf(q);
      if (offset<0 || !index.has(row.thread)) continue;
      const start=Math.max(0,offset-60);
      const hit={...index.get(row.thread),threadId:row.thread,messageId:msg.id,role:msg.role,kind:msg.kind,at:msg.at,
        snippet:msg.text.slice(start,offset+q.length+90),matchStart:offset-start,matchLength:q.length,onActivePath:false};
      hits.push(hit);
      if (!matches.has(row.thread)) matches.set(row.thread,new Map());
      matches.get(row.thread).set(row.seq,hit);
      if (hits.length===limit) break;
    }
  }
  for (const [id,bySeq] of matches) {
    const active=sql(`WITH RECURSIVE path(seq,parent) AS (
      SELECT seq,json_extract(data,'$.parentId') FROM messages
      WHERE thread=? AND json_extract(data,'$.id')=COALESCE(?,
        (SELECT json_extract(data,'$.id') FROM messages WHERE thread=? ORDER BY seq DESC LIMIT 1))
      UNION ALL
      SELECT m.seq,json_extract(m.data,'$.parentId') FROM path p JOIN messages m
        ON m.thread=? AND json_extract(m.data,'$.id')=p.parent AND m.seq<p.seq
    ) SELECT seq FROM path WHERE seq IN (SELECT value FROM json_each(?))`,
      id,leaves.get(id),id,id,JSON.stringify([...bySeq.keys()]));
    for (const {seq} of active) bySeq.get(seq).onActivePath=true;
  }
  return json({hits});
}

export function departments({url,method,data,agents,view,save,sql,commit,skills,groups,saveGroup}) {
  const path=url.pathname, section=url.searchParams.get("section");
  const prefs=JSON.parse(sql("SELECT prefs FROM meta")[0].prefs);
  let sections=prefs.sections??[];
  const bots=agents(), changed=[];
  const name=typeof data.name==="string"?data.name.trim():"";
  const valid=ids=>Array.isArray(ids) && ids.every(id=>bots.some(a=>a.id===id));
  const added=data.botIds??data.addBotIds??[], removed=data.removeBotIds??[];
  if (method==="GET") {
    if (path.endsWith("/meta")) return json({members:{},coordination:{enabled:false,mode:"all"}});
    return json({sections});
  }
  if (!valid(added) || !valid(removed)) return fail(422,"Choose an existing bot");
  let next;
  if (path.endsWith("/order") && method==="PUT") {
    if (!Array.isArray(data.sections) || data.sections.some(n=>!sections.includes(n))) return fail(422,"Unknown department");
    sections=[...new Set([...data.sections,...sections])];
  } else {
    if (path!=="/api/sidebar-sections" && !(method==="PUT" && path==="/api/sidebar-sections/bots")) return fail(422,"Unsupported action");
    if (method!=="POST" && !sections.includes(section)) return fail(404,"Unknown department");
    if (method==="POST" || method==="PATCH") {
      if (!name || name.length>100 || sections.includes(name)) return fail(422,"Choose a unique department name");
      sections=method==="POST"?[...sections,name]:sections.map(n=>n===section?name:n);
      next=name;
    } else if (method==="DELETE") {
      sections=sections.filter(n=>n!==section);
      next="";
    } else if (method==="PUT") next=section;
    else return fail(405,"Method not allowed");
    for (const a of bots) {
      if (added.includes(a.id) || (a.section===section && ["PATCH","DELETE"].includes(method))) a.section=next;
      else if (a.section===section && removed.includes(a.id)) a.section="";
      else continue;
      changed.push(a);
    }
  }
  commit(()=>{
    if (method==="PATCH" || method==="DELETE") {
      skills.renameDepartment(section,next);
      for (const group of groups()) if (group.section===section) saveGroup({...group,section:next});
    }
    for (const a of changed) save(a);
    sql("UPDATE meta SET prefs=?",JSON.stringify({...prefs,sections}));
  });
  return json({sections,bots:changed.map(view)});
}
