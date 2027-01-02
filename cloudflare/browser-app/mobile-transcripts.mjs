import {WorkerEntrypoint} from "cloudflare:workers";
import {mobileTranscript} from "../../apps/ai-pilot/account-transcript.mjs";

export {currentTurn,replyAccountTranscript} from "../../apps/ai-pilot/account-reply.mjs";

export class MobileTranscripts extends WorkerEntrypoint {
  company(identity,input) {
    return this.env.GATEWAY.getByName("owned-issuer-v1").companyProfile(identity,input);
  }
  reply(identity,input) {
    return this.env.GATEWAY.getByName("owned-issuer-v1").replyAccountTranscript(identity,input);
  }
  read(owner,query) {
    if (typeof owner!=="string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(owner)) throw Error("Missing account");
    return this.env.GATEWAY.getByName("owned-issuer-v1").readAccountTranscript(owner,query);
  }
}

export function readAccountTranscript(ledger,owner,query) {
  ledger.requireOpen(owner);
  return mobileTranscript(ledger.db,owner,query);
}
