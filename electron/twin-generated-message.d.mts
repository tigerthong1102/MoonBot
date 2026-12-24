export const generatedReviewWindowMs: number;
export const generatedRoomLimit: 8;

export type GroupMandate = { name: string; instructions: string; context: "none" | "recent" | "summary"; approval: "automatic" | "each-step" };
export type GroupContextEntry = { seq: number; text: string };
export type DiscussionTurn = { number: number; limit: number; topicLength: number; previous: string | null; host?: true };
export function generatedMandateInput(question: string, context: readonly GroupContextEntry[], turn?: DiscussionTurn): string;

type Identity = { origin: string; owner: string; pairing: string; id: string };
export function generatedGrantMessage(input: Identity & { dailyLimit?: number; twin: string; revision: number; rooms: string[]; expires: number; provider: { key: string; name: string; model: string; destination: string; mandate?: GroupMandate; delegatedGroup?: true; release?: string; lesson?: { question: string; answer: string; format: string }; recipient?: string } }): string;
export function generatedPostMessage(input: Identity & { dailyLimit?: number; source: number; room: string; rooms?: string[]; kind?: string; reviewed?: boolean; mandate?: GroupMandate; delegatedGroup?: true; release?: string; recipient?: string; nonce: string; expires: number; inputHash: string; answer: string }): string;

export function generatedRoomKinds(rooms: readonly string[]): ("direct" | "group")[];

export function generatedRenewalMessage(input: Identity & {nonce: string; expires:number}): string;
