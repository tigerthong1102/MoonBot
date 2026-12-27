import {
  byteSize, checkSource, memoryAllowance, memoryKeywords, MEMORY_CONTEXT_BYTES,
  type MemoryExcerpt, type MemoryItem, type MemoryScope,
} from "../../shared/account-memory";
import { pageIsThisComputer } from "./companion-bridge";
import { browserStorageOwner, serverFetch } from "./relay-server";

export async function memoryOwner() {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1") return browserStorageOwner();
  if (!pageIsThisComputer()) return;
  const localOwner = window.ogb?.personalAccount?.localOwner;
  const user = localOwner ? await localOwner() : "device";
  if (!user) return;
  const response = await serverFetch("/api/auth/session", { cache:"no-store", redirect:"error" });
  if (!response.ok) return;
  const session = await response.json();
  if (session.kind !== "loopback" || session.trust === "service" || !session.environmentId) return;
  return user + "/" + session.environmentId;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

type Part = MemoryExcerpt & { id: string; part: number; terms: string[] };
type Info = MemoryItem & { hash: string };

async function access<T>(owner: string, write: boolean, work: (files: IDBObjectStore, parts: IDBObjectStore, state: IDBObjectStore) => Promise<T>) {
  if (!owner) throw Error("owner");
  const open = indexedDB.open("startupbot-references-v1/" + owner,2);
  open.onupgradeneeded = event => {
    const db = open.result;
    const keys=["scope","kind","part","id"];
    if (event.oldVersion===1) {
      const parts=open.transaction!.objectStore("parts");
      parts.deleteIndex("heads");
      parts.createIndex("guidance",keys);
      return;
    }
    db.createObjectStore("state");
    const files = db.createObjectStore("files",{keyPath:"id"});
    files.createIndex("scope","scope");
    files.createIndex("unique",["scope","kind","hash"],{unique:true});
    const parts = db.createObjectStore("parts",{keyPath:["id","part"]});
    parts.createIndex("tokens","terms",{multiEntry:true});
    parts.createIndex("guidance",keys);
  };
  const db = await result(open);
  try {
    const tx = db.transaction(["files","parts","state"],write ? "readwrite" : "readonly");
    const done = new Promise<void>((resolve,reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? Error("aborted"));
    });
    try {
      const value = await work(tx.objectStore("files"),tx.objectStore("parts"),tx.objectStore("state"));
      await done;
      return value;
    } catch (reason) {
      try { tx.abort(); } catch { /* Already completed. */ }
      await done.catch(()=>{});
      throw reason;
    }
  } finally { db.close(); }
}

const range = (id: string) => IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]);

// Profile deletion and IndexedDB cannot share a transaction. Quarantine old
// Twin sources until local removal is committed, including across restarts.
export async function deleteWithTwinSources<T extends {twin?:unknown}>(
  expectedOwner:string|undefined, request:()=>Promise<T>
):Promise<T> {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP!=="1" && !pageIsThisComputer()) return request();
  const owner=await memoryOwner();
  if (!owner || owner!==expectedOwner) throw Error("changed");
  const marker=crypto.randomUUID();
  await access(owner,true,async (_files,_,state)=>{
    await result(state.put(marker,"deletingTwin"));
  });
  if (owner!==await memoryOwner()) throw Error("changed");
  const response=await request();
  if (response.twin) throw Error("changed");
  await removeMemory(owner,"twin",undefined,marker);
  return response;
}

export function listMemory(owner: string, scope: MemoryScope) {
  return access(owner,false,async (files,_,state) => {
    const rows: Info[] = await result(files.index("scope").getAll(scope));
    const used: number = (await result(state.get("bytes"))) ?? 0;
    const deleting=scope==="twin" ? await result(state.get("deletingTwin")) as string|undefined : undefined;
    return { items: rows.reverse(), used, limit: memoryAllowance(), deleting };
  });
}

export async function addMemory(owner: string, source: MemoryExcerpt, limit = memoryAllowance()) {
  const error = checkSource(source);
  if (error) throw Error(error);
  const {text,scope,kind,name} = source;
  const data = new TextEncoder().encode(text);
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)), x=>x.toString(16).padStart(2,"0")).join("");
  const id = String(Date.now()).padStart(15,"0")+"-"+crypto.randomUUID();
  const chunks: Part[] = [];
  for (let start=0; start<text.length;) {
    let end = Math.min(start+1000,text.length);
    if (end<text.length) {
      const split = Math.max(text.lastIndexOf("\n",end-1),text.lastIndexOf(" ",end-1));
      if (split>start+600) end=split+1;
      if (/[\ud800-\udbff]/u.test(text[end-1])) end--;
    }
    const section = text.slice(start,end);
    chunks.push({id,scope,kind,name,part:chunks.length,text:section,
      terms:memoryKeywords(section).map(word=>scope+"/"+word)});
    start=end;
  }
  await access(owner,true,async (files,parts,state)=>{
    const used: number = (await result(state.get("bytes"))) ?? 0;
    if (scope==="twin" && await result(state.get("deletingTwin"))) throw Error("changed");
    if (await result(files.index("unique").getKey([scope,kind,hash]))) throw Error("duplicate");
    if (used+data.length>limit) throw Error("full");
    await result(files.add({id,scope,kind,name,hash,created:Date.now(),bytes:data.length}));
    for (const item of chunks) parts.add(item);
    await result(state.put(used+data.length,"bytes"));
  });
  try { localStorage.setItem("startupbot.hasLocalReferences","1"); } catch { /* Storage may be disabled. */ }
}

