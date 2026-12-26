import {randomUUID} from "node:crypto";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,it,expect,vi,afterEach} from "vitest";
import {createPublishedPages} from "./service.ts";
const dirs:string[]=[];afterEach(()=>{for(const p of dirs.splice(0))rmSync(p,{recursive:true,force:true});});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),"private-publication-test-"));dirs.push(dir);
  const network=vi.fn<typeof fetch>(async()=>{throw Error("provider forbidden")});
  const open=()=>createPublishedPages({dataDir:dir,cloudHome:null,patch:()=>{},fetch:network,pageOrigin:()=>"http://127.0.0.1:1"});
  const service=open(),bytes=Buffer.from("<p>Private fixture</p>"),post=vi.fn(()=>true),input={id:randomUUID(),botId:"bot",threadId:"t",messageId:"m",prepare:vi.fn(async()=>({title:"Fixture",manifest:"a".repeat(64),file:bytes,stillAuthorized:()=>true})),post};
  return {dir,open,service,bytes,post,network,input,journal:join(dir,"private-page-publications.json")};
}
describe("recovered guarded private publisher",()=>{
  it("actual durable private bytes and URL-free card, never contact provider",async()=>{
    const f=fixture();expect(await f.service.publisher.publishPrivateNew(f.input)).toBe("published");
    const r=f.service.store.list()[0]!;expect(r.visibility).toBe("owner");expect(f.service.files.read(r.pageId,"")).toEqual(f.bytes);
    expect(f.post).toHaveBeenCalledWith({state:"live",title:"Fixture",pageId:r.pageId,visibility:"owner"});
    const j=JSON.parse(readFileSync(f.journal,"utf8"));expect(j.entries[0]).toMatchObject({id:f.input.id,pageId:r.pageId,state:"published"});expect(JSON.stringify(j)).not.toMatch(/http|Fixture|\/api\//);
    expect(f.open().store.get(r.pageId)?.visibility).toBe("owner");expect(await f.open().publisher.publishPrivateNew(f.input)).toBe("stale");expect(f.network).not.toHaveBeenCalled();
  });
  it("rechecks simultaneous revocation at await scheduling boundary",async()=>{
    const f=fixture();let live=true;const result=await f.service.publisher.publishPrivateNew({...f.input,prepare:async()=>{const p=await f.input.prepare();queueMicrotask(()=>live=false);return {...p,stillAuthorized:()=>live};}});
    expect(result).toBe("stale");expect(f.service.store.list()).toEqual([]);expect(f.post).not.toHaveBeenCalled();expect(f.network).not.toHaveBeenCalled();
  });
  it("same source lock denies a second creation or an existing Share target",async()=>{
    const f=fixture();let release!:()=>void;const hold=new Promise<void>(r=>release=r);
    const one=f.service.publisher.publishPrivateNew({...f.input,prepare:async()=>{await hold;return f.input.prepare();}}),two=f.service.publisher.publishPrivateNew({...f.input,id:randomUUID()});
    release();expect(await Promise.all([one,two])).toEqual(["published","stale"]);expect(f.service.store.list()).toHaveLength(1);
    const manual=await f.service.publisher.publishFiles({botId:"bot",threadId:"t",source:"app:t/m2",title:"Existing",files:[{path:"index.html",data:f.bytes}],visibility:"owner",post:()=>null});
    expect(manual.status).toBe(200);expect(await f.service.publisher.publishPrivateNew({...f.input,id:randomUUID(),messageId:"m2"})).toBe("stale");expect(f.network).not.toHaveBeenCalled();
  });
  it("reserve survives failure before files and restart; ambiguous result never retries",async()=>{
    const f=fixture();vi.spyOn(f.service.files,"save").mockImplementationOnce(()=>{throw Error("disk failure");});
    expect(await f.service.publisher.publishPrivateNew(f.input)).toBe("uncertain");expect(JSON.parse(readFileSync(f.journal,"utf8")).entries[0].state).toBe("reserved");
    expect(await f.open().publisher.publishPrivateNew({...f.input,id:randomUUID()})).toBe("uncertain");expect(f.open().store.list()).toEqual([]);expect(f.network).not.toHaveBeenCalled();
  });
  it("missing patch after private commit remains uncertain, manual removal never repeats it",async()=>{
    const f=fixture();expect(await f.service.publisher.publishPrivateNew({...f.input,post:()=>false})).toBe("uncertain");
    const fresh=f.open(),r=fresh.store.list()[0]!;expect(fresh.files.read(r.pageId,"")).toEqual(f.bytes);
    expect((await fresh.publisher.unpublish({pageId:r.pageId})).status).toBe(200);expect(await f.open().publisher.publishPrivateNew({...f.input,id:randomUUID()})).toBe("uncertain");expect(f.network).not.toHaveBeenCalled();
  });
  it("corrupt journal denies storage",async()=>{const f=fixture();writeFileSync(f.journal,"bad");expect(await f.service.publisher.publishPrivateNew(f.input)).toBe("uncertain");expect(f.service.store.list()).toEqual([]);expect(f.network).not.toHaveBeenCalled();});
});
