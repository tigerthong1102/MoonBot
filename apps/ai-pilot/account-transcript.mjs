import {mobileBotName} from "./mobile-identity.mjs";
import {nativeHistory} from "./native-history.mjs";
import {groupThreadsPresent,groupThread} from "./native-group-authority.mjs";
import {transcriptPage} from "../../shared/account-transcript.mjs";

export function mobileTranscript(db, owner, {thread,before,photo}) {
  if (photo || groupThread(db,owner,thread)) return null;
  if (!thread) {
    const exclude=groupThreadsPresent(db)?`AND NOT EXISTS(SELECT 1 FROM mobile_account_group_threads g WHERE g.owner=m.owner AND g.thread=m.id COLLATE NOCASE)`:"";
    const threads=db.prepare(`SELECT id,title,updated FROM mobile_threads m WHERE owner=? ${exclude}
      AND EXISTS (SELECT 1 FROM mobile_turns t WHERE t.owner=m.owner AND t.thread=m.id)
      ORDER BY updated DESC,id`).all(owner);
    return {threads};
  }
  const item=db.prepare(`SELECT COALESCE(root.title,m.title) AS title FROM mobile_threads m
    LEFT JOIN mobile_native_task_groups g ON g.owner=m.owner AND g.thread=m.id
    LEFT JOIN mobile_threads root ON root.owner=m.owner AND root.id=g.bot
    WHERE m.owner=? AND m.id=?`).get(owner,thread);
  if (!item) return null;
  if (before && !db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND id=? AND (?=0 OR answer<>'')")
    .get(owner,thread,before.replace(/-answer$/, ""),Number(before.endsWith("-answer")))) return null;
  const page=nativeHistory(db).threadPage(owner,thread,{hash:""},20,before);
  for (const row of page.messages) if (row.role==="bot" && !row.from) row.from={name:mobileBotName(item.title)};
  const result=transcriptPage(page.messages,page.hasMore);
  const pin=db.prepare("SELECT provider FROM mobile_byok_threads WHERE owner=? AND thread=?").get(owner,thread);
  return pin ? {...result,personal:true} : result;
}
