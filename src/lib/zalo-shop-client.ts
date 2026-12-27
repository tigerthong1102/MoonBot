import { relayLink, serverFetch } from "./relay-server";
export type ZaloAttention = { binding:string; id:string; thread:string; count:number; topic?:string; kind:"order"|"question"|"payment"|"refund" };
export type Input = { action:string; [key:string]:unknown };

export async function request(web:boolean, body:Input, signal:AbortSignal) {
  if (relayLink() || signal.aborted) throw Error("unavailable");
  if (web) return serverFetch("/api/connections/zalo",{
    method:"POST",credentials:"same-origin",redirect:"error",cache:"no-store",signal,
    headers:{"content-type":"application/json"},body:JSON.stringify(body),
  });
  const result = await window.ogb?.personalAccount?.zaloShop?.(body);
  if (!result || signal.aborted) throw Error("unavailable");
  return Response.json(result.data ?? {}, {status:result.status});
}
