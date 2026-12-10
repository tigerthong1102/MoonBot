import { z } from "zod";
import { HTTPError, json, readBoundedJSON } from "./http";

export const twinHandleInput = z.string().regex(/^[a-z][a-z0-9_-]{2,29}$/i).transform(value => value.toLowerCase());

export const groupAuthorUsername = (room: string, owner: string) =>
  `(SELECT h.handle FROM inbox_twin_handles h JOIN inbox_rooms r ON r.id=${room} AND r.kind='group' WHERE h.owner=${owner})`;

export async function twinUsername(db: D1Database, owner: string) {
  const username = await db.prepare("SELECT handle FROM inbox_twin_handles WHERE owner=?")
    .bind(owner).first<string>("handle");
  return { username, twinHandle: username, ...(username === null && { usernameRequired:true as const }) };
}

const input = z.strictObject({ actor: z.uuid(), username: twinHandleInput });

export async function selectTwinUsername(req: Request, db: D1Database, owner: string) {
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const result = input.safeParse(await readBoundedJSON(req));
  if (!result.success) throw new HTTPError(400, "invalid_request");
  if (result.data.actor !== owner) throw new HTTPError(409, "account_changed");
  const username = result.data.username;
  await db.prepare(`INSERT OR IGNORE INTO inbox_twin_handles(owner,handle)
    SELECT ?1,?2 WHERE NOT EXISTS(SELECT 1 FROM inbox_retired_twin_usernames WHERE handle=?2)`)
    .bind(owner,username).run();
  const current = await twinUsername(db,owner);
  if (current.username !== username) throw new HTTPError(409, "twin_handle_unavailable");
  return json(current);
}
