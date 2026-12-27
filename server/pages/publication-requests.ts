// Separate queues for review-only V1 and guarded owner-private V2; no external destination or credential.
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY=/^[a-zA-Z0-9_-]{1,128}$/;
const DIGEST=/^[a-f0-9]{64}$/;
const TTL=600_000;
export type Target="owner"|"public";
export type ReviewState="pending"|"reviewing"|"reviewed"|"executing"|"published"|"failed"|"uncertain"|"declined"|"expired"|"revoked"|"stale";
type Input={requestId:string;expectedRev:number;expectedDoc:string;visibility:Target;expectedManifest?:string};
export type PageForReview={source:"html";bot:string;title:string;doc:string;rev:number;live?:boolean;blocked?:boolean;folder?:string;published?:boolean;files:readonly {path:string;data:Uint8Array}[]};
type Pair={device:string;enrollment:string;stream:string};
type Grant={scope:string;enrollment:string;id:string};
type Row={id:string;scope:string;device:string;enrollment:string;grant_id:string;stream:string;request_key:string;thread:string;message:string;bot:string;rev:number;doc:string;visibility:Target;manifest:string;title:string;bytes:number;expires_at:number;state:ReviewState};
export type RequestReceipt={id:string;state:ReviewState;visibility:Target;rev:number;expiresAt:number};
export type OwnerReviewCard=RequestReceipt&{thread:string;message:string;bot:string;device:string;title:string;bytes:number;doc:string;manifest:string};
export class PageReviewError extends Error {readonly status:400|404|409|429;readonly code:string;constructor(status:400|404|409|429,code:string){super(code);this.status=status;this.code=code;}}
const deny=():never=>{throw new PageReviewError(404,"not_found");};
const conflict=():never=>{throw new PageReviewError(409,"request_changed");};
function input(v:unknown,publishing:boolean):v is Input{
  if(!v||Array.isArray(v)||typeof v!=="object")return false;
  const b=v as Record<string,unknown>;
  return Object.keys(b).length===(publishing?5:4)&&typeof b.requestId==="string"&&UUID.test(b.requestId)&&typeof b.expectedRev==="number"&&Number.isSafeInteger(b.expectedRev)&&b.expectedRev>=0&&typeof b.expectedDoc==="string"&&DIGEST.test(b.expectedDoc)&&(publishing?b.visibility==="owner"&&typeof b.expectedManifest==="string"&&DIGEST.test(b.expectedManifest):b.visibility==="owner"||b.visibility==="public");
}
function freeze(p:PageForReview|undefined){
  if(!p||p.source!=="html"||p.live||p.blocked||p.folder||p.published||!KEY.test(p.bot)||!DIGEST.test(p.doc)||!Number.isSafeInteger(p.rev)||p.rev<0||typeof p.title!=="string"||!p.title.trim()||[...p.title].length>80||/[\p{Cc}\p{Cf}]/u.test(p.title)||p.files.length!==1)return;
  const f=p.files[0];if(!f||f.path!=="index.html"||!(f.data instanceof Uint8Array)||f.data.length<1||f.data.length>1_048_576)return;
  const bytes=f.data.length,content=createHash("sha256").update(f.data).digest("hex");
  const manifest=createHash("sha256").update(JSON.stringify([1,p.bot,p.doc,p.rev,p.title,"index.html",bytes,content])).digest("hex");
  return {bot:p.bot,doc:p.doc,rev:p.rev,title:p.title,bytes,manifest};
}
const receipt=(r:Row):RequestReceipt=>({id:r.id,state:r.state,visibility:r.visibility,rev:r.rev,expiresAt:r.expires_at});
const card=(r:Row):OwnerReviewCard=>({...receipt(r),thread:r.thread,message:r.message,bot:r.bot,device:r.device,title:r.title,bytes:r.bytes,doc:r.doc,manifest:r.manifest});
export const PAGE_REVIEW_SCHEMA="CREATE TABLE IF NOT EXISTS page_review_request(id TEXT PRIMARY KEY,scope TEXT NOT NULL,device TEXT NOT NULL,enrollment TEXT NOT NULL,grant_id TEXT NOT NULL,stream TEXT NOT NULL,request_key TEXT NOT NULL,thread TEXT NOT NULL,message TEXT NOT NULL,bot TEXT NOT NULL,rev INTEGER NOT NULL,doc TEXT NOT NULL,visibility TEXT NOT NULL,manifest TEXT NOT NULL,title TEXT NOT NULL,bytes INTEGER NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL,UNIQUE(scope,device,enrollment,request_key)); CREATE INDEX IF NOT EXISTS page_review_pending ON page_review_request(scope,state,expires_at)";
/** Authority comes from the supervised sidecar and desktop, not phone input or an HTTP header. */
export function createPagePublicationRequests(deps:{db:DatabaseSync;scope():string|undefined;pair(device:string):Pair|undefined;enrollment?(device:string):string|undefined;page(thread:string,message:string):PageForReview|undefined;peek?(thread:string,message:string):Pick<PageForReview,"doc"|"rev"|"title"|"bot">|undefined;now?():number;confirm(payload:Readonly<{operation:"grant"|"review"|"grant-private"|"publish-private";device:string;card?:OwnerReviewCard}>,signal:AbortSignal):Promise<boolean>;fresh?():Promise<boolean>;
  execute?(card:OwnerReviewCard,authorize:()=>Promise<{title:string;manifest:string;file:Uint8Array;stillAuthorized:()=>boolean}|undefined>):Promise<"published"|"stale"|"failed"|"uncertain">}){
  const {db}=deps,now=deps.now??Date.now,grants=new Map<string,Grant>(),dialogs=new Set<string>(),publishing=!!deps.execute,previewed=new Map<string,string>();
  db.exec(PAGE_REVIEW_SCHEMA);
  db.prepare("UPDATE page_review_request SET state='revoked' WHERE state IN ('pending','reviewing')").run();
  db.prepare("UPDATE page_review_request SET state='uncertain' WHERE state='executing'").run();
  const row=(id:string)=>db.prepare("SELECT * FROM page_review_request WHERE id=?").get(id) as Row|undefined;
  const set=(id:string,state:ReviewState,from:ReviewState)=>db.prepare("UPDATE page_review_request SET state=? WHERE id=? AND state=?").run(state,id,from).changes===1;
  const frozen=(p:PageForReview|undefined)=>{
    const f=freeze(p);if(f&&publishing){const data=Buffer.from(p!.files[0]!.data);
      if(!data.equals(Buffer.from(data.toString("utf8")))||f.title.includes("://")||/\/api\/(?:published-pages|owner-page-files)\/|omb_page_code=/iu.test(f.title))return;}
    return f;
  };
  function current(device:string){
    const scope=deps.scope(),p=deps.pair(device),g=grants.get(device);
    if(!scope||!KEY.test(device)||!p||p.device!==device||!KEY.test(p.stream)||!DIGEST.test(p.enrollment)||!g||g.scope!==scope||g.enrollment!==p.enrollment)return;
    return {scope,p,g};
  }
  function refresh(r:Row,metadata=false):Row{
    if(r.state!=="pending"&&r.state!=="reviewing")return r;
    let state:ReviewState=r.state;const a=current(r.device);
    if(r.expires_at<=now())state="expired";
    else if(!a||a.scope!==r.scope||a.g.id!==r.grant_id||a.p.enrollment!==r.enrollment||a.p.stream!==r.stream)state="revoked";
    else if(metadata&&deps.peek){const p=deps.peek(r.thread,r.message);if(!p||p.bot!==r.bot||p.doc!==r.doc||p.rev!==r.rev||p.title!==r.title)state="stale";}
    else if(frozen(deps.page(r.thread,r.message))?.manifest!==r.manifest)state="stale";
    if(state!==r.state)set(r.id,state,r.state);return row(r.id)!;
  }
  function scoped(r:Row|undefined,device:string){
    const a=current(device);if(!a||!r||r.scope!==a.scope||r.device!==device||r.enrollment!==a.p.enrollment||r.grant_id!==a.g.id)return deny();return refresh(r);
  }
  const owner=()=>deps.scope()||deny();
  function sweep(t=now()){
    db.prepare("UPDATE page_review_request SET state='expired' WHERE state IN ('pending','reviewing') AND expires_at<=?").run(t);
    db.prepare("DELETE FROM page_review_request WHERE expires_at<?").run(t-86_400_000);for(const id of previewed.keys())if(!row(id))previewed.delete(id);
  }
  return {
    eligible(device:string,thread:string,message:string){
      if(!current(device)||!KEY.test(thread)||!KEY.test(message))return deny();const p=frozen(deps.page(thread,message));if(!p)return deny();return {doc:p.doc,rev:p.rev,title:p.title,...(publishing?{manifest:p.manifest}:{})};
    },
    potential(device:string){return !!grants.get(device)?.scope;},
    granted(device:string){return !!current(device);},
    grantState(device:string){
      const scope=owner(),g=grants.get(device),p=deps.pair(device),enrollment=deps.enrollment?.(device)??p?.enrollment;
      return {enabled:!!g&&g.scope===scope&&g.enrollment===enrollment,connected:!!p};
    },
    async changeGrant(device:string,enabled:boolean,signal:AbortSignal){
      const scope=owner();if(!KEY.test(device))return deny();
      if(!enabled){grants.delete(device);db.prepare("UPDATE page_review_request SET state='revoked' WHERE device=? AND scope=? AND state IN ('pending','reviewing')").run(device,scope);return false;}
      const p=deps.pair(device);if(!p||p.device!==device||!DIGEST.test(p.enrollment)||!KEY.test(p.stream))return deny();
      if(current(device))return true;if(dialogs.has(device)||signal.aborted)return conflict();
      const version=randomUUID(),enrollment=p.enrollment,stream=p.stream;grants.set(device,{scope:"",enrollment:"",id:version});dialogs.add(device);
      try{
        const ok=await deps.confirm({operation:publishing?"grant-private":"grant",device},signal),latest=deps.pair(device);
        if(!ok||signal.aborted||deps.scope()!==scope||latest?.device!==device||latest.enrollment!==enrollment||latest.stream!==stream||grants.get(device)?.id!==version)return false;
        grants.set(device,{scope,enrollment,id:randomUUID()});return true;
      }finally{dialogs.delete(device);if(grants.get(device)?.id===version)grants.delete(device);}
    },
    enqueue(device:string,thread:string,message:string,value:unknown):RequestReceipt{
      const a=current(device);if(!a)return deny();if(!KEY.test(thread)||!KEY.test(message)||!input(value,publishing))throw new PageReviewError(400,"invalid_request");
      const key=value.requestId.toLowerCase(),old=db.prepare("SELECT * FROM page_review_request WHERE scope=? AND device=? AND enrollment=? AND request_key=?").get(a.scope,device,a.p.enrollment,key) as Row|undefined;
      if(old){if(old.grant_id!==a.g.id||old.thread!==thread||old.message!==message||old.rev!==value.expectedRev||old.doc!==value.expectedDoc||old.visibility!==value.visibility||(publishing&&old.manifest!==value.expectedManifest))return conflict();return receipt(scoped(old,device));}
      const p=frozen(deps.page(thread,message));if(!p)return deny();if(p.rev!==value.expectedRev||p.doc!==value.expectedDoc||(publishing&&p.manifest!==value.expectedManifest))return conflict();
      const t=now();sweep(t);
      if(Number(db.prepare("SELECT count(*) AS n FROM page_review_request").get()!.n)>=1024||Number(db.prepare("SELECT count(*) AS n FROM page_review_request WHERE scope=? AND device=? AND expires_at>?").get(a.scope,device,t)!.n)>=8)throw new PageReviewError(429,"request_limit");
      const id=randomUUID();db.prepare("INSERT INTO page_review_request VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id,a.scope,device,a.p.enrollment,a.g.id,a.p.stream,key,thread,message,p.bot,p.rev,p.doc,value.visibility,p.manifest,p.title,p.bytes,t+TTL,"pending");return receipt(row(id)!);
    },
    get(device:string,id:string){sweep();return receipt(scoped(UUID.test(id)?row(id):undefined,device));},
    view(id:string){
      sweep();const r=UUID.test(id)?row(id):undefined,scope=owner();if(!r||scope!==r.scope||(r.state!=="pending"&&r.state!=="reviewed"))return deny();
      const a=current(r.device);if(!a||a.g.id!==r.grant_id||a.p.stream!==r.stream||a.p.enrollment!==r.enrollment||r.expires_at<=now()||frozen(deps.page(r.thread,r.message))?.manifest!==r.manifest)return deny();return card(r);
    },
    preview(id:string){
      if(!publishing)return deny();const c=this.view(id),p=deps.page(c.thread,c.message),f=frozen(p);
      if(!p||!f||f.manifest!==c.manifest)return deny();previewed.set(id,c.manifest);return {...c,html:Buffer.from(p.files[0]!.data).toString("utf8")};
    },
    pending(){
      const list=db.prepare("SELECT * FROM page_review_request WHERE scope=? AND state IN ('pending','reviewing') ORDER BY expires_at,id LIMIT 64").all(owner()) as Row[];
      return list.map(r=>refresh(r,true)).filter(r=>r.state==="pending"||r.state==="reviewing").map(card);
    },
    async review(id:string,signal:AbortSignal):Promise<RequestReceipt>{
      const scope=owner();let r=UUID.test(id)?row(id):undefined;if(!r||r.scope!==scope)return deny();r=refresh(r);
      if(publishing&&previewed.get(id)!==r.manifest)return conflict();
      if(r.state!=="pending"||signal.aborted||!set(id,"reviewing","pending"))return conflict();
      previewed.delete(id);
      let approved=false;try{approved=await deps.confirm({operation:publishing?"publish-private":"review",device:r.device,card:card(r)},signal);}catch{}
      const nextRow=row(id);if(!nextRow)return conflict();const next=refresh(nextRow);
      if(next.scope!==deps.scope()||next.state!=="reviewing")return conflict();
      if(!approved||signal.aborted){set(id,"declined","reviewing");return receipt(row(id)!);}
      if(!publishing||!deps.execute){set(id,"reviewed","reviewing");return receipt(row(id)!);}
      if(!set(id,"executing","reviewing"))return conflict();
      const exactCurrent=()=>{
        const active=row(id),a=current(next.device);if(signal.aborted||!active||active.state!=="executing"||next.expires_at<=now()||!a||a.scope!==next.scope||a.g.id!==next.grant_id||a.p.enrollment!==next.enrollment||a.p.stream!==next.stream)return;
        const p=deps.page(next.thread,next.message),f=frozen(p);if(!p||!f||f.manifest!==next.manifest)return;return {p,f};
      };
      const authorize=async()=>{
        if(signal.aborted||!deps.fresh||!await deps.fresh())return;const v=exactCurrent();if(!v)return;
        return {title:v.f.title,manifest:v.f.manifest,file:Buffer.from(v.p.files[0]!.data),stillAuthorized:()=>!!exactCurrent()};
      };
      let result:"published"|"stale"|"failed"|"uncertain"="uncertain";try{result=await deps.execute(card(next),authorize);}catch{}
      set(id,result,"executing");return receipt(row(id)!);
    },
  };
}
