import {fromPairedDevice,type RequestAuth} from "../request-auth.ts";
import {PASS,type RouteHandler} from "./pass.ts";
import {PageReviewError,type createPagePublicationRequests} from "../pages/publication-requests.ts";
type Queue=ReturnType<typeof createPagePublicationRequests>;
const singleOwner=(a:RequestAuth)=>a.kind==="loopback"&&a.desktopOwner===true&&a.desktopViewer===true&&!a.companionDevice&&a.trust!=="service";
const paired=(a:RequestAuth)=>a.kind==="loopback"&&a.trust!=="service"&&!a.desktopOwner&&!a.desktopMain&&a.companionDevice&&/^[\w-]{1,128}$/.test(a.companionDevice)?a.companionDevice:null;
export function createPagePublicationRequestRoutes(queue:Queue,refreshProof?:()=>Promise<boolean>,publishing=false):RouteHandler{
  const root=publishing?"/api/local/private-page-publication":"/api/local/page-publication-review",suffix=publishing?"private-page-publication-requests":"page-publication-requests";
  const DEVICE=new RegExp("^"+root+"/devices/([\\w-]{1,128})$"),VIEW=new RegExp("^"+root+"/requests/([a-f0-9-]{36})$","i"),REVIEW=new RegExp("^"+root+"/requests/([a-f0-9-]{36})/"+(publishing?"publish":"review")+"$","i"),PREVIEW=new RegExp("^"+root+"/requests/([a-f0-9-]{36})/preview$","i");
  const PAGE=new RegExp("^/api/companion/threads/([\\w-]{1,128})/messages/([\\w-]{1,128})/"+suffix+"$"),RECEIPT=new RegExp("^/api/companion/"+suffix+"/([a-f0-9-]{36})$","i");
  const bursts=new Map<string,{at:number;n:number}>();
  return async({path,method,url,auth,req,res,readBody,json})=>{
    const target=PAGE.exec(path),receipt=RECEIPT.exec(path),device=DEVICE.exec(path),review=REVIEW.exec(path),view=VIEW.exec(path),preview=publishing?PREVIEW.exec(path):null;
    if(!target&&!receipt&&!device&&!review&&!view&&!preview&&path!==root)return PASS;
    res.setHeader("Cache-Control","private, no-store");if(url.search||!refreshProof)return json(res,404,{error:"not_found"});
    const phone=target||receipt?paired(auth):null;
    if((target||receipt)?!phone:!singleOwner(auth)||fromPairedDevice(req,auth))return json(res,404,{error:"not_found"});
    if(phone){if(!queue.potential(phone))return json(res,404,{error:"not_found"});const now=Date.now();for(const [k,b] of bursts)if(b.at+60000<=now)bursts.delete(k);
      const b=bursts.get(phone)??{at:now,n:0};if((!bursts.has(phone)&&bursts.size>=128)||++b.n>48)return json(res,429,{error:"request_limit"});bursts.set(phone,b);}
    const abort=new AbortController(),close=()=>abort.abort();res.once("close",close);
    try{
      if(method!=="GET"&&method!=="POST")return json(res,405,{error:"method_not_allowed"});
      let body:unknown;if(method==="POST"){if(req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase()!=="application/json")return json(res,415,{error:"json_required"});body=await readBody(req,1024);}
      if(res.destroyed||!await refreshProof())return json(res,404,{error:"not_found"});if(res.destroyed||abort.signal.aborted)return;
      if(target&&phone)return method==="GET"?json(res,200,queue.eligible(phone,target[1]!,target[2]!)):json(res,202,queue.enqueue(phone,target[1]!,target[2]!,body));
      if(receipt&&phone&&method==="GET")return json(res,200,queue.get(phone,receipt[1]!));
      if(device){if(method==="GET")return json(res,200,queue.grantState(device[1]!));const b=body as Record<string,unknown>|null;
        if(!b||typeof b!=="object"||Array.isArray(b)||Object.keys(b).length!==1||typeof b.enabled!=="boolean")return json(res,400,{error:"invalid_grant"});return json(res,200,{enabled:await queue.changeGrant(device[1]!,b.enabled,abort.signal)});}
      if(view&&method==="GET")return json(res,200,queue.view(view[1]!));if(preview&&method==="GET")return json(res,200,queue.preview(preview[1]!));if(path===root&&method==="GET")return json(res,200,{requests:queue.pending()});
      if(review&&method==="POST"){if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).length!==0)return json(res,400,{error:"invalid_request"});return json(res,200,await queue.review(review[1]!,abort.signal));}
      return json(res,405,{error:"method_not_allowed"});
    }catch(e){if(res.destroyed)return;if(e instanceof PageReviewError)return json(res,e.status,{error:e.code});return json(res,503,{error:"review_unavailable"});}
    finally{res.removeListener("close",close);}
  };
}
