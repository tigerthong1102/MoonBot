import {pagePictures} from "./pictures.mjs";
import {transcriptPage} from "../../shared/account-transcript.mjs";

export function browserTranscript(sql, {thread, before, photo}, ancestors) {
  if (photo) {
    const row=sql("SELECT jpeg FROM chat_images WHERE name=? AND bytes>0", photo)[0];
    return row ? {jpeg:row.jpeg} : null;
  }
  const list=sql(`SELECT json_extract(data,'$.name') AS name, json_extract(data,'$.tasks') AS tasks FROM agents
    UNION ALL SELECT json_extract(data,'$.name'), json_extract(data,'$.tasks') FROM rooms`);
  const populated=thread ? null : new Set(sql("SELECT DISTINCT thread FROM messages").map(row=>row.thread));
  const threads=[];
  for (const item of list) {
    for (const task of JSON.parse(item.tasks)) {
      if (thread) {
        if (task.threadId!==thread) continue;
        const leaf=task.webLeaf ?? sql("SELECT json_extract(data,'$.id') AS id FROM messages WHERE thread=? ORDER BY seq DESC LIMIT 1",thread)[0]?.id;
        const anchor=before ? sql("SELECT json_extract(data,'$.parentId') AS id FROM messages WHERE thread=? AND json_extract(data,'$.id')=?",thread,before)[0]?.id : leaf;
        if (!anchor) return null;
        const rows=ancestors(thread,anchor,21);
        if (!rows.length) return null;
        const page=pagePictures(sql,thread,{messages:rows.slice(-20)});
        return transcriptPage(page.messages,rows.length>20);
      }
      if (!populated.has(task.threadId)) continue;
      threads.push({id:task.threadId,title:[item.name,task.title].filter(Boolean).join(" · "),
        updated:task.updatedAt ?? task.createdAt});
    }
  }
  return thread ? null : {threads:threads.sort((a,b)=>b.updated-a.updated)};
}
