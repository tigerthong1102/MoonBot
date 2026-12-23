import {assembleRoomThreads} from "../../shared/room-thread-lines.ts";
import {ROOM_THREAD_FIRST_CHARS,ROOM_THREAD_LATEST,ROOM_THREAD_LATEST_CHARS} from "../../shared/room-threads.ts";

// Web rooms store a single linear history per task. A fork gets its own task.
// Only project the boundary lines and speaker counts, never full file payloads.
const source="thread IN (SELECT value FROM json_each(?))";
const speaker="json_extract(data,'$.role') AS role,json_extract(data,'$.from.botId') AS botId,NULL AS senderId,NULL AS senderName";
export function roomThreadSummaries(sql,ids) {
  if (!ids.length) return [];
  const filter=JSON.stringify(ids);
  const edges=sql(`WITH ranked AS (
    SELECT thread, seq, min(seq) OVER (PARTITION BY thread) AS opening,
      row_number() OVER (PARTITION BY thread ORDER BY seq DESC) AS position
    FROM messages WHERE ${source}
  ) SELECT m.thread AS threadId,m.seq AS row,r.opening,json_extract(data,'$.at') AS at,${speaker},
    substr(json_extract(data,'$.text'),1,CASE WHEN m.seq=r.opening THEN ${ROOM_THREAD_FIRST_CHARS+1} ELSE ${ROOM_THREAD_LATEST_CHARS+1} END) AS text
    FROM ranked r JOIN messages m ON m.seq=r.seq WHERE r.seq=r.opening OR r.position<=${ROOM_THREAD_LATEST}`,filter);
  const speakers=sql(`SELECT thread AS threadId,${speaker},count(*) AS lines,max(seq) AS lastRow,max(json_extract(data,'$.at')) AS lastAt
    FROM messages WHERE ${source} GROUP BY thread,role,botId`,filter);
  return assembleRoomThreads(ids,edges.filter(r=>r.row===r.opening),speakers,edges);
}
