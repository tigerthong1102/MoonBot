import { z } from "zod";

export const agentSeat = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("bot"), id: z.uuid() }),
  z.strictObject({ kind: z.literal("twin"), stamp: z.string().regex(/^[a-f0-9]{32}$/) }),
]);
export type AgentSeat = z.infer<typeof agentSeat>;

// ?1 through ?4 are the verified account, room, post and retention cutoff.
// Posting restrictions (including mute) do not revoke a member's read access.
export function memberAccess(user: string, room: string, seq: number, retention: number, agent?: AgentSeat) {
  const seat = agent?.kind === "bot" ? `AND EXISTS(
    SELECT 1 FROM inbox_room_bots s JOIN inbox_bots b ON b.id=s.bot AND b.owner=s.owner
    WHERE s.room=p.room AND s.owner=m.person AND s.bot=?5 AND b.prepared_only=0
      AND NOT EXISTS(SELECT 1 FROM inbox_bot_restrictions x WHERE x.room=s.room AND x.bot=s.bot AND x.banned=1))`
    : agent ? `AND EXISTS(SELECT 1 FROM inbox_group_twins s
      WHERE s.room=p.room AND s.owner=m.person AND s.stamp=?5)` : "";
  const params = [user, room, seq, Date.now() - retention, ...(agent ? [agent.kind === "bot" ? agent.id : agent.stamp] : [])];
  return { seat, params };
}
