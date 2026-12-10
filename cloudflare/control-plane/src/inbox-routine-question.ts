import { z } from "zod";
import { holdsCredential, redactSecretsInText } from "../../../shared/redact";
import { HTTPError, json, readBoundedJSON } from "./http";
import { canPost } from "./inbox-files";

const visible = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(
      (s) =>
        !holdsCredential(s) &&
        redactSecretsInText(s) === s &&
        !/\p{C}/u.test(s),
    );
const ref = { id: z.uuid(), owner: z.string().min(1).max(128) };
const open = z.strictObject({
  ...ref,
  action: z.literal("open"),
  stamp: z.string().regex(/^[a-f0-9]{32}$/),
  peer: z.string().min(1).max(128),
  question: visible(500),
  choices: z
    .array(visible(120))
    .min(2)
    .max(4)
    .refine((c) => new Set(c).size === c.length),
  expires: z.int().positive(),
});
const action = z.discriminatedUnion("action", [
  open,
  z.strictObject({ ...ref, action: z.literal("cancel") }),
  z.strictObject({ ...ref, action: z.literal("read") }),
  z.strictObject({
    ...ref,
    action: z.literal("answer"),
    post: z.int().positive(),
    picked: z.int().min(0).max(3),
  }),
]);
const active = `EXISTS(SELECT 1 FROM inbox_group_twins t WHERE t.room=q.room AND t.owner=q.owner AND t.stamp=q.stamp) AND EXISTS(SELECT 1 FROM inbox_rooms r JOIN inbox_members m ON m.room=r.id
  WHERE r.kind='group' AND r.announcements=0 AND r.id=q.room AND m.person=q.peer AND m.state='active' AND m.muted=0 AND m.after_seq<q.post)
  AND EXISTS(SELECT 1 FROM inbox_members WHERE room=q.room AND person=q.owner AND state='active' AND muted=0 AND after_seq<q.post)`;

export async function routineQuestion(
  req: Request,
  db: D1Database,
  room: string,
  user: string,
) {
  if (req.method !== "POST") throw new HTTPError(405, "method_not_allowed");
  const parsed = action.safeParse(await readBoundedJSON(req));
  if (!parsed.success) throw new HTTPError(400, "invalid_request");
  const a = parsed.data,
    now = Date.now();
  if (a.action !== "answer" && a.owner !== user)
    throw new HTTPError(403, "forbidden");
  if (a.action === "cancel") {
    await db
      .prepare(
        "DELETE FROM inbox_routine_questions WHERE id=? AND room=? AND owner=?",
      )
      .bind(a.id, room, user)
      .run();
    return json({ ok: true });
  }
  if (a.action === "open") {
    if (a.peer === user || a.expires <= now || a.expires > now + 300_000)
      throw new HTTPError(400, "invalid_request");
    const choices = JSON.stringify(a.choices);
    await db
      .prepare(
        `INSERT INTO inbox_routine_questions(id,room,owner,peer,question,choices,created,expires,stamp)
      SELECT ?3,?1,?2,?4,?5,?6,?7,?8,?9 WHERE EXISTS(SELECT 1 FROM inbox_group_twins WHERE room=?1 AND owner=?2 AND stamp=?9) AND EXISTS(${canPost}) AND EXISTS(
        SELECT 1 FROM inbox_members m JOIN inbox_rooms r ON r.id=m.room WHERE m.room=?1 AND r.kind='group' AND r.announcements=0
        AND m.person=?4 AND m.state='active' AND m.muted=0) AND (SELECT count(*) FROM inbox_routine_questions WHERE owner=?2 AND expires>?7)<5
      ON CONFLICT(id) DO NOTHING`,
      )
      .bind(
        room,
        user,
        a.id,
        a.peer,
        a.question,
        choices,
        now,
        a.expires,
        a.stamp,
      )
      .run();
    const receipt = await db
      .prepare(
        `SELECT post FROM inbox_routine_questions q WHERE id=? AND room=? AND owner=? AND peer=?
      AND question=? AND choices=? AND expires=? AND stamp=? AND ${active}`,
      )
      .bind(a.id, room, user, a.peer, a.question, choices, a.expires, a.stamp)
      .first<number>("post");
    if (!receipt) throw new HTTPError(409, "question_unavailable");
    return json({
      id: a.id,
      post: receipt,
      owner: user,
      peer: a.peer,
      expires: a.expires,
    });
  }
  if (a.action === "answer") {
    const result = await db
      .prepare(
        `UPDATE inbox_routine_questions AS q SET picked=?1 WHERE id=?2 AND room=?3 AND owner=?4
      AND peer=?5 AND post=?6 AND expires>?7 AND ?1<json_array_length(choices) AND (picked IS NULL OR picked=?1) AND ${active}`,
      )
      .bind(a.picked, a.id, room, a.owner, user, a.post, now)
      .run();
    if (!result.meta.changes) throw new HTTPError(409, "question_unavailable");
    return json({ ok: true });
  }
  const row = await db
    .prepare(
      `SELECT id,owner,peer,post,reply,picked,expires FROM inbox_routine_questions q
    WHERE room=? AND id=? AND owner=? AND expires>? AND ${active}`,
    )
    .bind(room, a.id, user, now)
    .first<{
      id: string;
      owner: string;
      peer: string;
      post: number;
      reply: number | null;
      picked: number | null;
      expires: number;
    }>();
  if (!row) throw new HTTPError(409, "question_unavailable");
  const response = json(row);
  response.headers.set("x-inbox-internal-silent", "1");
  return response;
}
