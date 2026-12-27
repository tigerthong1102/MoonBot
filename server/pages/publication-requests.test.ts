import {DatabaseSync} from "node:sqlite";
import {randomUUID} from "node:crypto";
import {afterEach,describe,it,expect,vi} from "vitest";
import {createPagePublicationRequests,type PageForReview} from "./publication-requests.ts";
const dbs:DatabaseSync[]=[];afterEach(()=>{for(const d of dbs.splice(0))d.close();});
const sig=()=>new AbortController().signal;
function fixture(){
  const db=new DatabaseSync(":memory:");dbs.push(db);
  let scope="scopeA",now=1000,page:PageForReview|undefined={source:"html",bot:"bot",title:"Fixture",doc:"a".repeat(64),rev:3,files:[{path:"index.html",data:Buffer.from("<p>Fixture</p>")}]};
  const pair={device:"phone",enrollment:"b".repeat(64),stream:"one"},confirm=vi.fn<Parameters<typeof createPagePublicationRequests>[0]["confirm"]>(async()=>true);
  const deps={db,scope:()=>scope,pair:(d:string)=>d==="phone"?pair:undefined,page:(t:string,m:string)=>t==="t"&&m==="m"?page:undefined,now:()=>now,confirm};
  const q=createPagePublicationRequests(deps),request={requestId:randomUUID(),expectedRev:3,expectedDoc:"a".repeat(64),visibility:"owner"};
  return {q,db,deps,request,pair,confirm,enable:()=>q.changeGrant("phone",true,sig()),submit:(r:unknown=request)=>q.enqueue("phone","t","m",r),change:(n:PageForReview|undefined)=>page=n,source:()=>page!,scope:(s:string)=>scope=s,tick:(ms:number)=>now+=ms};
}
describe("recovered local request-only queue",()=>{
  it("off by default, exact idempotent request, native review, never published",async()=>{
    const f=fixture();expect(()=>f.submit()).toThrow("not_found");await f.enable();const r=f.submit();expect(f.submit()).toEqual(r);expect(f.q.get("phone",r.id).state).toBe("pending");
    expect(()=>f.submit({...f.request,visibility:"public"})).toThrow("request_changed");expect((await f.q.review(r.id,sig())).state).toBe("reviewed");
    expect(()=>f.q.get("other",r.id)).toThrow("not_found");expect(JSON.stringify(f.q.get("phone",r.id))).not.toMatch(/html|https?:|manifest/);expect(f.confirm.mock.calls.map(c=>c[0].operation)).toEqual(["grant","review"]);
  });
  it.each(["bot","doc","rev","title","bytes","folder","live","published","removed"] as const)("stales exact artifact change %s",async key=>{
    const f=fixture();await f.enable();const r=f.submit(),p=f.source();
    if(key==="bot")p.bot="other";if(key==="doc")p.doc="f".repeat(64);if(key==="rev")p.rev++;if(key==="title")p.title="Other";
    if(key==="bytes")p.files=[{path:"index.html",data:Buffer.from("other")}];if(key==="folder")p.folder="other";if(key==="live")p.live=true;if(key==="published")p.published=true;if(key==="removed")f.change(undefined);
    expect(f.q.get("phone",r.id).state).toBe("stale");await expect(f.q.review(r.id,sig())).rejects.toThrow("request_changed");
  });
  it.each(["scope","enrollment","stream","revoke","expiry"] as const)("changes during native gesture deny %s",async key=>{
    const f=fixture();await f.enable();const r=f.submit();let accept!:(v:boolean)=>void;
    f.confirm.mockImplementationOnce(()=>new Promise(ok=>accept=ok));const result=f.q.review(r.id,sig());
    if(key==="scope")f.scope("scopeB");if(key==="enrollment")f.pair.enrollment="c".repeat(64);if(key==="stream")f.pair.stream="two";if(key==="revoke")await f.q.changeGrant("phone",false,sig());if(key==="expiry")f.tick(600_000);
    accept(true);await expect(result).rejects.toThrow("request_changed");
  });
  it("denial and restart never approve/replay",async()=>{
    const f=fixture();await f.enable();const r=f.submit();f.confirm.mockResolvedValueOnce(false);expect((await f.q.review(r.id,sig())).state).toBe("declined");
    const n=f.submit({...f.request,requestId:randomUUID()});const q=createPagePublicationRequests(f.deps);expect(q.granted("phone")).toBe(false);expect(()=>q.get("phone",n.id)).toThrow("not_found");expect(q.pending()).toEqual([]);
  });
});
