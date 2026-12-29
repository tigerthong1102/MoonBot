export const LINE_CONSENT = "linq-1";
export type LineState = {
  configured: boolean;
  busy?: boolean;
  canOrder?: boolean;
  kind?: "shared" | "dedicated";
  number?: string;
  order?: "pending" | "failed" | "uncertain";
  pairing?: { peer: string; phrase: string; expires: number };
  linked?: string;
  offer?: { token: string; provider: string; model: string };
  session?: { skipped?: boolean; lastReply?: "accepted" | "delivered"; peer: string; until: number; remaining: number; provider: string; model: string };
  skipped?: boolean;
  lastReply?: "accepted" | "delivered";
  stopped?: "changed" | "ended" | "uncertain";
};
