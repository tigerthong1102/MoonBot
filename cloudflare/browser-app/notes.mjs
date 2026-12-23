import {json,fail} from "./auth.mjs";

const enc=new TextEncoder();
const size=s=>enc.encode(s).length;
const emptyHash="e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
export async function digest(text) {
  const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(text)));
  return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
}
const maxBytes=32000,maxLines=500;
const lines=s=>s?s.split("\n").length:0;
export function notesStore({sql,get,commit}) {
  function doc(id,path) {
    const row=sql("SELECT text,hash FROM notes WHERE agent=? AND path=?",id,path)[0];
    return {path,text:row?.text??"",hash:row?.hash??emptyHash,exists:!!row};
  }
  const indexFor=id=>{
    const {text,hash}=doc(id,"MEMORY.md");
    const bytes=size(text), count=lines(text);
    return {bytes,lines:count,loadedLines:count,loadedBytes:bytes,maxLines,maxBytes,truncated:false,hash};
  };
  const overview=id=>({botId:id,workspacePath:"",index:indexFor(id),topics:[],logs:[]});
  function context(id,thread) {
    return [doc(id,"MEMORY.md").text,doc(id,"thread/"+thread).text].filter(Boolean).join("\n");
  }
  async function handle(bot,url,method,data) {
    const id=bot.id;
    const [,,,,,kind,thread,extra]=url.pathname.split("/");
    const read=method==="GET";
    if (read && !kind) return json(overview(id));
    if (read && kind==="capacity") {
      const {hash:_hash,...index}=indexFor(id);
      return json({index});
    }
    const scoped=kind==="thread" && thread && !extra;
    if (scoped && !bot.tasks.some(t=>t.threadId===thread)) return fail(404,"Unknown conversation");
    const path=scoped?"thread/"+thread:(method==="PUT"?data.path:url.searchParams.get("path"));
    if (!scoped && (kind!=="file" || thread || path!=="MEMORY.md")) return fail(422,"Use MEMORY.md or a conversation note");
    if (read) return json({...doc(id,path),scoped});
    if (method!=="PUT") return fail(405,"Method not allowed");
    if (typeof data.text!=="string" || size(data.text)>maxBytes || lines(data.text)>maxLines) return fail(422,"This note is too long");
    const hash=await digest(data.text);
    const current=doc(id,path);
    if (current.hash!==(data.expectedHash??emptyHash)) return json({current:current.text,currentHash:current.hash},409);
    const latest=get(id);
    if (!latest || (scoped && !latest.tasks.some(t=>t.threadId===thread))) return fail(404,"Unknown conversation");
    commit(()=>sql("INSERT INTO notes (agent,path,text,hash) VALUES (?,?,?,?) ON CONFLICT(agent,path) DO UPDATE SET text=excluded.text,hash=excluded.hash",id,path,data.text,hash));
    return json({...doc(id,path),scoped,overview:overview(id)});
  }
  return {context,handle};
}
