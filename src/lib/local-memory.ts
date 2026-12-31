import {
  byteSize, checkSource, exceedsPlanCapacity, draftPriceSubjects, draftVoiceCue, hasPlanCondition, recordedPlanText, separatePlanPrices, hasNoteTitle, lastPriceHeading, lastSheetCurrency, pricePassage, memoryAllowance, memoryKeywords, memoryRate, priceEvidence, matchesSchedule, offerSupports, thaiSubjects, memoryQueryTerms, seatsByPlan, requestedCurrencies, MEMORY_CONTEXT_BYTES, MEMORY_WIRE_BYTES,
  type MemoryExcerpt, type MemoryItem, type MemoryScope,
} from "../../shared/account-memory";
import { encodeMemoryBundle, MAX_BUNDLE_COUNT, MAX_BUNDLE_BYTES } from "../../shared/memory-transfer";
import { randomUuid } from "./random-uuid";
import { sha256Hex } from "./sha256";
import { pageIsThisComputer } from "./companion-bridge";
import { browserStorageOwner, confirmedBrowserStorageOwner, serverFetch } from "./relay-server";
import { readReferencePermission } from "./browser-reference-permission";
import { ApiError } from "@/state/api";

export async function memoryOwner(onAccountChange?: () => void, verifySession=false) {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1") {
    return verifySession ? confirmedBrowserStorageOwner() : browserStorageOwner();
  }
  if (!pageIsThisComputer()) return;
  const localOwner = window.ogb?.personalAccount?.localOwner;
  const user = localOwner ? await localOwner() : "device";
  if (!user) {
    onAccountChange?.();
    if (verifySession) throw Error("unavailable");
    return;
  }
  const session = await serverFetch("/api/auth/session", { cache:"no-store", redirect:"error" })
    .then(response => response.ok ? response.json() : undefined).catch(() => undefined);
  if (localOwner && user !== await localOwner()) {
    onAccountChange?.();
    return;
  }
  if (verifySession && !session) throw Error("unavailable");
  if (session?.kind !== "loopback" || session.trust === "service" || !session.environmentId) return;
  return user + "/" + session.environmentId;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

const SHEET_CONTEXT_VERSION=3;
type Part = MemoryExcerpt & { id: string; part: number; sheetHeading?:string; sheetCurrency?:string; scopedHeading?:number|boolean; terms: string[] };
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
    const state=db.createObjectStore("state");
    state.put(false,"legacyTerms");
    state.put(false,"scriptPairs");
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

export class MemoryUnavailable extends Error {}

// Profile deletion and IndexedDB cannot share a transaction. Quarantine old
// Twin sources until local removal is committed, including across restarts.
export async function deleteWithTwinSources<T extends {twin?:unknown}>(
  expectedOwner:string|undefined, request:()=>Promise<T>, checkRevision:()=>Promise<void>
):Promise<T> {
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP!=="1" && !pageIsThisComputer()) return request();
  const owner=await memoryOwner();
  if (owner && !expectedOwner) throw new MemoryUnavailable();
  if (!owner || owner!==expectedOwner) throw Error("changed");
  // A stale confirmation must not quarantine existing files. Once the delete is
  // sent, a lost response cannot establish whether it is safe to restore them.
  await checkRevision();
  if (owner!==await memoryOwner()) throw Error("changed");
  const marker=randomUuid();
  let previous: string|undefined;
  try {
    await access(owner,true,async (_files,_,state)=>{
      previous=await result(state.get("deletingTwin"));
      await result(state.put(marker,"deletingTwin"));
    });
  } catch (cause) {
    throw new MemoryUnavailable("storage", {cause});
  }
  let sent=false;
  let response:T;
  try {
    if (owner!==await memoryOwner()) throw Error("changed");
    sent=true;
    response=await request();
  } catch (error) {
    if (!sent || (error instanceof ApiError && error.status===409 && error.body?.error==="twin_changed")) {
      await access(owner,true,async (_files,_,state)=>{
        if (await result(state.get("deletingTwin"))!==marker) return;
        if (previous) await result(state.put(previous,"deletingTwin"));
        else await result(state.delete("deletingTwin"));
      });
    }
    throw error;
  }
  if (response.twin) throw Error("changed");
  await removeMemory(owner,"twin",undefined,marker);
  return response;
}

export function listMemory(owner: string, scope: MemoryScope) {
  return access(owner,false,async (files,_,state) => {
    const rows: Info[] = await result(files.index("scope").getAll(scope));
    const used: number = (await result(state.get("bytes"))) ?? 0;
    const deleting=scope==="twin" ? await result(state.get("deletingTwin")) as string|undefined : undefined;
    const epoch = scope==="twin" ? (await result(state.get("twinEpoch")) as string|undefined) ?? "" : undefined;
    return { items: rows.reverse(), used, limit: memoryAllowance(), deleting, epoch };
  });
}

