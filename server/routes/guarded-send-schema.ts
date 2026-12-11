import { z } from "zod";

export const guardedSendSchema = z.object({
  threadId: z.string().regex(/^[\w-]+$/),
  sendId: z.string().regex(/^[A-Za-z0-9_-]{16,80}$/),
  text: z.string().min(1).optional(),
  reaction: z.string().max(64).optional(),
  expectedActiveLeafId: z.string().regex(/^[\w-]+$/).nullable(),
  expectedApprovalMode: z.enum(["ask", "full"]).optional(),
  replyToId: z.string().optional(),
  onBehalfOf: z.object({
    email: z.string().trim().toLowerCase().max(254).pipe(z.email()).optional(),
    name: z.string().trim().min(1).max(120).optional(),
  }).strict().refine((who) => Boolean(who.email || who.name)).optional(),
}).strict().refine((send) => (send.text === undefined) !== (send.reaction === undefined));
