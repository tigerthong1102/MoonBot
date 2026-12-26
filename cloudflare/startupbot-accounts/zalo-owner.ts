import { WorkerEntrypoint } from "cloudflare:workers";
import { isShopOwner } from "./zalo-lifecycle";

// Only a private binding may check an enrolled account. No session or profile data is returned.
export class ZaloOwnerStatus extends WorkerEntrypoint<Env> {
  active(account:string) {
    return isShopOwner(this.env.DB,account);
  }
}
