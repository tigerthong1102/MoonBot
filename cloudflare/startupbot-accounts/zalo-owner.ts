import { WorkerEntrypoint } from "cloudflare:workers";
import { isShopOwner, registerShopOwner } from "./zalo-lifecycle";

// Only a private binding may check an enrolled account. No session or profile data is returned.
export class ZaloOwnerStatus extends WorkerEntrypoint<Env> {
  enroll(account:string) {
    return registerShopOwner(this.env.DB,account);
  }
  active(account:string) {
    return isShopOwner(this.env.DB,account);
  }
}
