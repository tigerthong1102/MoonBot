import { desktopTwinProvenance } from "../message-db.ts";
import { createPhoneTwinGrantRoutes } from "../routes/phone-twin-grants.ts";
import { PASS, type RouteContext, type RouteHandler } from "../routes/table.ts";
import { createAiTwinHost } from "./ai-twin.ts";

export function createAiTwinWithPhoneGrants(deps: Parameters<typeof createAiTwinHost>[0]) {
  const host = createAiTwinHost(deps);
  const grants = desktopTwinProvenance.phoneGrants;
  const phoneRoutes = createPhoneTwinGrantRoutes(grants,
    () => deps.blocked() ? undefined : host.desktopProofEpoch(), host.clearPersonalEvidence, deps.review);
  return {
    ...host,
    async routes(ctx: RouteContext): ReturnType<RouteHandler> {
      if (await phoneRoutes(ctx) === PASS) return host.routes(ctx);
    },
    revokeDevice(device: string) {
      host.revokeDevice(device);
      grants.forget(device);
    },
  };
}
