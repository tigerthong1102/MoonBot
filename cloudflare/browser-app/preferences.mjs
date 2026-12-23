import {fail,json} from "./auth.mjs";
import {digest} from "./notes.mjs";

const limits={name:100,aboutMe:4000,newInstructions:6000,avatarUrl:64000,sidebarPicture:64000};
const toggles=["includeHistory","includeNotes","includeProfile"];
export function updateWebPreferences(current,patch) {
  if (!patch || typeof patch!=="object" || Array.isArray(patch)) return null;
  const next={...current};
  for (const [field,value] of Object.entries(patch)) {
    if (toggles.includes(field)) {
      if (typeof value!=="boolean") return null;
      next[field]=value;
    } else if (["day","night","accent"].includes(field)) {
      if (typeof value!=="string" || (value && !/^#[0-9a-f]{6}$/i.test(value))) return null;
      next[field]=value;
    } else if (field==="sidebarSwatch") {
      if (!["slate","blue","green","amber","rose","violet"].includes(value)) return null;
      next[field]=value;
    } else if (Object.hasOwn(limits,field)) {
      if (typeof value!=="string" || value.length>limits[field]) return null;
      if ((field==="avatarUrl" || field==="sidebarPicture") && value && !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(value)) return null;
      next[field]=value.trim();
    } else return null;
  }
  return next;
}

export function dataSummary(sql) {
  const summary=sql(`SELECT COUNT(*) AS messages,MAX(json_extract(data,'$.at')) AS last,
    COALESCE(SUM(length(cast(data as blob))),0) AS bytes FROM messages`)[0];
  const recent=sql(`SELECT started,state FROM requests ORDER BY started DESC LIMIT 20`);
  const notes=sql("SELECT COUNT(*) AS count FROM notes")[0].count;
  return json({...summary,notes,recent});
}

// A browser export is untrusted. Only copy the selected conversation's text into
// a fresh thread. Never restore database rows, permissions, prompts or tools.
export async function importTranscript({data,sql,get,commit,task,save,owner}) {
  if(data.owner!==owner || typeof data.botId!=="string" || !Array.isArray(data.messages) ||
     !data.messages.length || data.messages.length>500 || typeof data.title!=="string")
    return fail(422,"Check the conversation and account");
  const rows=[];
  for(const m of data.messages) {
    if(!["user","bot"].includes(m?.role) || typeof m.text!=="string" || !m.text.trim() ||
      m.text.length>60000 || !Number.isSafeInteger(m.at) || m.at<0 || m.at>8640000000000000)
      return fail(422,"Unsupported message");
    rows.push({role:m.role,text:m.text,at:m.at});
  }
  const fingerprint=await digest(JSON.stringify(rows));
  const agent=get(data.botId);
  if(!agent || agent.archivedAt) return fail(404,"Unknown bot");
  if(agent.tasks.some(t=>t.webImport===fingerprint)) return fail(409,"Already imported");
  const next=task(data.title.trim().slice(0,160)||"Import");
  next.webImport=fingerprint;
  agent.tasks.unshift(next);
  commit(()=>{
    let parentId=null;
    for(const row of rows){
      const id=crypto.randomUUID();
      sql("INSERT INTO messages(thread,data,send) VALUES(?,?,NULL)",next.threadId,
        JSON.stringify({...row,kind:"text",id,parentId,webCopy:true}));
      parentId=id;
    }
    save(agent);
  });
  return json({threadId:next.threadId,count:rows.length});
}
