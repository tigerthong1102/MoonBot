import {mobileBotName, mobileHistoryChief, mobileTaskPreferences, mobileThreadLabel} from "./mobile-identity.mjs";
import {nativeHistory} from "./native-history.mjs";
import {groupThreadsPresent,groupThread} from "./native-group-authority.mjs";
import {transcriptPage} from "../../shared/account-transcript.mjs";

function survivingTaskName(db, owner, bot) {
  const exists = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  if (!exists("mobile_native_selection") || groupThread(db,owner,bot)) return;
  const excludeGroups = groupThreadsPresent(db) ? `AND NOT EXISTS (
    SELECT 1 FROM mobile_account_group_threads p WHERE p.owner=t.owner AND p.thread=t.id COLLATE NOCASE)` : "";
  const excludeShops = exists("zalo_shops") ? `AND NOT EXISTS (
    SELECT 1 FROM zalo_shops s WHERE s.owner=t.owner AND s.thread=t.id)` : "";
  return db.prepare(`SELECT t.title FROM mobile_native_task_groups g
    JOIN mobile_threads t ON t.owner=g.owner AND t.id=g.thread
    LEFT JOIN mobile_native_selection a ON a.owner=g.owner AND a.bot=g.bot
    WHERE g.owner=? AND g.bot=? ${excludeGroups} ${excludeShops}
    ORDER BY (t.id=a.thread) DESC,t.updated DESC,t.id LIMIT 1`).get(owner,bot)?.title;
}

export function mobileTranscript(db, owner, {thread,before,photo}) {
  if (photo || groupThread(db,owner,thread)) return null;
  if (!thread) {
    const exclude=groupThreadsPresent(db)?`AND NOT EXISTS(SELECT 1 FROM mobile_account_group_threads g WHERE g.owner=m.owner AND g.thread=m.id COLLATE NOCASE)`:"";
    const threads=db.prepare(`SELECT id,title,updated FROM mobile_threads m WHERE owner=? ${exclude}
      AND EXISTS (SELECT 1 FROM mobile_turns t WHERE t.owner=m.owner AND t.thread=m.id)
      ORDER BY updated DESC,id`).all(owner);
    if (threads.some(t=>t.title==="StartupBot" || !t.title.trim())) {
      const chief=mobileHistoryChief(db,owner);
      const root=threads.find(t=>t.id===chief?.id);
      if (root) root.title=mobileThreadLabel({...root,preferences:mobileTaskPreferences(db,owner,root.id)},chief);
    }
    return {threads};
  }
  const item=db.prepare(`SELECT root.id AS rootId,g.bot,COALESCE(root.title,m.title) AS title FROM mobile_threads m
    LEFT JOIN mobile_native_task_groups g ON g.owner=m.owner AND g.thread=m.id
    LEFT JOIN mobile_threads root ON root.owner=m.owner AND root.id=g.bot
    WHERE m.owner=? AND m.id=?`).get(owner,thread);
  if (!item) return null;
  if (before && !db.prepare("SELECT 1 FROM mobile_turns WHERE owner=? AND thread=? AND id=? AND (?=0 OR answer<>'')")
    .get(owner,thread,before.replace(/-answer$/, ""),Number(before.endsWith("-answer")))) return null;
  const page=nativeHistory(db).threadPage(owner,thread,{hash:""},20,before);
  if (page.messages.some(row=>row.role==="bot" && !row.from)) {
    const chief=mobileHistoryChief(db,owner);
    const name=chief && chief.id===(item.rootId ?? item.bot ?? thread) ? chief.name
      : item.bot ? (item.rootId ? item.title : survivingTaskName(db,owner,item.bot) ?? item.title)
      : mobileBotName(db,owner,{id:thread,title:item.title},mobileTaskPreferences(db,owner,thread));
    for (const row of page.messages) if (row.role==="bot" && !row.from) row.from={name};
  }
  const result=transcriptPage(page.messages,page.hasMore);
  const pin=db.prepare("SELECT provider FROM mobile_byok_threads WHERE owner=? AND thread=?").get(owner,thread);
  return pin ? {...result,personal:true} : result;
}
