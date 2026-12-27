const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function requireValue(valid) {
  if (!valid) throw Error("invalid");
}
const count = n => Number.isSafeInteger(n) && n >= 0;
const title = (s, limit) => typeof s === "string" && s.trim() && s.length <= limit;
const id = value => typeof value === "string" && uuid.test(value);

export async function accountTask(request, view, args) {
  requireValue(view && view.binding.id === args.viewId && view.threadId === args.threadId);
  const current = view.threads.find(item => item.id === view.threadId);
  const route = "/api/bots/" + view.bot + "/tasks/" + view.threadId;
  const {action} = args;
  if (action === "select") {
    const target = view.threads.find(item => item.id === args.target);
    requireValue(id(target?.id) && id(target.bot));
    if (view.zaloThreads?.includes(target.id)) return {id:target.id};
    const {bot} = await request("/api/bots/" + target.bot + "/tasks/" + target.id, undefined, 15000, "POST");
    requireValue(bot.id === target.bot && bot.threadId === target.id);
    return {id: target.id};
  }
  if (action === "models") {
    if (view.phoneOnly || current.personal) return {models:[]};
    const {instances} = await request("/api/instances");
    const engine = instances.find(item => item.instanceId === "startupbot-text");
    return {models: (engine?.models?.options ?? []).map(row => row.id).filter(model => title(model,256))};
  }
  if (action === "search") {
    requireValue(title(args.query,120));
    const threads = new Set(view.threads.map(row => row.id));
    const {hits} = await request("/api/search?q=" + encodeURIComponent(args.query.trim()) + "&limit=40");
    return {hits:hits.filter(hit => threads.has(hit.threadId)).map(({threadId,snippet}) => ({threadId,snippet}))};
  }
  if (action === "transcript") {
    const result = await request("/api/threads/" + view.threadId + "/export?format=json");
    requireValue(result.threadId === view.threadId && Array.isArray(result.messages));
    return {messages:result.messages.filter(row => row.kind === "text").map(({role,text}) => ({role,text}))};
  }
  if (action === "stop") {
    requireValue(view.stop && id(args.turnId) && args.turnId === view.stop.handle);
    await request("/api/bots/" + view.bot + "/interrupt",{threadId:view.threadId,turnId:view.stop.id});
    return {ok:true};
  }
  if (action === "remove") {
    requireValue(args.confirm === true && view.threads.some(item => item.bot === view.bot && item.id !== view.threadId) && !current.busy && !view.binding.pending);
    const {bot} = await request(route,undefined,15000,"DELETE");
    requireValue(id(bot.threadId) && bot.threadId !== view.threadId);
    return {id:bot.threadId};
  }
  let patch;
  if (action === "rename") {
    requireValue(title(args.title,100));
    patch = {title:args.title.trim()};
  } else if (action === "model") {
    requireValue(!view.phoneOnly && !current.personal && !current.busy && !view.binding.pending && title(args.model,256));
    patch = {modelSelection:{instanceId:"startupbot-text",model:args.model},requireAvailableModel:true};
  } else if (action === "pin") {
    requireValue(typeof args.pinned === "boolean");
    patch = {pinned:args.pinned};
  } else if (action === "archive") {
    requireValue(typeof args.archived === "boolean" && !(args.archived && current.busy));
    patch = {archivedAt:args.archived ? Date.now() : null};
  } else throw Error("invalid");
  await request(route,patch,15000,"PATCH");
  return {ok:true};
}

export async function accountPlanner(request, account, args) {
  requireValue(account && typeof account === "string");
  const {op,body = {}} = args;
  if (op === "today") {
    requireValue(count(body.since));
    const {lines,reminders,aiRoutineRuns,moreLines} = await request("/api/today?since="+body.since);
    return {lines,reminders,aiRoutineRuns,moreLines};
  }
  if (["reminders","reminders/create","reminders/update","reminders/remove"].includes(op)) {
    let payload;
    if (op !== "reminders") {
      requireValue(id(body.id) && count(body.revision));
      payload = {account,id:body.id,revision:body.revision};
      if (op !== "reminders/remove") {
        requireValue(title(body.title,120) && title(body.time,5) && title(body.timeZone,100));
        Object.assign(payload,{title:body.title.trim(),time:body.time,timeZone:body.timeZone});
      }
    }
    const list = await request("/api/"+op,payload);
    requireValue(list.account === account);
    return {reminders:list.reminders,revision:list.revision,canEdit:list.canEdit === true};
  }
  requireValue(["ai-routines/list","ai-routines/quote","ai-routines/receipt","ai-routines/enable","ai-routines/revoke"].includes(op));
  const payload = {account};
  if (op === "ai-routines/quote" || op === "ai-routines/enable") {
    requireValue(title(body.prompt,2000) && title(body.time,5) && title(body.timeZone,100) &&
      count(body.runs) && body.runs > 0 && body.runs <= 30);
    const {prompt,time,timeZone,runs} = body;
    Object.assign(payload,{prompt,time,timeZone,runs});
    if (op === "ai-routines/quote") {
      requireValue(body.afterLogout === true);
      payload.afterLogout = true;
    }
    else {
      const {model,perRunMicros,totalMicros,nextAt,expires,quoteId,consent} = body;
      requireValue(consent === "schedule-managed-ai-account" && id(body.id) && title(model,256) &&
        id(quoteId) && [perRunMicros,totalMicros,nextAt,expires].every(count));
      Object.assign(payload,{model,perRunMicros,totalMicros,nextAt,expires,quoteId,consent,id:body.id});
    }
  } else if (op !== "ai-routines/list") {
    requireValue(id(body.id));
    payload.id = body.id;
    if (op === "ai-routines/revoke") {
      requireValue(count(body.version));
      payload.version = body.version;
    }
  }
  return request("/api/"+op,payload);
}
