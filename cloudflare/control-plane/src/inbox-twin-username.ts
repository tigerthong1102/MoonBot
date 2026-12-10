import { z } from "zod";
import { HTTPError, json, readBoundedJSON } from "./http";

export const twinHandleInput = z.string().regex(/^[a-z][a-z0-9_-]{2,29}$/i).transform(value => value.toLowerCase());

export const availableCustomUsername = (handle: string) => !/^u-(?:[0-9a-f]{16}|[0-9a-f]{28})$/.test(handle);

export const groupAuthorUsername = (room: string, owner: string) =>
  `(SELECT h.handle FROM inbox_twin_handles h JOIN inbox_rooms r ON r.id=${room} AND r.kind='group' WHERE h.owner=${owner})`;

export async function twinUsername(db: D1Database, owner: string) {
  const row = await db.prepare("SELECT handle,automatic FROM inbox_twin_handles WHERE owner=?")
    .bind(owner).first<{handle:string;automatic:number}>();
  if (!row) throw new HTTPError(503, "username_unavailable");
  return { username: row.handle, twinHandle: row.handle, canCustomizeTwinUsername: row.automatic === 1 };
}

const input = z.strictObject({ actor: z.uuid(), username: twinHandleInput });

export async function customizeTwinUsername(req: Request, db: D1Database, owner: string) {
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const result = input.safeParse(await readBoundedJSON(req));
  if (!result.success) throw new HTTPError(400, "invalid_request");
  if (result.data.actor !== owner) throw new HTTPError(409, "account_changed");
  const username = result.data.username;
  if (!availableCustomUsername(username)) throw new HTTPError(409, "twin_handle_unavailable");
  await db.prepare("UPDATE OR IGNORE inbox_twin_handles SET handle=?2,automatic=0 WHERE owner=?1 AND automatic=1")
    .bind(owner,username).run();
  const current = await twinUsername(db,owner);
  if (current.username !== username || current.canCustomizeTwinUsername) throw new HTTPError(409, "twin_handle_unavailable");
  return json(current);
}
