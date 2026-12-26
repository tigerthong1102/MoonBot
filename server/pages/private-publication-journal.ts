import {createHash} from "node:crypto";
import {readFileSync,statSync} from "node:fs";
import {dirname} from "node:path";
import {syncDirectory,writeFileAtomic} from "../atomic.ts";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH=/^[a-f0-9]{64}$/,PAGE=/^[a-f0-9]{32}$/;
type Entry={id:string;source:string;manifest:string;pageId:string;state:"reserved"|"published"};
/** Durable owner-local reservation. No bytes, title, URL or credential. Corruption fails closed. */
export function privatePublicationJournal(path:string){
  function read():Entry[]{
    try{
      if(statSync(path).size>2_000_000)throw Error("journal bound");
      const x=JSON.parse(readFileSync(path,"utf8")) as {version?:unknown;entries?:Entry[]};
      if(x.version!==1||!Array.isArray(x.entries)||x.entries.length>4096||x.entries.some(e=>!e||!UUID.test(e.id)||!HASH.test(e.source)||!HASH.test(e.manifest)||!PAGE.test(e.pageId)||!["reserved","published"].includes(e.state)))throw Error("invalid journal");
      return x.entries;
    }catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return [];throw e;}
  }
  function save(entries:Entry[]){writeFileAtomic(path,JSON.stringify({version:1,entries}),{mode:0o600});syncDirectory(dirname(path));}
  return {
    reserve(id:string,bot:string,source:string,manifest:string,pageId:string){
      if(!UUID.test(id)||!HASH.test(manifest)||!PAGE.test(pageId))throw Error("invalid reservation");
      const entries=read(),key=createHash("sha256").update(JSON.stringify([bot,source])).digest("hex");
      const prior=entries.find(e=>e.id===id||e.source===key||e.pageId===pageId);
      if(prior)return prior.state==="reserved"?"uncertain" as const:"blocked" as const;
      if(entries.length>=4096)return "blocked" as const;
      save([...entries,{id,source:key,manifest,pageId,state:"reserved"}]);return "reserved" as const;
    },
    complete(id:string){const entries=read(),e=entries.find(e=>e.id===id);if(!e||e.state!=="reserved")throw Error("missing reservation");e.state="published";save(entries);}
  };
}
