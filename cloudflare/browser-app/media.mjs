import catalog from "../../shared/browser-media.json" with {type:"json"};
import {fail,json,readBody} from "./auth.mjs";

const bases={
  openai:"https://api.openai.com/v1", grok:"https://api.grok.com/v1",
  gemini:"https://generativelanguage.googleapis.com/v1beta", openrouter:"https://openrouter.ai/api/v1",
};
const jobId=value=>typeof value==="string" && /^[\w-]{1,200}$/.test(value);
function image(provider,model,prompt) {
  if(provider==="gemini")return ["/models/"+model+":generateContent",{
    contents:[{parts:[{text:prompt}]}],generationConfig:{responseModalities:["TEXT","IMAGE"]}}];
  if(provider==="openrouter")return ["/chat/completions",{model,messages:[{role:"user",content:prompt}],modalities:["image","text"]}];
  return ["/images/generations",{model,prompt,n:1,...(provider==="grok"?{response_format:"b64_json"}:{})}];
}
function imageResult(provider,result) {
  const bytes=provider==="gemini"?result.candidates?.[0]?.content?.parts?.find(p=>p.inlineData)?.inlineData?.data:
    provider==="openrouter"?result.choices?.[0]?.message?.images?.[0]?.image_url?.url?.match(/^data:image\/(?:png|jpeg|webp);base64,(.+)$/)?.[1]:
    result.data?.[0]?.b64_json;
  if(typeof bytes!=="string"||bytes.length>12*1024*1024)throw Error();
  const mime=bytes.startsWith("iVBORw0KGgo")?"png":bytes.startsWith("/9j/")?"jpeg":bytes.startsWith("UklGR")?"webp":null;
  if(!mime||!/^[+/a-zA-Z0-9]+={0,2}$/.test(bytes))throw Error();
  return json({src:"data:image/"+mime+";base64,"+bytes});
}
function clip(provider,model,prompt) {
  if(provider==="gemini")return ["/interactions",{model,input:[{type:"text",text:prompt}],
    response_format:{type:"video",aspect_ratio:"16:9",duration:"5s",resolution:"720p",delivery:"uri"},store:true}];
  return [provider==="grok"?"/videos/generations":"/videos",{model,prompt,duration:5,resolution:"720p",aspect_ratio:"16:9"}];
}
function accepted(provider,result) {
  const job=provider==="grok"?result.request_id:provider==="gemini"?
    result.steps?.flatMap(s=>Array.isArray(s.content)?s.content:[]).find(p=>p.type==="video")?.uri?.split("?")[0].match(/\/files\/([\w-]+)$/)?.[1]:
    result.id??result.polling_url?.match(/\/videos\/([\w-]+)$/)?.[1];
  if(!jobId(job))throw Error();
  return json({job},202);
}
// Only fetch provider-issued clip addresses. Never forward a bearer token to a
// signed CDN or follow a redirect. Do not record links or media in chat history.
async function poll(provider,job,keyed) {
  const path=(provider==="gemini"?"/files/":"/videos/")+job;
  const status=await keyed(path);
  if(!status.ok)throw Error();
  const data=await readBody(status);
  const state=data?.status??data?.state;
  if(["failed","FAILED","canceled","cancelled","expired","error"].includes(state))return fail(422,"Clip unavailable");
  if(!["done","completed","ACTIVE"].includes(state)){
    if(!state)throw Error();
    return json({job},202);
  }
  let response;
  if(provider==="gemini") response=await keyed(path+":download?alt=media");
  else if(provider==="openrouter"){
    const url=new URL(data.unsigned_urls[0]);
    if(url.origin!=="https://openrouter.ai"||url.pathname!=="/api/v1"+path+"/content")throw Error();
    response=await keyed(path+"/content"+url.search);
  } else {
    const url=new URL(data.video.url);
    if(url.protocol!=="https:"||url.port||url.username||url.password||!url.hostname.endsWith(".x.ai"))throw Error();
    response=await fetch(url,{redirect:"manual",signal:AbortSignal.timeout(45000)});
  }
  if(!response.ok||!/^video\/mp4(?:;|$)/i.test(response.headers.get("content-type")??""))throw Error();
  return new Response(response.body,{headers:{"content-type":"video/mp4","cache-control":"private, no-store","x-content-type-options":"nosniff"}});
}
export async function media(data,connections) {
  const choice=catalog.find(m=>m.id===data?.provider&&m.model===data?.model&&m.type===data?.type);
  if(!choice)return fail(400,"Unknown media model");
  const {id,model,type}=choice;
  const current=connections.find(c=>c.id===id);
  if(!current)return fail(428,"Connect the provider first");
  const headers={"content-type":"application/json",...(id==="gemini"?{"x-goog-api-key":current.key}:{authorization:"Bearer "+current.key})};
  const keyed=(path,body)=>fetch(bases[id]+path,{headers,method:body?"POST":"GET",redirect:"manual",
    signal:AbortSignal.timeout(240000),body:body?JSON.stringify(body):undefined});
  try {
    if("job" in data) {
      if(type!=="video"||!jobId(data.job))return fail(400,"Invalid job");
      return await poll(id,data.job,keyed);
    }
    const prompt=typeof data.prompt==="string"?data.prompt.trim():"";
    if(data.confirmed!==true||!prompt||prompt.length>4000)return fail(400,"Check prompt and confirm");
    const response=await keyed(...(type==="image"?image:clip)(id,model,prompt));
    if(!response.ok){
      await response.body?.cancel();
      return fail(response.status===429?429:422,"Generation request declined");
    }
    const result=await readBody(response,14*1024*1024);
    return type==="image"?imageResult(id,result):accepted(id,result);
  } catch {
    return fail(502,"No confirmed result. Check provider usage before starting another request.");
  }
}