export async function memoryTitles(owner:string, items: readonly MemoryItem[]) {
  const notes=items.filter(hasNoteTitle);
  const titles=new Map<string,string>();
  if (!notes.length) return titles;
  const segmenter=new Intl.Segmenter(undefined,{granularity:"grapheme"});
  await access(owner,false,async (_,parts,state)=>{
    if (notes.some(item=>item.scope==="twin") && await result(state.get("deletingTwin"))) return;
    await Promise.all(notes.map(async item=>{
      const first: Part|undefined = await result(parts.get([item.id,0]));
      if (first?.scope!==item.scope || first.kind!==item.kind) return;
      // A storage chunk may end inside an emoji or combining sequence. Read
      // at most one continuation and never render an unfinished grapheme.
      const separator=/[\r\n\f\u2028\u2029]/u;
      let prefix=first.text;
      let clipped=byteSize(prefix)<item.bytes && !separator.test(prefix.trimStart());
      if (clipped) {
        const next:Part|undefined=await result(parts.get([item.id,1]));
        if (next?.scope===item.scope && next.kind===item.kind) prefix+=next.text;
        clipped=byteSize(prefix)<item.bytes && !separator.test(prefix.trimStart());
      }
      const line=prefix.trimStart().split(separator,1)[0].trim().replace(/\s+/gu," ");
      if (!line) return;
      const chars=Array.from(segmenter.segment(line),s=>s.segment);
      if (clipped) chars.pop();
      if (chars.length) titles.set(item.id,clipped || chars.length>64 ? chars.slice(0,63).join("")+"…" : line);
    }));
  });
  const counts=new Map<string,number>();
  for (const item of items) {
    const title=titles.get(item.id) ?? item.name;
    counts.set(title,(counts.get(title) ?? 0)+1);
  }
  for (const item of notes) {
    const title=titles.get(item.id);
    if (title && title!==item.name && (counts.get(title) ?? 0)>1) titles.set(item.id,title+" · "+item.name);
  }
  return titles;
}

export function memoryPassages(data: Uint8Array) {
  const decoder = new TextDecoder("utf-8", {fatal:true,ignoreBOM:true});
  const passages:string[]=[];
  for (let start=0; start<data.length;) {
    let end=Math.min(start+1200,data.length);
    if (end<data.length) {
      while (end>start && (data[end] & 0xc0)===0x80) end--;
      if (end===start) throw Error("invalid");
      let boundary:number|undefined;
      for (let i=end-1; i>=start+960; i--) {
        if ([10,12,13].includes(data[i])) { boundary=i+1; break; }
        if (boundary===undefined && (data[i]===9 || data[i]===32)) boundary=i+1;
      }
      end=boundary ?? end;
    }
    passages.push(decoder.decode(data.subarray(start,end)));
    start=end;
  }
  return passages;
}

export function addMemory(owner: string, source: MemoryExcerpt, limit = memoryAllowance(), epoch?:string) {
  return storeSources(owner, source.scope, [source], false, limit, epoch);
}

export function mergeMemory(owner: string, scope: MemoryScope, sources: MemoryExcerpt[], epoch?:string) {
  return storeSources(owner, scope, sources, true, memoryAllowance(), epoch);
}

async function storeSources(owner: string, scope: MemoryScope, sources: MemoryExcerpt[], merging: boolean, limit: number, epoch?:string) {
  if (!sources.length || sources.length > MAX_BUNDLE_COUNT) throw Error("size");
  const entries: {data:Uint8Array;hash:string;kind:MemoryExcerpt["kind"];name:string}[] = [];
  let total = 0;
  for (const source of sources) {
    const error = checkSource(source);
    if (error) throw Error(error);
    if (source.scope !== scope) throw Error("scope");
    const data = new TextEncoder().encode(source.text);
    total += data.length;
    if (total > MAX_BUNDLE_BYTES) throw Error("size");
    entries.push({ data, hash: await sha256Hex(data), kind: source.kind, name: source.name });
  }
  if (merging && owner !== await memoryOwner()) throw Error("changed");
  await access(owner,true,async (files,parts,state)=>{
    let used: number = (await result(state.get("bytes"))) ?? 0;
    if (scope==="twin" && await result(state.get("deletingTwin"))) throw Error("changed");
    if (scope==="twin" && epoch!==undefined && epoch!==((await result(state.get("twinEpoch"))) ?? "")) throw Error("erased");
    const created = Date.now();
    // IndexedDB serializes writes across tabs even when wall clocks disagree.
    const lastKey = (await result(files.openKeyCursor(null,"prev")))?.primaryKey;
    const lastTime = typeof lastKey==="string" ? Number(lastKey.slice(0,15)) : 0;
    const position = String(Math.max(created,lastTime+1)).padStart(15,"0");
    for (const [index,{data,hash,kind,name}] of entries.entries()) {
      if (await result(files.index("unique").getKey([scope,kind,hash]))) {
        if (merging) continue;
        throw Error("duplicate");
      }
      used += data.length;
      if (used>limit) throw Error("full");
      const id = position+"-"+String(index).padStart(3,"0")+"-"+randomUuid();
      await result(files.add({id,scope,kind,name,hash,created,bytes:data.length}));
      let sheetHeading="", sheetCurrency="";
      const pages=memoryPassages(data);
      for (const [part,text] of pages.entries()) {
        parts.add({id,scope,kind,name,part,text,sheetHeading,sheetCurrency,scopedHeading:SHEET_CONTEXT_VERSION,terms:memoryKeywords(text).map(word=>scope+"/"+word)});
        if (!part || text.includes(":") || text.includes("=") || /\bin\s|bằng\s/iu.test(text)) {
          const following=pages.slice(part+1,part+3).join("");
          sheetHeading=lastPriceHeading(text,following,sheetCurrency,sheetHeading,!part) ?? sheetHeading;
          sheetCurrency=lastSheetCurrency(text,!part,following) ?? sheetCurrency;
        }
      }
    }
    await result(state.put(used,"bytes"));
  });
  try { localStorage.setItem("startupbot.hasLocalReferences","1"); } catch { /* Storage may be disabled. */ }
}

