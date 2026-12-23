type Agent = {kind:"bot"; id:string} | {kind:"twin"; stamp:string};
type Selection = {action:"leaveHost"} | {action:"assignHost" | "voteHost"; person:string; bot?:string};
type Request = Readonly<{room:string; owner:string; agent:Readonly<Agent>; selection:Readonly<Selection>}>;

export function bindInboxHostAction(
  scope: Request,
  authorize: (request: Request) => Promise<boolean>,
  authenticatedFetch: (path:string, init:RequestInit) => Promise<Response>,
) {
  const {room,owner}=scope;
  if (!/^[a-f0-9-]{36}$/.test(room)) throw Error("invalid_room");
  const agent=Object.freeze(scope.agent.kind==="bot"
    ? {kind:"bot" as const,id:scope.agent.id}
    : {kind:"twin" as const,stamp:scope.agent.stamp});
  const {action}=scope.selection;
  if (action!=="assignHost" && action!=="voteHost" && action!=="leaveHost") throw Error("invalid_action");
  const selection=Object.freeze(scope.selection.action==="leaveHost" ? {action:"leaveHost" as const}
    : {action:scope.selection.action,person:scope.selection.person,bot:scope.selection.bot});
  const request=Object.freeze({room,owner,agent,selection});
  let used=false;
  return async () => {
    if (used) throw Error("approval_used");
    used=true;
    if (await authorize(request)!==true) throw Error("approval_required");
    const result=await authenticatedFetch("/api/rooms/"+room+"/moderate",{
      method:"POST",redirect:"manual",headers:{"content-type":"application/json","x-inbox-sender":owner},
      body:JSON.stringify({...selection,agent}),
    });
    if (!result.ok) throw Error("unavailable");
    return result.json();
  };
}
