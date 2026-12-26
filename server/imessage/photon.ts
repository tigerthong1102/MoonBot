import { photonHttp } from "./photon-http.ts";
import { photonLineOperations } from "./photon-lines.ts";
import { photonMessageOperations } from "./photon-messages.ts";
import { photonEventWatcher } from "./photon-watch.ts";

export { PHOTON_VERSION, PhotonError } from "./photon-http.ts";
export { photonCanReply } from "./photon-messages.ts";
export type { PhotonLine, PhotonOperation, PhotonSettings } from "./photon-lines.ts";
export type { PhotonIncoming, PhotonReceipt, PhotonScope } from "./photon-messages.ts";

/**
 * Server-side Photon Beta client. Persist one provisioning key per bot before a purchase and reconcile the same
 * operation after a timeout. Provisioning keys are permanent. Message keys are guaranteed for at least 24h.
 * Persist the full line including revision, the project and its unique bot owner. A shared assignment belongs to a
 * single invited handle, which must text first; several people/projects can receive the same pool number.
 * listLines returns project-owned dedicated numbers. isAssigned checks the recorded binding, including its revision.
 * A changed dedicated resource requires fresh ownership review. Poll from the grant time with overlap and deduplicate
 * IDs because Photon reads are eventually consistent. Scoped incoming() validates the live assignment and
 * rejects a pending opt-in before looking up any conversation. Keep pairing codes and message bodies out of logs.
 * A receipt reports submission or observed state; only delivered confirms delivery. Never auto-retry an uncertain send.
 * Dedicated replies to phone numbers can fall back to carrier messaging. The caller owns the separate owner and sender
 * consent checks before supplying allowFallback. The transport accepts only actual iMessage inbound for every mode.
 * watch starts a background listener until the session's AbortSignal fires. Photon streams events project-wide.
 * The listener filters to one verified direct conversation, gives the callback no message data and resumes a cursor
 * in memory on reconnect. Keep an independent periodic scoped poll to recover from gaps and expired cursors.
 * https://photon.codes/docs/beta/messaging/imessage/lines
 * https://photon.codes/docs/beta/messaging/imessage/rcs-sms-fallback
 * https://photon.codes/docs/beta/get-started/receive-messages
 */
export function createPhotonClient(config: { projectId: string; apiKey: string }, fetchImpl: typeof fetch = fetch,
    connect?: Parameters<typeof photonEventWatcher>[3]) {
  const http = photonHttp(config, fetchImpl), lines = photonLineOperations(http);
  const { settings, getOperation, provisionDedicated, listLines, isAssigned, assignShared } = lines;
  const watch = photonEventWatcher(http, config.apiKey, lines, connect);
  return { settings, getOperation, provisionDedicated, listLines, isAssigned, assignShared, watch, ...photonMessageOperations(http, lines) };
}
export type PhotonClient = ReturnType<typeof createPhotonClient>;
