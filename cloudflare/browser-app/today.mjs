import {TODAY_MAX_LINES,TODAY_MAX_WINDOW_MS} from "../../shared/today.ts";
import {json,fail} from "./auth.mjs";

// One latest answer per visible bot task, from its selected conversation branch.
// A text response alone proves neither an external action nor time saved.
export function webToday(url,sql,until = Date.now()) {
  const raw = url.searchParams.get("since");
  if (!raw || !/^\d{1,16}$/.test(raw) || !Number.isSafeInteger(Number(raw)) ||
      url.searchParams.getAll("since").length !== 1 || Number(raw) > until) return fail(400,"Invalid window");
  const since = Math.max(Number(raw),until - TODAY_MAX_WINDOW_MS);
  const rows = sql(
    "WITH RECURSIVE tasks AS (" +
    " SELECT a.id AS bot, json_extract(t.value,'$.threadId') AS thread, json_extract(t.value,'$.webLeaf') AS leaf" +
    " FROM agents a, json_each(a.data,'$.tasks') t WHERE NOT coalesce(json_extract(a.data,'$.hidden'),0)" +
    " AND json_extract(a.data,'$.archivedAt') IS NULL AND json_extract(t.value,'$.archivedAt') IS NULL" +
    "), selected AS (" +
    " SELECT tasks.bot,tasks.thread,m.seq,m.data AS message FROM tasks JOIN messages m ON m.seq=CASE WHEN tasks.leaf IS NULL" +
    " THEN (SELECT seq FROM messages WHERE thread=tasks.thread ORDER BY seq DESC LIMIT 1)" +
    " ELSE (SELECT seq FROM messages WHERE thread=tasks.thread AND json_extract(data,'$.id')=tasks.leaf LIMIT 1) END" +
    // A compacted leaf points to its own branch. Never substitute a more recent sibling.
    // Decreasing seq also prevents a malformed parent cycle from looping.
    " UNION ALL SELECT s.bot,s.thread,m.seq,m.data FROM selected s JOIN messages m ON m.seq=(" +
    " SELECT seq FROM messages WHERE thread=s.thread AND seq<s.seq" +
    " AND json_extract(data,'$.id')=json_extract(s.message,'$.parentId') ORDER BY seq DESC LIMIT 1)" +
    " WHERE json_extract(s.message,'$.kind')='compaction' AND NOT coalesce(json_extract(s.message,'$.compaction.fresh'),0)" +
    ") SELECT bot,thread,json_extract(message,'$.id') AS id,json_extract(message,'$.at') AS at," +
    " substr(trim(json_extract(message,'$.text')),1,180) AS title, count(*) OVER() AS total" +
    " FROM selected WHERE json_extract(message,'$.role')='bot' AND json_extract(message,'$.kind')='text'" +
    " AND json_extract(message,'$.at') BETWEEN ? AND ? AND length(trim(json_extract(message,'$.text')))>0" +
    " ORDER BY at DESC,id LIMIT ?", since,until,TODAY_MAX_LINES);
  const lines = rows.map(({id,at,bot,thread,title})=>({
    id,at,botId:bot,threadId:thread,title,ok:true,startedBy:"person",outcomes:{},
  }));
  return json({since,until,tiles:[],minutesSaved:0,routines:{ok:0,failed:0},needsYou:[],
    lines,moreLines:(rows[0]?.total ?? 0)-lines.length,routineCount:sql("SELECT COUNT(*) AS n FROM routines")[0].n});
}
