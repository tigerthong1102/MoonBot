import type { DatabaseSync } from "node:sqlite";
import { probeZaloOfficialToken } from "../../../server/zalo-official.ts";
import { runOfficialRoundtrip } from "../zalo-official/roundtrip.ts";

type Candidate = { botToken: string; botId?: string; ownerId?: string };

/** Isolated, explicitly authorized qualification; this does not connect the product. */
export async function qualifyClawbotRoundtrip(options: {
  candidate: Candidate;
  expires: number;
  db: DatabaseSync;
  announce: (challenge: string) => void;
  confirmDedicatedBot: boolean;
  confirmSingleReply: boolean;
  confirmZeroProviderCost: boolean;
  signal: AbortSignal;
  request: typeof fetch;
  now?: () => number;
}) {
  const { candidate, signal, request, now = Date.now } = options;
  if (!options.confirmDedicatedBot || !options.confirmSingleReply || !options.confirmZeroProviderCost) return "confirmation-required";
  if (signal.aborted) return "cancelled";
  if (!Number.isSafeInteger(options.expires) || now() >= options.expires) return "expired";
  const remaining = options.expires - now();
  if (remaining <= 0) return "expired";
  const timeout = AbortSignal.timeout(Math.min(remaining, 2_147_483_647));
  const sessionSignal = AbortSignal.any([signal, timeout]);
  const guardedRequest: typeof fetch = async (input, init) => {
    if (sessionSignal.aborted || now() >= options.expires) throw new Error("expired");
    const response = await request(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, sessionSignal]) : sessionSignal });
    if (sessionSignal.aborted || now() >= options.expires) {
      await response.body?.cancel().catch(() => {});
      throw new Error("expired");
    }
    return response;
  };
  let accountId: string;
  try {
    const identity = await probeZaloOfficialToken(candidate.botToken, sessionSignal, guardedRequest);
    accountId = identity.accountId;
    if (candidate.botId && candidate.botId !== accountId) return "identity-mismatch";
  } catch {
    return signal.aborted ? "cancelled" : timeout.aborted || now() >= options.expires ? "expired" : "identity-unavailable";
  }
  if (signal.aborted) return "cancelled";
  if (now() >= options.expires) return "expired";
  return runOfficialRoundtrip({ accountId, token: candidate.botToken, db: options.db, announce: options.announce, request: guardedRequest, signal: sessionSignal,
    beforeArm: () => { if (sessionSignal.aborted || now() >= options.expires) throw new Error("expired"); },
  });
}
