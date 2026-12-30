import { MOBILE_ASSISTANT, mobileHistoryChief, mobileThreadLabel, selectedMobileTask } from "./mobile-identity.mjs";
import { createHash } from "node:crypto";
import { Fault } from "./fault.mjs";

export function choiceRequestId(choice) {
  // A stale answer must never authorize a replacement offer. This relies on sealing the prompt afresh for every offer.
  const fields = [choice.session,choice.owner,choice.thread,choice.id,choice.devices,choice.title,choice.expires];
  if (JSON.parse(choice.devices).some(d => d.id === "transfer" || d.id === "check-transfer")) fields.push("source-visible-v1");
  const scope = JSON.stringify(fields);
  return "offer-" + createHash("sha256").update(scope).update(choice.prompt).digest("hex");
}

export function nativeHistory(db,look = () => ({color:"cyan"})) {
  const latestTurn = db.prepare("SELECT id,created,answer<>'' AS answered FROM mobile_turns WHERE owner=? AND thread=? ORDER BY created DESC,id DESC LIMIT 1");
  const cursorTurn = db.prepare("SELECT id,created,answer<>'' AS answered FROM mobile_turns WHERE owner=? AND thread=? AND id=?");
  const groupTurns = db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name IN ('mobile_account_group_turns','mobile_account_group_threads')").get()?.n===2;
  const groupTurnStates = new Set(["running","stopping","complete","limited","stopped","interrupted"]);
  const hasReplyTimes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_reply_times'").get();
  const replyTime = hasReplyTimes
    ? "coalesce((SELECT replied_at FROM mobile_reply_times rt WHERE rt.owner=t.owner AND rt.turn=t.id),t.created)" : "t.created";
  const precedingTurns = db.prepare(`SELECT t.id,t.prompt,t.answer,t.created,${replyTime} AS replied_at,t.state AS turn_state,u.model,
    ${groupTurns ? "gt.group_id,gt.responder_id,gt.responder_name," : "NULL AS group_id,NULL AS responder_id,NULL AS responder_name,"}
    t.state='computer_needed' AND NOT EXISTS (
      SELECT 1 FROM mobile_handoff_attempts a WHERE a.owner=t.owner AND a.source=t.id AND a.received=1
    ) AS computerNeeded FROM mobile_turns t
    LEFT JOIN mobile_byok_usage u ON u.owner=t.owner AND u.id=t.id AND u.provider='openai-direct'
    ${groupTurns ? "LEFT JOIN mobile_account_group_turns gt ON gt.owner=t.owner AND gt.id=t.id AND EXISTS (SELECT 1 FROM mobile_account_group_threads gh WHERE gh.owner=t.owner AND gh.group_id=gt.group_id AND gh.thread=t.thread)" : ""}
    WHERE t.owner=? AND t.thread=? AND (t.created,t.id)<=(?,?)
    ORDER BY t.created DESC,t.id DESC LIMIT ?`);
  const hasTaskGroups = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_native_task_groups'").get();
  const profileSender = hasTaskGroups && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mobile_account_agents'").get()
    ? db.prepare(`SELECT a.id AS botId,a.name FROM mobile_native_task_groups g
      JOIN mobile_account_agents a ON a.owner=g.owner AND a.id=g.bot WHERE g.owner=? AND g.thread=?`) : null;
  function threadPage(owner, thread, session, limit, before, around, groupId) {
    const sender = profileSender?.get(owner,thread);
    const from = sender ? {from:{...sender,...look(owner,sender.botId)}} : {};
    const latest = latestTurn.get(owner,thread);
    let choice = db.prepare("SELECT * FROM mobile_native_choices WHERE session=? AND owner=? AND thread=? AND expires>?").get(session.hash,owner,thread,Date.now());
    const options = choice && JSON.parse(choice.devices);
    const transfer = options?.some(d => d.id === "transfer" || d.id === "check-transfer");
    if (transfer && !session.transferSource) choice = null;
    const source = choice && transfer && db.prepare("SELECT prompt FROM mobile_turns WHERE owner=? AND thread=? AND id=? AND state='computer_needed'")
      .get(owner,thread,choice.id);
    if (choice && transfer && (!source || source.prompt !== session.open("native-choice:"+choice.id,choice.prompt))) throw new Fault(409,"desktopUnconfirmed");
    const requestId = choice && choiceRequestId(choice);
    const choiceId = choice && requestId+"-choice";
    const activeLeafId = choiceId ?? (latest?.answered ? latest.id+"-answer" : latest?.id);
    let cursor = latest;
    const anchor = before || around;
    if (anchor && anchor !== choiceId) {
      cursor = cursorTurn.get(owner,thread,anchor.replace(/-answer$/, ""));
      if (!cursor || (anchor.endsWith("-answer") && !cursor.answered)) throw new Fault(404, "message_not_found");
    }
    const turns = cursor ? precedingTurns.all(owner,thread,cursor.created,cursor.id,limit+2).reverse() : [];
    let parentId;
    const messages = [];
    for (const turn of turns) {
      const source = turn.model ? {provider:"openai-direct",payer:"personal",model:turn.model} : {};
      const mobileTurnState = groupId && turn.group_id===groupId && groupTurnStates.has(turn.turn_state)
        ? turn.turn_state : undefined;
      const user = { ...source,id:turn.id, role:"user", kind:"text", at:turn.created, text:turn.prompt, parentId,
        ...(mobileTurnState ? {mobileTurnState} : {}) };
      messages.push(user);
      parentId = user.id;
      if (turn.answer) {
        parentId = turn.id + "-answer";
        const speaker=turn.responder_id?{from:{botId:turn.responder_id,name:turn.responder_name,...look(owner,turn.responder_id)}}:from;
        messages.push({ ...source,...speaker,id:parentId, parentId:user.id, role:"bot", kind:"text", text:turn.answer, at:turn.replied_at, computerNeeded:Boolean(turn.computerNeeded) });
      }
    }
    if (choice && (!anchor || anchor === choiceId)) messages.push({ id:choiceId, parentId, role:"bot",kind:"options",at:choice.expires-120000,
      card:{title:choice.title,subtitle:"",...(source ? {sourceMessageId:choice.id,transferSource:source.prompt} : {}),requestId,options:options.map(d => d.label)} });
    const position = anchor ? messages.findIndex(message => message.id === anchor) : messages.length;
    if (position < 0) throw new Fault(404, "message_not_found");
    const end = around && !before ? position + 1 : position;
    const start = Math.max(0, end - limit);
    return { messages:messages.slice(start,end), activeLeafId, hasMore:start > 0 };
  }
  db.exec("CREATE INDEX IF NOT EXISTS mobile_native_search_order ON mobile_turns(owner,created,id)");
  if (hasReplyTimes) db.exec("CREATE INDEX IF NOT EXISTS mobile_reply_search_order ON mobile_reply_times(owner,replied_at,turn)");
  const searchTurns = `SELECT t.id,t.thread,t.prompt,${hasReplyTimes ? "CASE WHEN rt.turn IS NULL THEN t.answer END" : "t.answer"} AS answer,
    t.created AS at,0 AS reply FROM mobile_turns t
    ${hasReplyTimes ? "LEFT JOIN mobile_reply_times rt ON rt.owner=t.owner AND rt.turn=t.id" : ""}
    WHERE t.owner=:owner AND t.state<>'zalo_shop' AND (t.created,t.id,0)<(:at,:id,:reply)
    ORDER BY t.created DESC,t.id DESC LIMIT 16`;
  const searchRows = db.prepare(!hasReplyTimes ? searchTurns : `WITH turns AS (${searchTurns}), replies AS (
    SELECT t.id,t.thread,NULL AS prompt,t.answer,rt.replied_at AS at,1 AS reply
    FROM mobile_reply_times rt JOIN mobile_turns t ON t.owner=rt.owner AND t.id=rt.turn
    WHERE rt.owner=:owner AND t.state<>'zalo_shop' AND (rt.replied_at,rt.turn,1)<(:at,:id,:reply)
    ORDER BY rt.replied_at DESC,rt.turn DESC LIMIT 16
  ) SELECT * FROM turns UNION ALL SELECT * FROM replies ORDER BY at DESC,id DESC,reply DESC LIMIT 16`);
  function search(owner, query, limit, groups) {
    const term = query?.trim() ?? "";
    if (term.length < 2) return [];
    if (term.length > 256) throw new Fault(400,"invalid_search");
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),"iu");
    const threads = new Map();
    const chief = hasTaskGroups ? mobileHistoryChief(db,owner) : undefined;
    for (const [botId,tasks] of groups) {
      const root = tasks.find(t=>t.id===botId) ?? selectedMobileTask(db,owner,botId,tasks);
      const sender = profileSender?.get(owner,tasks[0].id)?.name ?? (chief?.id===botId ? chief.name : root?.title);
      for (const task of tasks) {
        const label = mobileThreadLabel(task,chief);
        const name = sender ?? label;
        threads.set(task.id,{botId,name,task:!sender || (task.id===botId && label===name) ? "" : label,
          previewSafe:!task.shopReadOnly && !task.preferences?.private && task.preferences?.routineRunId == null});
      }
    }
    const hits = [];
    let at = Number.MAX_SAFE_INTEGER, id = "", reply = 1;
    while (hits.length < limit) {
      const rows = searchRows.all({owner,at,id,reply});
      if (!rows.length) break;
      for (const row of rows) {
        // Group threads cannot serve as bot navigation targets for legacy clients.
        if (groupTurns && db.prepare("SELECT 1 FROM mobile_account_group_threads WHERE owner=? AND thread=?").get(owner,row.thread)) continue;
        for (const [role,text,messageId] of [["bot",row.answer,row.id+"-answer"],["user",row.prompt,row.id]]) {
          if (!text) continue;
          const match = pattern.exec(text);
          if (!match) continue;
          const target = threads.get(row.thread);
          const previewSafe = target?.previewSafe === true &&
            !/<(?:attached-|file-ref)|\/api\/(?:published-pages|owner-page-files)\/|omb_page_code=/iu.test(text);
          const start = Math.max(0,match.index-60);
          const end = Math.min(text.length,match.index+match[0].length+90);
          hits.push({...target,threadId:row.thread,messageId,at:row.at,role,kind:"text",previewSafe,
            snippet:previewSafe ? text.slice(start,end) : "",matchStart:previewSafe ? match.index-start : 0,
            matchLength:previewSafe ? match[0].length : 0,onActivePath:true});
          if (hits.length === limit) return hits;
        }
      }
      ({at,id,reply} = rows.at(-1));
    }
    return hits;
  }
  function exportTranscript(owner, thread, session, format, res) {
    if (format !== "json" && format !== "markdown") throw new Fault(400,"invalid_format");
    const pages = [];
    let bytes = 0, before;
    for (;;) {
      const page = threadPage(owner,thread.id,session,100,before);
      const entries = page.messages.filter(m => m.kind === "text");
      bytes += Buffer.byteLength(JSON.stringify(entries));
      if (bytes > 8 * 1024 * 1024) throw new Fault(413,"export_too_large");
      pages.push(entries);
      if (!page.hasMore) break;
      before = page.messages[0].id;
    }
    const messages = pages.reverse().flat();
    const json = format === "json";
    const filename = (thread.title.replace(/[^\w -]+/g,"").trim() || "conversation").slice(0,60);
    res.writeHead(200,{"cache-control":"no-store", "content-type":json ? "application/json" : "text/markdown; charset=utf-8",
      "content-disposition":'attachment; filename="'+filename+(json ? '.json"' : '.md"')});
    const content = json ? JSON.stringify({name:thread.title,threadId:thread.id,messages})
      : ["# "+thread.title,...messages.map(m => "**"+(m.role === "user" ? "User" : (m.from?.name ?? MOBILE_ASSISTANT).replace(/[^\p{L}\p{N} .'-]/gu," "))+":**\n\n"+m.text)].join("\n\n");
    res.end(content);
  }
  return { threadPage, search, exportTranscript };
}
