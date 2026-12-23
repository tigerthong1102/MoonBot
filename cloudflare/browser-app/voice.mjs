import {fail, json, readBody} from "./auth.mjs";

// Authorized by the web session and origin checks. Voice never falls back to
// another credential, inherits a chat history, or passes through the workspace.
export const audioLimit = 4 * 1024 * 1024;
const formats = new Map([
  ["audio/webm", ["webm", b => b[0]===26 && b[1]===69 && b[2]===223 && b[3]===163]],
  ["audio/mp4", ["mp4", b => String.fromCharCode(...b.subarray(4,8))==="ftyp"]],
]);
async function clip(request) {
  const mime=request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const format=formats.get(mime);
  if (!format || !request.body || Number(request.headers.get("content-length"))>audioLimit) return;
  const chunks=[], reader=request.body.getReader();
  let size=0;
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    size+=value.length;
    if (size>audioLimit) { await reader.cancel(); return; }
    chunks.push(value);
  }
  const audio=new Blob(chunks,{type:mime});
  if (size<32 || !format[1](new Uint8Array(await audio.slice(0,8).arrayBuffer()))) return;
  const data=new FormData();
  data.set("model","gpt-4o-mini-transcribe");
  data.set("file",audio,"voice."+format[0]);
  const lang=request.headers.get("x-voice-language");
  if (/^[a-z]{2}$/.test(lang)) data.set("language",lang);
  return data;
}

export async function webVoice(request,connections,live,send=(url,init)=>fetch(url,init)) {
  if (request.method!=="POST" || request.headers.get("x-voice-confirm")!=="openai") return fail(400,"Confirm voice service");
  const key=connections.find(c=>c.id==="openai")?.key;
  if (!key) return fail(428,"Connect your OpenAI API key");
  const headers={authorization:"Bearer "+key};
  let body;
  if (live) {
    const data=await readBody(request,48000);
    const sdp=data?.sdp;
    if (typeof sdp!=="string" || !/^v=0\r?\n/.test(sdp) || !/^m=audio /m.test(sdp) ||
        /^m=(?!audio |application )/m.test(sdp)) return fail(422,"Invalid audio offer");
    headers["content-type"]="application/json";
    body=JSON.stringify({session:{model:"gpt-live-1.2",
      instructions:"You are a voice assistant in StartupBot. Speak in the caller's language. This call has no access to files, chats or tools."},
      transport:{type:"webrtc",sdp}});
  } else {
    body=await clip(request);
    if (!body) return fail(422,"Choose a short microphone recording");
  }
  try {
    const res=await send("https://api.openai.com/v1/"+(live?"live/sessions":"audio/transcriptions"),
      {method:"POST",headers,body,redirect:"manual",signal:AbortSignal.timeout(30000)});
    if (res.ok) {
      const result=await res.json();
      if (live && typeof result?.transport?.sdp==="string" && result.transport.sdp.startsWith("v=0"))
        return json({sdp:result.transport.sdp});
      if (!live && typeof result?.text==="string" && result.text.length<=60000)
        return json({text:result.text.trim()});
    }
    if ([401,403,429].includes(res.status)) return fail(res.status===429?429:403,"Check OpenAI access and usage");
  } catch { /* Never retry an uncertain, billable request. */ }
  return fail(502,"Could not complete the voice request");
}