export function memoryText(owner: string, item: MemoryItem) {
  return access(owner,false,async (files,parts)=>{
    if ((await result(files.get(item.id)))?.scope!==item.scope) throw Error("changed");
    const chunks: Part[] = await result(parts.getAll(range(item.id)));
    const text=chunks.map(part=>part.text).join("");
    if (byteSize(text)!==item.bytes) throw Error("changed");
    return text;
  });
}

export function removeMemory(owner: string, scope: MemoryScope, id?: string, marker?: string) {
  return access(owner,true,async (files,parts,state)=>{
    if (marker && (scope!=="twin" || id || marker!==await result(state.get("deletingTwin")))) throw Error("changed");
    const rows: Info[] = id ? [await result(files.get(id))] : await result(files.index("scope").getAll(scope));
    let used: number = (await result(state.get("bytes"))) ?? 0;
    for (const row of rows) {
      if (row?.scope!==scope) throw Error("changed");
      parts.delete(range(row.id));
      files.delete(row.id);
      used -= row.bytes;
    }
    if (scope==="twin" && !id) await result(state.delete("deletingTwin"));
    await result(state.put(used,"bytes"));
  });
}

function recent(index: IDBIndex, key: IDBValidKey | IDBKeyRange, count: number) {
  return new Promise<Part[]>((resolve,reject)=>{
    const found: Part[] = [];
    const request = index.openCursor(key,"prev");
    request.onsuccess=()=>{
      const cursor = request.result;
      if (cursor) found.push(cursor.value);
      if (!cursor || found.length===count) resolve(found);
      else cursor.continue();
    };
    request.onerror=()=>reject(request.error);
  });
}

export function recallMemory(owner: string, scope: MemoryScope, query: string) {
  return access(owner,false,async (_,parts,state)=>{
    if (scope==="twin" && await result(state.get("deletingTwin"))) return [];
    const scores = new Map<string,{row:Part; score:number}>();
    const words = memoryKeywords(query.slice(0,2048)).slice(0,12);
    function add(row: Part, score: number) {
      const key = row.id+"/"+row.part;
      scores.set(key,{row,score:score+(scores.get(key)?.score??0)});
    }
    for (const audience of scope==="ken" ? ["ken","personal"] : [scope]) {
      for (const kind of ["skill","text"]) {
        const range=IDBKeyRange.bound([audience,kind,0,""],[audience,kind,0,"\uffff"]);
        const heads=await recent(parts.index("guidance"),range,3);
        heads.forEach((row,index)=>add(row,kind==="skill" ? (index===0 ? 100 : 5) : 3));
      }
      for (const word of words) {
        for (const row of await recent(parts.index("tokens"),audience+"/"+word,8)) add(row,6);
      }
    }
    const output: MemoryExcerpt[] = [];
    let available=MEMORY_CONTEXT_BYTES;
    for (const {row} of [...scores.values()].sort((a,b)=>b.score-a.score || b.row.id.localeCompare(a.row.id))) {
      if (available<160 || output.length===5) break;
      const text = new TextDecoder().decode(new TextEncoder().encode(row.text).slice(0,Math.min(available,1600))).replace(/\ufffd$/u,"");
      const item={scope:row.scope,name:row.name,kind:row.kind,text};
      if (checkSource(item)) continue;
      output.push(item);
      available-=byteSize(text);
    }
    return output;
  });
}

export async function forPrivateTurn(scope: MemoryScope, question: string) {
  try {
    // Avoid an extra desktop identity check on ordinary sends before first use.
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP!=="1") {
      try { if (!localStorage.getItem("startupbot.hasLocalReferences")) return; } catch { /* Check IndexedDB. */ }
    }
    const owner = await memoryOwner();
    if (!owner) return;
    const excerpts = await recallMemory(owner,scope,question);
    if (excerpts.length && owner===await memoryOwner()) return excerpts;
  } catch { /* Local storage may be unavailable in private browsing. */ }
}
