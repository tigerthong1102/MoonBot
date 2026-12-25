import { forwardPost, reference } from "./inbox-forward";
import { inspectSkill, type ScanConfig } from "./inbox-scanner";
import { z } from "zod";
import { maxShareBytes, shareContent } from "../../../shared/inbox-share";
import { groupAuthorUsername } from "./inbox-twin-username";
import { canPost, publishSharedFile, shareAccess } from "./inbox-files";
import { HTTPError, json, readBoundedJSON } from "./http";

export const maxShareRequest = 6 * maxShareBytes + 1024;
const request = z.strictObject({
  kind: z.enum(["skill", "plugin"]),
  nonce: z.uuid(),
  bot: z.uuid().optional(),
  afterSeq: z.number().int().nonnegative(),
  body: z.string().min(1).max(maxShareBytes),
});

export async function shareWork(req: Request, db: D1Database, room: string, user: string, config: ScanConfig, retention: number) {
  const parsed = z.union([reference, request]).safeParse(await readBoundedJSON(req, maxShareRequest));
  if (!parsed.success || req.headers.get("x-inbox-sender") !== user) throw new HTTPError(400, "invalid_request");
  if ("source" in parsed.data) return forwardPost(db, room, user, parsed.data, retention, config);
  const { kind, nonce, bot, afterSeq } = parsed.data;
  let content;
  try {
    content = shareContent(kind, parsed.data.body);
  } catch (error) {
    throw new HTTPError(400, error instanceof Error ? error.message : "invalid_request");
  }
  const { body, name } = content;
  if (!(await db.prepare(`SELECT 1 WHERE EXISTS (${canPost}) AND ${shareAccess("?3", "?4")}`)
    .bind(room, user, bot ?? null, afterSeq).first())) throw new HTTPError(409, "unavailable");
  if (kind === "plugin" || body.length > 8000) {
    return publishSharedFile(db, room, user, nonce, name, body, { bot: bot ?? null, afterSeq }, config);
  }
  await inspectSkill(config, body);
  const result = await db.prepare(`INSERT INTO inbox_posts(room,author,nonce,kind,body,created,author_username,bot_name,bot_id)
    SELECT ?1,?2,?3,'skill',?4,?5,${groupAuthorUsername("?1","?2")},(SELECT name FROM inbox_bots WHERE id=?6 AND owner=?2),?6
    WHERE EXISTS (${canPost}) AND ${shareAccess("?6", "?7")}
    ON CONFLICT(room,author,nonce) DO UPDATE SET nonce=excluded.nonce
    WHERE kind=excluded.kind AND body=excluded.body AND bot_id IS excluded.bot_id`)
    .bind(room, user, nonce, body, Date.now(), bot ?? null, afterSeq).run();
  if (!result.meta.changes) throw new HTTPError(409, "unavailable");
  return json({ ok: true });
}
