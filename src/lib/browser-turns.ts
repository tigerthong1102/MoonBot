import { useEffect, useRef, useState, useSyncExternalStore } from "react";

// Only a turn actually submitted in this document can release a waiting draft.
// No polling, persistent outbox, or resubmission after reload or network loss.
type Turn={session:string;sendId?:string;stopping?:boolean;outcome:"pending"|"success"|"failure"};
const active=new Map<string,Turn>();
const subscribers=new Set<()=>void>();
const listen=(f:()=>void)=>{subscribers.add(f);return ()=>{subscribers.delete(f);};};
function session(){try{return localStorage.getItem("startupbot.web.session")||"";}catch{return "";}}
export function startBrowserTurn(key:string|undefined,sendId?:string){
  if (!key) return;
  const turn:Turn={sendId,session:session(),outcome:"pending"};
  active.set(key,turn);
  subscribers.forEach(f=>f());
  return (ok:boolean)=>{
    if(active.get(key)!==turn) return;
    turn.outcome=ok&&!turn.stopping?"success":"failure";
    active.delete(key);
    subscribers.forEach(f=>f());
  };
}
// A large upload can arrive after the very small stop request. Never target a
// successor on this thread, even if the browser switches accounts mid-upload.
export async function stopBrowserTurn(key:string,request:(threadId:string,sendId:string)=>Promise<{stopped:boolean}>) {
  const turn=active.get(key);
  if(!turn?.sendId || turn.stopping) return;
  turn.stopping=true;
  try {
    for(let n=0;n<40 && active.get(key)===turn && session()===turn.session;n++){
      if((await request(key,turn.sendId)).stopped) return;
      await new Promise(resolve=>setTimeout(resolve,Math.min(150*(n+1),1000)));
    }
    if(active.get(key)===turn) throw Error("stop");
  } catch(error) {
    turn.stopping=false;
    if(active.get(key)===turn) throw error;
  }
}
const switched="startupbot:web-next-preference";
const pref="startupbot.web.nextOnReply";
export function nextOnReply(){
  try{return localStorage.getItem(pref)==="yes";}catch{return false;}
}
export function setNextOnReply(on:boolean){
  try{localStorage.setItem(pref,on?"yes":"no");window.dispatchEvent(new Event(switched));return true;}catch{return false;}
}
export function inProgress(key:string){return active.has(key);}
export function useWebFollowUp(key:string,getSignature:()=>string,submit:()=>void){
  const current=useSyncExternalStore(listen,()=>active.get(key),()=>undefined);
  const [waiting,put]=useState<{signature:string;turn:Turn}>();
  const signature=current || waiting ? getSignature() : "";
  const live=useRef<typeof waiting>(undefined);
  const cancel=()=>{live.current=undefined;put(undefined);};
  const arm=()=>{
    if(!signature || !current || current!==active.get(key) || !current.session || current.session!==session()) return;
    live.current={signature,turn:current};put(live.current);
  };
  useEffect(()=>{
    if(!waiting||waiting!==live.current)return;
    if(signature!==waiting.signature || (current && current!==waiting.turn)){cancel();return;}
    if(current) return;
    cancel();
    if(waiting.turn.outcome==="success" && !active.has(key) && document.visibilityState==="visible"
        && waiting.turn.session===session() && navigator.onLine) submit();
  });
  useEffect(()=>{
    if(!waiting)return;
    const clear=()=>{live.current=undefined;put(undefined);};
    const storage=(e:StorageEvent)=>{if(!e.key||e.key==="startupbot.web.session"||e.key===pref)clear();};
    window.addEventListener("storage",storage);
    window.addEventListener(switched,clear);
    window.addEventListener("pagehide",clear);
    window.addEventListener("offline",clear);
    document.addEventListener("visibilitychange",clear);
    return ()=>{
      window.removeEventListener("storage",storage);
      window.removeEventListener(switched,clear);
      window.removeEventListener("pagehide",clear);
      window.removeEventListener("offline",clear);
      document.removeEventListener("visibilitychange",clear);
    };
  },[waiting]);
  return {pending:!!current,eligible:!!signature&&!!current?.session&&current.session===session(),queued:!!waiting&&current===waiting.turn&&waiting.signature===signature,cancel,arm};
}