export function exportMemoryBundle(owner: string, scope: MemoryScope, items: readonly MemoryItem[]) {
  if (items.length > MAX_BUNDLE_COUNT || items.reduce((sum,item) => sum + item.bytes,0) > MAX_BUNDLE_BYTES) throw Error("size");
  return access(owner,false,async (files,parts)=>{
    const ids = await result(files.index("scope").getAllKeys(scope,MAX_BUNDLE_COUNT+1));
    if (ids.length !== items.length || ids.reverse().some((id,i)=>id!==items[i].id)) throw Error("changed");
    const sources: MemoryExcerpt[] = [];
    for (const item of [...items].reverse()) {
      const chunks: Part[] = await result(parts.getAll(range(item.id)));
      const text = chunks.map(part=>part.text).join("");
      if (byteSize(text)!==item.bytes || item.scope!==scope) throw Error("changed");
      sources.push({scope,kind:item.kind,name:item.name,text});
    }
    return encodeMemoryBundle(scope,sources);
  });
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
    if (scope==="twin" && !id) {
      await result(state.put(marker ?? randomUuid(),"twinEpoch"));
      await result(state.delete("deletingTwin"));
    }
    await result(state.put(used,"bytes"));
  });
}

type SheetContext = {heading?:string; currency?:string};
type SheetPart = Pick<Part,"id"|"scope"|"part"|"text"|"sheetHeading"|"sheetCurrency"|"scopedHeading">;

