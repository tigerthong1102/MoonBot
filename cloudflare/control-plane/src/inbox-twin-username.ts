import { z } from "zod";
import { HTTPError, json, readBoundedJSON } from "./http";

export const twinHandleInput = z.string().regex(/^[a-z][a-z0-9_-]{2,29}$/i).transform(value => value.toLowerCase());

export const groupAuthorUsername = (room: string, owner: string) =>
  `(SELECT h.handle FROM inbox_twin_handles h JOIN inbox_rooms r ON r.id=${room} AND r.kind='group' WHERE h.owner=${owner})`;

export async function twinUsername(db: D1Database, owner: string) {
  const profile = await db.prepare("SELECT handle,display_name,twin_name FROM inbox_twin_handles WHERE owner=?")
    .bind(owner).first<{handle:string;display_name:string|null;twin_name:string|null}>();
  const username = profile?.handle ?? null;
  return { username, twinHandle: username, ...(username === null && { usernameRequired:true as const }),
    ...(profile?.display_name && {displayName:profile.display_name}), ...(profile?.twin_name && {twinName:profile.twin_name}) };
}

const name = z.string().trim().max(60).refine(value => !/[@\p{Cc}\p{Bidi_Control}]/u.test(value));
const input = z.strictObject({
  actor:z.uuid(), username:twinHandleInput, previous:twinHandleInput.optional(),
  names:z.strictObject({displayName:name, twinName:name}).optional(),
});

export async function selectTwinUsername(req: Request, db: D1Database, owner: string) {
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const result = input.safeParse(await readBoundedJSON(req));
  if (!result.success) throw new HTTPError(400, "invalid_request");
  if (result.data.actor !== owner) throw new HTTPError(409, "account_changed");
  const { username, previous, names } = result.data;
  const profile = names ? [db.prepare(`UPDATE inbox_twin_handles SET display_name=nullif(?1,''), twin_name=nullif(?2,'')
    WHERE owner=?3 AND handle=?4`).bind(names.displayName,names.twinName,owner,username)] : [];
  if (previous) {
    if (previous !== username || names) {
      const rename = previous === username ? [] : [
        db.prepare(`UPDATE OR IGNORE inbox_twin_handles SET handle=?1,automatic=0
          WHERE owner=?2 AND handle=?3
            AND NOT EXISTS(SELECT 1 FROM inbox_retired_twin_usernames WHERE handle=?1)`).bind(username,owner,previous),
        db.prepare("INSERT OR IGNORE INTO inbox_retired_twin_usernames(handle) SELECT ? WHERE changes()=1").bind(previous),
      ];
      await db.batch([...rename, ...profile]);
    }
    const current = await twinUsername(db,owner);
    if (current.username !== username) {
      throw new HTTPError(409,current.username === previous ? "twin_handle_unavailable" : "username_already_selected");
    }
    return json(current);
  }
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO inbox_twin_handles(owner,handle)
      SELECT ?1,?2 WHERE NOT EXISTS(SELECT 1 FROM inbox_retired_twin_usernames WHERE handle=?2)`).bind(owner,username),
    db.prepare(`UPDATE inbox_rooms SET revision=revision+1 WHERE changes()=1 AND kind='group' AND id IN(
      SELECT room FROM inbox_members WHERE person=?1 AND state='active'
    )`).bind(owner),
    ...profile,
  ]);
  const current = await twinUsername(db,owner);
  if (current.username !== username) {
    throw new HTTPError(409,current.username === null ? "twin_handle_unavailable" : "username_already_selected");
  }
  return json(current);
}
