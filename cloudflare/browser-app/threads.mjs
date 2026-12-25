import {fail,json} from "./auth.mjs";

// The array used for inference must never include another branch's replies.
export function lineage(rows,leaf) {
  const byId=new Map(rows.map(m=>[m.id,m])), result=[];
  for (let m=byId.get(leaf);m;m=byId.get(m.parentId)) {
    byId.delete(m.id);
    result.push(m);
  }
  return result.reverse();
}
export function applyMetadata(task,data,exists) {
  if (data.pinnedMessageId===null) delete task.pinnedMessageId;
  else if (data.pinnedMessageId!==undefined) {
    if (typeof data.pinnedMessageId!=="string" || (data.pinnedMessageId && !exists(data.pinnedMessageId)))
      return fail(404,"Unknown message");
    task.pinnedMessageId=data.pinnedMessageId||undefined;
  }
  if (typeof data.pinned==="boolean") task.pinned=data.pinned||undefined;
  for(const key of ["archivedAt","snoozedUntil"]) {
    if(data[key]===null) delete task[key];
    else if(Number.isSafeInteger(data[key])&&data[key]>=0) task[key]=data[key];
  }
}

export function forkConversation({sql,ancestors,owner,thread,data,task,commit,save,describe}) {
  const source=owner.tasks.find(t=>t.threadId===thread);
  if (!source) return fail(404,"Unknown conversation");
  const leaf=data.latest ? data.branchLeafId || source.webLeaf ||
    sql("SELECT json_extract(data,'$.id') AS id FROM messages WHERE thread=? ORDER BY seq DESC LIMIT 1",thread)[0]?.id
    : data.messageId;
  if (typeof leaf!=="string" || !leaf) return fail(404,"Unknown message");
  const path=ancestors(thread,leaf,501);
  if (!path.length) return fail(404,"Unknown message");
  if (path[0].parentId || path.length>500) return fail(422,"This conversation is too long to copy");
  const next=task("↳ "+source.title.slice(0,140));
  next.webModels=source.webModels;
  next.webPicks=source.webPicks;
  owner.tasks.unshift(next);
  commit(()=>{
    let parentId=null;
    const ids=new Map();
    for(const m of path) {
      // Copies aren't additional API calls or idempotency receipts.
      const {sendId:_sendId,webUsage:_webUsage,...original}=m;
      const id=crypto.randomUUID();
      ids.set(m.id,id);
      if (m.replyToId) original.replyToId=ids.get(m.replyToId);
      if (m.webSummaryId) original.webSummaryId=ids.get(m.webSummaryId);
      if (m.compaction) original.compaction={...m.compaction,
        firstKeptId:ids.get(m.compaction.firstKeptId)??"",
        foldedThroughId:ids.get(m.compaction.foldedThroughId)??""};
      sql("INSERT INTO messages(thread,data,send) VALUES(?,?,NULL)",next.threadId,
        JSON.stringify({...original,id,parentId,webCopy:true}));
      if (m.webPhoto) sql("INSERT INTO image_links SELECT ?,?,position,name,implicit FROM image_links WHERE thread=? AND message=?",next.threadId,id,thread,m.id);
      parentId=id;
    }
    save(owner);
  });
  return json({...describe(owner),task:next});
}