export function sheetContextReader(read:(id:string,first:number,last:number)=>Promise<SheetPart[]>,
    hasDeclaration?:(row:SheetPart)=>Promise<boolean>,
    onlyInitialCurrency?:(row:SheetPart,code:string)=>Promise<boolean>) {
  const sources=new Map<string,SheetContext[]>();
  const initial=new Map<string,string|undefined>();
  return async (row:SheetPart,needCurrency=false):Promise<SheetContext>=>{
    const {sheetHeading:heading,sheetCurrency:currency}=row;
    if (!row.part || row.scopedHeading===SHEET_CONTEXT_VERSION || (currency==="" && (heading==="" ||
        heading && !lastSheetCurrency(heading,true) && lastPriceHeading(heading)))) return {heading,currency};
    const key=row.scope+"/"+row.id;
    // The token index stores pages, not occurrences. Verify the original
    // header once per file before trusting a legacy currency + rate pair.
    if (row.scopedHeading && heading && currency && heading.startsWith(currency+"\n")) {
      const rate=heading.slice(currency.length+1);
      const code=/\b([a-z]{3})[.:]?$/iu.exec(currency)?.[1];
      if (code && !rate.includes("\n") && lastSheetCurrency(currency,false)===currency &&
          lastPriceHeading(rate)===rate && !lastSheetCurrency(rate,true) &&
          await onlyInitialCurrency?.(row,code.toLowerCase())) {
        if (!initial.has(key)) {
          const [first]=await read(row.id,0,0);
          const valid=first?.id===row.id && first.scope===row.scope && first.part===0 &&
            first.text.toLowerCase().split(code.toLowerCase()).length===2 &&
            memoryQueryTerms(first.text).some(word=>word.includes(" "));
          initial.set(key,valid ? lastPriceHeading(first.text) : undefined);
        }
        if (initial.get(key)===heading) return {heading,currency};
      }
    }
    if (heading==="" && !currency && !lastPriceHeading(row.text,"",undefined,undefined,!row.part) &&
        (hasDeclaration ? !await hasDeclaration(row) : !needCurrency)) return {heading,currency};
    const contexts:SheetContext[]=sources.get(key) ?? [{}];
    sources.set(key,contexts);
    while (contexts.length<=row.part) {
      const first=contexts.length-1;
      const page=await read(row.id,first,first+17);
      if (!page.length || page.some((item,i)=>item.scope!==row.scope || item.id!==row.id || item.part!==first+i)) return {};
      for (let i=0;i<Math.min(16,page.length);i++) {
        const {text,part}=page[i];
        const previous=contexts[part];
        const following=page.slice(i+1,i+3).map(item=>item.text).join("");
        contexts.push({
          heading:lastPriceHeading(text,following,previous.currency,previous.heading,!part) ?? previous.heading,
          currency:lastSheetCurrency(text,!part,following) ?? previous.currency,
        });
      }
    }
    const prior=contexts[row.part];
    // A newer currency may supersede the declaration on an older rate title.
    const lines=prior.heading?.split("\n");
    const bareTitle=heading && lines?.length===2 && lines.includes(heading) && lines.some(line=>line!==heading && lastSheetCurrency(line,true));
    return {heading:bareTitle ? heading : prior.heading ?? (heading==="" ? "" : undefined),currency:currency ?? prior.currency};
  };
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

const selectedFiles = new WeakMap<MemoryExcerpt[], Set<string>>();

export async function referencesStillSaved(owner: string, excerpts: MemoryExcerpt[]) {
  const ids = selectedFiles.get(excerpts);
  if (!ids?.size) return false;
  return access(owner,false,async (files,_,state)=>{
    if (excerpts.some(item=>item.scope==="twin") && await result(state.get("deletingTwin"))) return false;
    const keys = await Promise.all([...ids].map(id=>result(files.getKey(id))));
    return keys.every(key=>key!==undefined);
  });
}

function updateTerms(parts: IDBObjectStore, row: Part) {
  const terms=memoryKeywords(row.text).map(word=>row.scope+"/"+word);
  if (terms.some(term=>!row.terms.includes(term))) parts.put({...row,terms});
}

function indexPage(owner:string) {
  return access(owner,true,async (_,parts,state)=>{
    const last=await result(state.get("legacyTerms"));
    const checkpoint=last===false ? await result(state.get("scriptPairs")) : last;
    if (checkpoint===false) return false;
    if (await result(state.get("deletingTwin"))) return null;
    const rows:Part[]=await result(parts.getAll(checkpoint ? IDBKeyRange.lowerBound(checkpoint,true) : undefined,32));
    for (const row of rows) updateTerms(parts,row);
    const end=rows.at(-1);
    const more=rows.length===32 && !!end;
    if (last===undefined) await result(state.put(false,"scriptPairs"));
    await result(state.put(more ? [end.id,end.part] : false,last===false ? "scriptPairs" : "legacyTerms"));
    return more;
  });
}

const scheduled = new Set<string>();
function continueIndexing(owner:string) {
  if (scheduled.has(owner)) return;
  scheduled.add(owner);
  let stopped=false;
  let checkAt=Date.now()+60000;
  const off=window.ogb?.personalAccount?.onChange?.(()=>{stopped=true;});
  const advance=async()=>{
    try {
      if (!stopped && !document.hidden && Date.now()>=checkAt) {
        if (await memoryOwner()!==owner) stopped=true;
        checkAt=Date.now()+60000;
      }
      if (!stopped && !document.hidden && await indexPage(owner)) {
        window.setTimeout(advance,150);
        return;
      }
    } catch {}
    off?.();
    scheduled.delete(owner);
  };
  window.setTimeout(advance,150);
}

async function prepareLabels(owner:string, scope:MemoryScope, labels:string[]) {
  const groups = new Map<string,string[]>();
  for (const audience of scope==="ken" ? ["ken","personal"] : [scope]) {
    for (const label of labels) {
      const prefix=audience+"/"+label.split(" ")[0];
      const group=groups.get(prefix) ?? [];
      group.push(audience+"/"+label);
      groups.set(prefix,group);
    }
  }
  const incomplete=new Set(groups.keys());
  const budget=Math.floor(96/groups.size);
  for (const [prefix,terms] of groups) {
    let remaining=budget;
    const marker="legacyLabel/"+prefix;
    let more=true;
    while (more && remaining>0) {
      const pageSize=Math.min(32,remaining);
      more=await access(owner,true,async (_,parts,state)=>{
        if (await result(state.get("legacyTerms"))===false) return false;
        if (scope==="twin" && await result(state.get("deletingTwin"))) return false;
        const boundary=await result(state.get(marker));
        if (boundary===false) return false;
        const index=parts.index("tokens");
        if (terms.length===1 && / \d{2,48}$/.test(terms[0])) {
          const key=prefix.split("/")[0]+"/"+terms[0].split(" ")[1];
          const rows:Part[]=await result(index.getAll(key,pageSize+1));
          if (rows.length<=pageSize) {
            for (const row of rows) updateTerms(parts,row);
            return false;
          }
        }
        remaining-=pageSize;
        const request=index.openCursor(prefix,"prev");
        let cursor=await result(request);
        if (cursor && boundary && indexedDB.cmp(cursor.primaryKey,boundary)>0) {
          cursor.continuePrimaryKey(prefix,boundary);
          cursor=await result(request);
        }
        if (cursor && boundary && indexedDB.cmp(cursor.primaryKey,boundary)===0) {
          cursor.continue();
          cursor=await result(request);
        }
        for (let n=1;cursor;n++) {
          updateTerms(parts,cursor.value);
          if (n===pageSize) {
            await result(state.put(cursor.primaryKey,marker));
            return true;
          }
          cursor.continue();
          cursor=await result(request);
        }
        await result(state.put(false,marker));
        return false;
      });
    }
    if (!more) incomplete.delete(prefix);
  }
  return incomplete;
}

export async function recallMemory(owner: string, scope: MemoryScope, query: string, lookupOnly = false) {
  const raw = memoryQueryTerms(query);
  const labels=raw.filter(word=>word.includes(" "));
  const period=memoryRate(query.slice(0,2048));
  const cleaned=period ? memoryQueryTerms(period.rest,true) : raw;
  const topics=[...new Set([...labels,...cleaned.filter(word=>!word.includes(" "))])].slice(0,12);
  const generic=period && !topics.length && /price|cost|how much|giá|bao nhiêu/iu.test(query.slice(0,2048));
  const aliases=generic ? ["price","pricing","cost","costs","gia",...(period.unit==="month" ? ["monthly","month","mo","thang"] : ["annual","year","yearly","yr","nam"])] : [];
  const words=[...new Set([...topics,...raw,...aliases])].slice(0,12);
  const {subjects:standalone,selling,saleRequest,purchasePlan,buying,priceList,terms:products}=draftPriceSubjects(query,topics);
  const saleOnly=saleRequest && !buying;
  const singlePrice=labels.length===1 && /\b(?:prices?|pricing|costs?|how much)\b/iu.test(query.slice(0,2048));
  const seats=seatsByPlan(query.slice(0,2048),labels);
  const counts=new Set([...seats.values()].flatMap(values=>[...values]));
  const pairs=/[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]/u.test(query.slice(0,2048));
  const unsegmented=/[\u0e80-\u0eff\u1000-\u109f\u1780-\u17ff]/u.test(query.slice(0,2048));
  const subjects=pairs && !labels.length ? thaiSubjects(period?.rest ?? query.slice(0,2048)) : undefined;
  const names=subjects?.size ? topics.filter(word=>/^[a-z]{2,}$/u.test(word) &&
    !["vs","versus","compare","or","and","price","cost"].includes(word) && !requestedCurrencies(word.toUpperCase()).length) : [];
  let readOnlyFallback=false;
  let incomplete:Set<string>|undefined;
  try {
    const pending=await indexPage(owner);
    if (pending) continueIndexing(owner);
    if (labels.length && pending!==false && (pending || scope!=="twin")) incomplete=await prepareLabels(owner,scope,labels);
  } catch {
    // IndexedDB can deny writes at quota while still allowing reads.
    readOnlyFallback=true;
  }
  return access(owner,false,async (_,parts,state)=>{
    if (scope==="twin" && await result(state.get("deletingTwin"))) return [];
    // An unseen revision may supersede an older price.
    const floors=new Map<string,IDBValidKey|undefined>();
    const through=incomplete?.size || readOnlyFallback ? await result(state.get("legacyTerms")) : false;
    async function covered(floor:IDBValidKey|undefined) {
      if (through===false) return true;
      if (!through || !floor) return false;
      if (indexedDB.cmp(through,floor)>=0) return true;
      return await result(parts.getKey(IDBKeyRange.bound(through,floor,true,true)))===undefined;
    }
    for (const prefix of incomplete ?? []) {
      const key=await result(state.get("legacyLabel/"+prefix));
      if (key!==false && !await covered(key)) floors.set(prefix,key);
    }
    // Earlier builds stored an empty title without a currency field.
    // Check indexed declaration words before loading any preceding pages.
    const declaredFiles=new Map<string,Map<string,number>|null>();
    const currencyKeys=new Map<string,[string,number][]>();
    const previousHeading=sheetContextReader((id,first,last)=>
      result(parts.getAll(IDBKeyRange.bound([id,first],[id,last]))),async row=>{
        if (!declaredFiles.has(row.scope)) {
          const tokens=parts.index("tokens");
          const candidates=async (words:string[])=>{
            const lists=await Promise.all(words.map(word=>result(tokens.getAllKeys(row.scope+"/"+word,128))));
            return lists.some(list=>list.length===128) ? null : lists.flat() as [string,number][];
          };
          // "in" is common in ordinary prose. A declaration also needs a
          // currency code on that same page. A capped list cannot exclude a page.
          const markers=await candidates(["in","bang","currency"]);
          const codes=markers?.length===0 ? [] : await candidates(Intl.supportedValuesOf("currency").map(code=>code.toLowerCase()));
          const pages=markers && new Set(markers.map(([id,part])=>id+"/"+part));
          const first=new Map<string,number>();
          for (const [id,part] of codes ?? markers ?? []) {
            if (pages && !pages.has(id+"/"+part)) continue;
            first.set(id,Math.min(first.get(id) ?? part,part));
          }
          declaredFiles.set(row.scope,markers || codes ? first : null);
        }
        const first=declaredFiles.get(row.scope);
        return !first || (first.get(row.id) ?? Infinity)<row.part;
      },async (row,code)=>{
        const key=row.scope+"/"+code;
        let hits=currencyKeys.get(key);
        if (!hits) {
          hits=await result(parts.index("tokens").getAllKeys(key,128)) as [string,number][];
          currencyKeys.set(key,hits);
        }
        if (hits.length===128) return false;
        const prior=hits.filter(([id,part])=>id===row.id && part<row.part);
        return prior.length===1 && prior[0][1]===0;
      });
    const scores = new Map<string,{row:Part; score:number; matches:number}>();
    const salePrices=new Set<Part>();
    const guidance=new Set<Part>();
    const currency=labels.length ? requestedCurrencies(query) : [];
    function add(row: Part, score: number) {
      const key = row.id+"/"+row.part;
      scores.set(key,{row,score:score+(scores.get(key)?.score??0),matches:0});
    }
    for (const audience of scope==="ken" ? ["ken","personal"] : [scope]) {
      let voice: Part | undefined;
      if (!lookupOnly) for (const kind of ["skill","text"]) {
        const range=IDBKeyRange.bound([audience,kind,0,""],[audience,kind,0,"\uffff"]);
        const heads=await recent(parts.index("guidance"),range,kind==="skill" && scope==="twin" ? 1 : 3);
        if (kind==="skill" && scope==="twin" && heads.length) voice={...heads[0]};
        heads.forEach((row,index)=>add(row,kind==="skill" ? (index===0 ? 100 : 5) : 3));
      }
      const terms=words.map(word=>audience+"/"+word);
      for (const term of terms) {
        const qualified=term.includes(" ") && (period || currency.length || seats.size);
        const indexed=await recent(parts.index("tokens"),term,qualified ? 32 : 8);
        for (const row of indexed) add(row,0);
        if (readOnlyFallback && term.includes(" ")) {
          const [prefix,number]=term.split(" ");
          const key=/^\d{2,48}$/.test(number) ? audience+"/"+number : prefix;
          const page=await recent(parts.index("tokens"),key,32);
          if (page.length===32) {
            const floor=[page[31].id,page[31].part];
            const boundary=await result(state.get("legacyLabel/"+prefix));
            if (boundary!==false) {
              const inspected=boundary && indexedDB.cmp(boundary,floor)<0 ? boundary : floor;
              if (!await covered(inspected)) floors.set(term,inspected);
            }
          }
          for (const row of page) {
            if (memoryKeywords(row.text).some(word=>audience+"/"+word===term)) {
              if (!row.terms.includes(term)) row.terms.push(term);
              add(row,0);
            }
          }
        }
      }
      for (const label of labels) {
        const [prefix,code]=label.split(" ");
        const fromPrefix=code.length===1;
        const rows=await recent(parts.index("tokens"),audience+"/"+(fromPrefix ? prefix : code),8);
        for (const part of rows) {
          if (part.scope!==audience || part.sheetHeading==="" && !part.sheetCurrency && !currency.length && !fromPrefix) continue;
          const index=part.part+(fromPrefix ? 1 : 0);
          if (!index) continue;
          const row:Part|undefined=fromPrefix ? await result(parts.get([part.id,index])) : part;
          if (row?.scope!==audience || !row.text.toLowerCase().startsWith(code)) continue;
          const prior:Part|undefined=fromPrefix ? part : await result(parts.get([part.id,index-1]));
          if (prior?.scope!==audience) continue;
          const tail=prior.text.split(/[\n\r\f]/u).at(-1)?.trimStart();
          if (!tail || !/^[\p{L}\p{M}]+[ \t]+$/u.test(tail) || !memoryKeywords(tail+code).includes(label)) continue;
          const context=await previousHeading(row,!!currency.length);
          if (!context.heading && !context.currency) continue;
          const text=tail+row.text;
          const terms=memoryKeywords(text).map(word=>audience+"/"+word);
          if (terms.includes(audience+"/"+label)) add({...row,text,terms},0);
        }
      }
      if (labels.length) for (const {row} of scores.values()) {
        if (row.scope!==audience) continue;
        if (!labels.some(label=>row.terms.includes(audience+"/"+label)) &&
            !(readOnlyFallback && memoryKeywords(row.text).some(term=>labels.includes(term)))) continue;
        const {heading:title,currency:declared}=await previousHeading(row,!!currency.length);
        if (!title && !declared && !/[\n\r\f \t]$/u.test(row.text) && !lastPriceHeading(row.text,"",undefined,undefined,!row.part) &&
            !lastSheetCurrency(row.text,!row.part) && !lastSheetCurrency(row.text.split(/[\n\r\f]/u,1)[0],true)) continue;
        const key=IDBKeyRange.bound([row.id,row.part+1],[row.id,row.part+2]);
        const next:Part[]=await result(parts.getAll(key));
        if (!row.part && !next.length) continue;
        const following=next.filter(item=>item.scope===audience).map(item=>item.text).join("");
        const excerpt=pricePassage(row.text,title,labels,following,declared || undefined,!row.part);
        if (!excerpt) {
          scores.delete(row.id+"/"+row.part);
          continue;
        }
        if (excerpt!==row.text) {
          row.text=excerpt;
          row.terms=memoryKeywords(excerpt).map(word=>audience+"/"+word);
        }
      }
      const normalized=new Map<Part,Set<string>>();
      const sized=new Map<Part,Set<string>>();
      const exceeded=new Set<Part>();
      if (saleOnly && !period && !currency.length && labels.length===1 && seats.has(labels[0])) {
        // A chunk of a longer document could omit a customer or rate qualifier.
        for (const {row} of scores.values()) {
          if (row.scope===audience && row.kind!=="skill" && row.part===0 &&
              exceedsPlanCapacity(row.text,seats.get(labels[0])) && !(await result(parts.get([row.id,1])))) exceeded.add(row);
        }
      }
      const rated=new Set<Part>();
      const possessive=new Set<Part>();
      const spellings=query.slice(0,2048).normalize("NFC").toLowerCase().match(/(?<![\p{L}\p{N}])b[aáàảãạăắằẳẵặâấầẩẫậ]n(?![\p{L}\p{N}])/gu);
      const onlySelling=selling && spellings?.every(word=>word==="bán" || word==="bạn");
      const tableRequested=selling && spellings?.includes("bàn");
      const contains=(row:Part,word:string)=>normalized.get(row)?.has(word) ?? row.terms.includes(audience+"/"+word);
      const matched=[...scores.values()].filter(hit=>{
        const {row}=hit;
        if (row.scope!==audience) return false;
        const discard=()=>{ scores.delete(row.id+"/"+row.part); return false; };
        if (saleRequest || purchasePlan || (labels.length===1 && separatePlanPrices(row.text,singlePrice))) {
          const text=recordedPlanText(row.text,labels,true,saleOnly,query);
          if (!text) return discard();
          if (text!==row.text) {
            if (checkSource(row)) return discard();
            row.text=text;
            row.terms=memoryKeywords(text).map(term=>audience+"/"+term);
          }
        }
        if (pairs) {
          const context=new Set(memoryKeywords(row.text));
          if (row.kind==="document" && subjects?.size) {
            const found=thaiSubjects(row.text);
            if (![...subjects].some(word=>found.has(word)) && !names.some(word=>context.has(word))) {
              if (![...subjects].some(word=>word.startsWith("ของ") && found.has(word.slice("ของ".length)))) return discard();
              possessive.add(row);
            }
          }
          normalized.set(row,context);
        }
        if (period && (row.kind!=="skill" || labels.length)) {
          if (generic && !priceEvidence(row.text)) return discard();
          const rate=memoryRate(row.text,period.unit);
          if (rate ? rate.unit!==period.unit : labels.length || !topics.length) return discard();
          const context=new Set(memoryKeywords(rate?.rest ?? row.text));
          if (topics.length && !topics.some(word=>context.has(word))) return discard();
          normalized.set(row,context);
          if (rate) { rated.add(row); hit.matches++; hit.score+=6; }
        }
        if (saleRequest && tableRequested) {
          const text=row.text.normalize("NFC");
          if (!/(?<![\p{L}\p{N}])bàn(?![\p{L}\p{N}])/iu.test(text)) {
            const context=normalized.get(row) ?? new Set(memoryKeywords(text));
            context.delete("ban");
            normalized.set(row,context);
          }
        }
        if (row.kind==="document" && onlySelling && row.terms.includes(audience+"/ban") && !/(?<![\p{L}\p{N}])b[áa]n(?![\p{L}\p{N}])/iu.test(row.text.normalize("NFC"))) {
          const context=normalized.get(row) ?? new Set(memoryKeywords(row.text));
          context.delete("ban");
          if (!labels.length && !topics.some(term=>context.has(term))) return discard();
          normalized.set(row,context);
        }
        if (!labels.length && (selling || priceList) && (row.kind==="document" || priceEvidence(row.text)) &&
            products.length && !products.some(term=>contains(row,term))) return discard();
        if (row.kind==="text" && saleRequest && products.length && !products.some(term=>contains(row,term)) &&
            /(?:lịch họp|\bmeeting\b)/iu.test(row.text.normalize("NFC")) && /\d{1,2}:\d{2}/u.test(row.text) &&
            !priceEvidence(row.text) && !/(?:\b(?:vat|tax|approval)\b|phê duyệt|chỉ cho|giá|chiết khấu)/iu.test(row.text.normalize("NFC"))) return discard();
        if (!labels.length) return row.kind==="skill" || matchesSchedule(row.text,query.slice(0,2048)) || discard();
        const ids=memoryKeywords(row.text).filter(word=>word.includes(" "));
        const present=labels.filter(label=>ids.includes(label));
        if (readOnlyFallback && through!==false && ids.some(id=>!labels.includes(id))) return discard();
        if (!present.length) return discard();
        if (!exceeded.has(row) && !offerSupports(row.text,period?.unit,present,seats,currency,query.slice(0,2048))) return discard();
        const offered=seats.size ? seatsByPlan(row.text,ids,false,seats) : undefined;
        for (const label of present) {
          const token=audience+"/"+label;
          if (!row.terms.includes(token)) row.terms.push(token);
          const key=readOnlyFallback ? token : audience+"/"+label.split(" ")[0];
          if (floors.has(key)) {
            const floor=floors.get(key);
            if (!floor || indexedDB.cmp([row.id,row.part],floor)<0) return discard();
          }
          const requested=seats.get(label);
          const offeredCounts=offered?.get(label);
          if (requested && offeredCounts?.size) {
            if (![...offeredCounts].some(count=>requested.has(count))) return discard();
            if (!sized.has(row)) sized.set(row,new Set());
            sized.get(row)!.add(label);
          }
        }
        return true;
      });
      const preferCompound=possessive.size && matched.some(({row})=>row.kind==="document" && !possessive.has(row));
      const candidates=preferCompound ? matched.filter(({row})=>{
        if (!possessive.has(row)) return true;
        scores.delete(row.id+"/"+row.part);
        return false;
      }) : matched;
      for (const word of topics) {
        if (saleRequest && word==="va") continue;
        if (seats.size && (counts.has(word) || /^(?:seats?|users?|nguoi|dung)$/.test(word))) continue;
        const hits=candidates.filter(({row})=>contains(row,word));
        for (const hit of hits) {
          hit.score+=6+12/hits.length;
          hit.matches++;
        }
      }
      const best=Math.max(0,...candidates.map(hit=>hit.matches));
      if (voice && best && (labels.length || (saleOnly && !scores.has(voice.id+"/"+voice.part)))) {
        const text=draftVoiceCue(voice,saleOnly);
        if (text) {
          const cue={...voice,text,terms:memoryKeywords(text).map(term=>audience+"/"+term)};
          add(cue,100);
          guidance.add(cue);
        }
      }
      if (labels.length) {
        const winners=new Set<Part>();
        for (const label of labels) {
          const matching=candidates.filter(hit=>hit.row.terms.includes(audience+"/"+label));
          if (exceeded.size && matching.some(({row})=>exceeded.has(row))) {
            // The standard price cannot answer an over-capacity request.
            // Keep any independently matched exception alongside the limit.
            for (const {row} of matching) if (exceeded.has(row) || sized.get(row)?.has(label)) winners.add(row);
            continue;
          }
          const conditions=new Set<Part>();
          const unquoted=matching.filter(({row})=>{
            const facts=saleRequest ? row.text : recordedPlanText(row.text,label,false);
            if (facts===undefined) return false;
            if (saleRequest && topics.includes("ban") && row.kind!=="skill") {
              if (priceEvidence(facts)) salePrices.add(row);
              if (hasPlanCondition(facts,label)) conditions.add(row);
            }
            return true;
          });
          const recordedSale=saleRequest && unquoted.some(({row})=>contains(row,"ban") || salePrices.has(row) || conditions.has(row));
          const pool=unquoted.length!==matching.length && (recordedSale || unquoted.some(hit=>/(?:\b(?:polic(?:y|ies)|requires? (?:manager )?approval|approval (?:is )?required|only (?:after|if|when|with))\b|chính sách|cần phê duyệt|chỉ (?:sau|khi))/iu.test(hit.row.text))) ? unquoted : matching;
          const verbCount=(row:Part)=>!saleRequest ? 0 :
            Number(!!onlySelling && contains(row,"ban")) + Number(!saleOnly && contains(row,"mua"));
          const strength=(hit:typeof pool[number])=>
            hit.matches-labels.filter(id=>hit.row.terms.includes(audience+"/"+id)).length-verbCount(hit.row);
          const top=Math.max(0,...pool.map(strength));
          const relevant=pool.filter(hit=>strength(hit)===top);
          const explicit=relevant.some(({row})=>verbCount(row)>0);
          const group=explicit ? relevant.filter(({row})=>
            verbCount(row)>0 || salePrices.has(row) || conditions.has(row)) : relevant;
          const exact=group.filter(hit=>sized.get(hit.row)?.has(label));
          // A seat limit or approval condition can match the count without
          // supplying a quote. Only replace the general rate with an actual price.
          const specific=exact.some(({row})=>priceEvidence(row.text));
          for (const hit of group) if (!specific || sized.get(hit.row)?.has(label) || !priceEvidence(hit.row.text)) winners.add(hit.row);
        }
        for (const {row} of candidates) if (!winners.has(row)) scores.delete(row.id+"/"+row.part);
      } else if (unsegmented && best>=2) {
        for (const {row,matches} of candidates) if (row.kind==="document" && matches<best) scores.delete(row.id+"/"+row.part);
      } else if (best>=3 || (best>=2 && (rated.size || words.length===2 || priceList))) {
        for (const {row,matches} of candidates) {
          if (row.kind==="document" && matches===1 && ![...standalone].some(term=>contains(row,term))) scores.delete(row.id+"/"+row.part);
        }
      }
    }
    const output: MemoryExcerpt[] = [];
    const ids = new Set<string>();
    const sent = new Set<string>();
    let available=MEMORY_CONTEXT_BYTES;
    let wire=MEMORY_WIRE_BYTES-2;
    const templates: {kind:Part["kind"]; terms:Set<string>}[] = [];
    const first: Part[] = [], repeats: Part[] = [];
    for (const {row} of [...scores.values()].sort((a,b)=>
      Number(salePrices.has(b.row))-Number(salePrices.has(a.row)) || b.score-a.score || b.row.id.localeCompare(a.row.id))) {
      const similar = row.terms.length >= 5 && templates.some(({kind,terms}) =>
        kind===row.kind && row.terms.filter(term=>terms.has(term)).length * 5 >= Math.max(terms.size,row.terms.length)*4 &&
        row.terms.every(term=>!/\d/.test(term) || terms.has(term)));
      (similar ? repeats : first).push(row);
      if (!similar && templates.length<5) templates.push({kind:row.kind,terms:new Set(row.terms)});
    }
    const priority=new Set<Part>(salePrices.size ? first.filter(row=>guidance.has(row)) : []);
    if (labels.length>1) for (const label of labels) {
      const match=first.find(row=>row.terms.includes(row.scope+"/"+label)) ?? repeats.find(row=>row.terms.includes(row.scope+"/"+label));
      if (match) priority.add(match);
    }
    for (const row of new Set([...priority,...first,...repeats])) {
      if (available<160 || output.length===5) break;
      const text=row.text;
      if (byteSize(text)>available) continue;
      const item={scope:row.scope,name:row.name,kind:row.kind,text};
      const identity=JSON.stringify(item);
      const bytes=byteSize(identity)+(sent.size ? 1 : 0);
      if (bytes>wire || sent.has(identity) || checkSource(item)) continue;
      wire-=bytes;
      sent.add(identity);
      output.push(item);
      ids.add(row.id);
      available-=byteSize(text);
    }
    selectedFiles.set(output,ids);
    return output;
  });
}

export async function privateTurnOwner(onAccountChange?: () => void) {
  try {
    if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP!=="1") {
      try { if (!localStorage.getItem("startupbot.hasLocalReferences")) return; } catch {}
    }
    return await memoryOwner(onAccountChange);
  } catch { /* The account may be offline. */ }
}

export async function currentReferences(owner: string, scope: MemoryScope, question: string, lookupOnly=false) {
  const excerpts = await recallMemory(owner, scope, question, lookupOnly);
  if (excerpts.length && import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1") {
    if (!await readReferencePermission()) return [];
  }
  return excerpts;
}

export async function forPrivateTurn(scope: MemoryScope, question: string, onAccountChange?: () => void, lookupOnly=false) {
  let changed = false;
  const invalidate = () => {
    if (!changed) onAccountChange?.();
    changed = true;
  };
  const off = window.ogb?.personalAccount?.onChange?.(invalidate);
  try {
    const owner = await privateTurnOwner(invalidate);
    if (!owner || changed) return;
    const excerpts = await currentReferences(owner,scope,question,lookupOnly).catch(() => []);
    const active = await memoryOwner(invalidate).catch(() => undefined);
    if (active !== owner) invalidate();
    if (!excerpts.length || changed || !await referencesStillSaved(owner,excerpts)) return;
    if (!changed) return excerpts;
  } catch { /* Local storage may be unavailable in private browsing. */ }
  finally { off?.(); }
}
