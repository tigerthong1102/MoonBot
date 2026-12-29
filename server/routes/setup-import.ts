// Modified for StartupBot.
import { join } from "node:path";

import { z } from "zod";
import { homedir } from "node:os";

import { claudeUserMcpEnabled, DATA_DIR, type AppConfig } from "../config.ts";
import { importGrokAssets, type GrokAssetsHost } from "../grok-assets.ts";
import { importGrokHistory, type GrokHistoryStore } from "../grok-history.ts";
import { lookForGrokBot, removeOldCursorSignIn } from "../grok-local.ts";
import { createGrokMove, GROK_CONNECTOR_KEY_FILE, type GrokMove, type GrokMoveHost } from "../grok-link.ts";
import { applySetupImport, detectSetup, thisMachine, type SetupHost, type SetupMachine } from "../setup-import.ts";
import type { BusyFlag } from "./config.ts";
import { createZaloReplyRoutes } from "./zalo-approved-send.ts";
import { createZaloErasureRoutes } from "./zalo-erasure.ts";
import { createZaloKnowledgeRoutes } from "./zalo-knowledge-bookmarks.ts";
import { createZaloPairingRoutes } from "./zalo-pairing.ts";
import { createZaloWorkflowReviewRoutes } from "./zalo-workflow-review.ts";
import { zaloPeriodService } from "./zalo-period-report.ts";
export { zaloPeriodService };
import { createZaloOfficialRoutes, zaloOwnerQrEnabled, zaloOwnerDiscoveryEnabled } from "./zalo-official.ts";
import { createZaloOwnerLocalReplyRoutes } from "./zalo-owner-local-reply.ts";
import { createZaloClawbotSession } from "../zalo-clawbot-session.ts";
import { createZaloClawbotSessionRoutes } from "./zalo-clawbot-session.ts";
import { createZaloOwnerDiscovery } from "../zalo-owner-discovery.ts";
import { createZaloOwnerDiscoveryRoutes } from "./zalo-owner-discovery.ts";
import { createZaloOwnerPairingRoutes } from "./zalo-owner-pairing.ts";
import { createZaloOwnerChatRoutes } from "./zalo-owner-chat.ts";
import { createZaloOwnerRuntimeRoutes } from "./zalo-owner-runtime.ts";
import type { ZaloDesktopCredentials } from "../zalo-desktop-credentials.ts";
import type { ZaloPersonalDesktopCredentials } from "../zalo-personal-desktop-credentials.ts";
import { createZaloPersonalLogin } from "../zalo-personal-login.ts";
import { createZaloPersonalLoginRoutes } from "./zalo-personal-login.ts";
import { createZaloPersonalRuntime } from "../zalo-personal-runtime.ts";
import { acquireZaloPersonalLease } from "../zalo-personal-lease.ts";
import { openZaloPrivateDatabase } from "../zalo-private-database.ts";
import { createZaloPersonalRuntimeRoutes } from "./zalo-personal-runtime.ts";
import { isZaloLocalModel } from "../zalo-owner-local-model.ts";
import { eraseZaloPersonalAccount } from "../zalo-personal-removal.ts";
import type { ZaloOaDesktopCredentials } from "../zalo-oa-desktop-credentials.ts";
import { createZaloOaConnectionRoutes } from "./zalo-oa-connection.ts";
import type { createZaloOaRuntimeHost } from "../zalo-oa-runtime-host.ts";
import { createZaloOaRuntimeRoutes } from "./zalo-oa-runtime.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface SetupImportRouteDeps {
  zaloCredentials?: ZaloDesktopCredentials;
  zaloPersonalCredentials?: ZaloPersonalDesktopCredentials;
  zaloOaCredentials?: ZaloOaDesktopCredentials;
  zaloOaRuntime?: ReturnType<typeof createZaloOaRuntimeHost>;
  zaloOaConnection?: RouteHandler;
  /** True only on the desktop app's own server. Never on `openmausbot serve`, where any local process, a bot's shell
   * among them, is the owner's loopback; nor on a Cloud home or a hosted organization server, whose files are not the
   * person's own. */
  local: boolean;
  onLocalReportScheduleChanged?: () => void;
  cfg: Pick<AppConfig, "mcpServers" | "features">;
  store: GrokHistoryStore & GrokAssetsHost["store"];
  grokAssets: Omit<GrokAssetsHost, "store">;
  mcpConfigBusy: BusyFlag;
  mcpPolicyRefusal(name: string, server: object): string | undefined;
  persistMcpServers(next: Record<string, unknown>): void;
  /** The computer whose files are read; tests point it at a fixture home. */
  machine?: () => SetupMachine;
  dataDir?: string;
  grokMove?: GrokMove;
  /** Where the Grok Bot connector hands tasks. Absent, the connector only moves Bots. */
  grokHost?: GrokMoveHost;
}

export const SETUP_IMPORT_PATH = "/api/setup-import";
export const GROK_LOOK_PATH = "/api/setup-import/grok";
export const GROK_CONNECTOR_PATH = "/api/setup-import/grok/connector";
export const GROK_HISTORY_PATH = "/api/setup-import/grok/history";
export const GROK_ASSETS_PATH = "/api/setup-import/grok/assets";
const LOCAL_ONLY = "Only the desktop app on the computer running StartupBot can bring in that computer's skills and tools.";
const requestSchema = z.object({ skills: z.boolean().optional(), tools: z.boolean().optional() }).strict();
const historySchema = z.object({ botId: z.string().min(1).max(200), grokName: z.string().trim().min(1).max(500) }).strict();

/** GET finds what is new here; POST brings in the chosen kinds. The Grok Bot connector: POST turns the link on (its
 * address is on the connected-apps service, which relays each call to this server over a socket this server opens) or,
 * with `taken`, lets go of what the person imported; GET reads the link, what arrived and the last handoffs; DELETE
 * turns it off. POST …/grok/history brings a moved Bot's chat over from the Grok Bot app on this computer. POST
 * …/grok/assets writes the pages and files that arrived for a moved Bot into its folder and lets go of them. On the
 * desktop app's own server a link left on comes back on as the server starts. Only the owner's own
 * loopback, never a paired device, a browser elsewhere, a bot's shell on a service server, a Cloud home or a hosted server. */
export function createSetupImportRoutes(deps: SetupImportRouteDeps): RouteHandler {
  removeOldCursorSignIn(deps.dataDir ?? DATA_DIR);
  const machine = deps.machine ?? thisMachine;
  const grokMove = deps.grokMove
    ?? createGrokMove({ host: deps.grokHost, ...(deps.local ? { keyFile: join(deps.dataDir ?? DATA_DIR, GROK_CONNECTOR_KEY_FILE) } : {}) });
  const host: SetupHost = {
    mcpServers: () => deps.cfg.mcpServers ?? {},
    mcpPolicyRefusal: deps.mcpPolicyRefusal,
    persistMcpServers: deps.persistMcpServers,
    mcpConfigBusy: deps.mcpConfigBusy,
    claudeUserMcp: () => claudeUserMcpEnabled(deps.cfg),
  };
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (path === GROK_LOOK_PATH) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      if (!deps.local || auth.kind !== "loopback" || auth.trust === "service") return json(res, 403, { error: LOCAL_ONLY });
      res.setHeader("Cache-Control", "no-store");
      return json(res, 200, lookForGrokBot(machine()));
    }
    if (path === GROK_CONNECTOR_PATH) {
      if (method !== "GET" && method !== "POST" && method !== "DELETE") return json(res, 405, { error: "method not allowed" });
      if (!deps.local || auth.kind !== "loopback" || auth.trust === "service") return json(res, 403, { error: LOCAL_ONLY });
      res.setHeader("Cache-Control", "no-store");
      // As for POST below: a page in a browser cannot send this type across origins.
      if (method === "POST" && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const after = Number(url.searchParams.get("after") ?? "0");
      if (!Number.isSafeInteger(after) || after < 0) return json(res, 400, { error: "after must be a number" });
      try {
        if (method !== "POST") return json(res, 200, method === "DELETE" ? await grokMove.end() : grokMove.look(after));
        const taken = (await readBody(req, 4_096) as { taken?: unknown } | null)?.taken;
        if (taken === undefined) return json(res, 200, await grokMove.connect());
        if (!Number.isSafeInteger(taken) || (taken as number) < 0) return json(res, 400, { error: "taken must be a number" });
        return json(res, 200, grokMove.taken(taken as number));
      } catch (error) {
        return json(res, 502, { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (path === GROK_HISTORY_PATH || path === GROK_ASSETS_PATH) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!deps.local || auth.kind !== "loopback" || auth.trust === "service") return json(res, 403, { error: LOCAL_ONLY });
      res.setHeader("Cache-Control", "no-store");
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const parsed = historySchema.safeParse(await readBody(req, 4_096));
      if (!parsed.success) return json(res, 400, { error: "Name the bot and its Grok Bot." });
      const { botId, grokName } = parsed.data;
      if (path === GROK_HISTORY_PATH) {
        const answer = importGrokHistory(deps.store, machine(), botId, grokName);
        return answer ? json(res, 200, answer) : json(res, 404, { error: "bot not found" });
      }
      const assets = grokMove.assetsFor(grokName);
      const answer = await importGrokAssets({ ...deps.grokAssets, store: deps.store }, botId, assets);
      if (!answer) return json(res, 404, { error: "bot not found" });
      grokMove.dropAssets(assets.map((asset) => asset.seq));
      return json(res, 200, answer);
    }
    if (path !== SETUP_IMPORT_PATH) return PASS;
    if (method !== "GET" && method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!deps.local || auth.kind !== "loopback" || auth.trust === "service") return json(res, 403, { error: LOCAL_ONLY });
    res.setHeader("Cache-Control", "no-store");
    if (method === "GET") return json(res, 200, detectSetup(machine(), host));
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }
    const parsed = requestSchema.safeParse(await readBody(req, 4_096));
    if (!parsed.success || (!parsed.data.skills && !parsed.data.tools)) {
      return json(res, 400, { error: "Choose skills, tools or both." });
    }
    return json(res, 200, applySetupImport(machine(), host, parsed.data));
  };
}

export function createDesktopImportRoutes(deps: SetupImportRouteDeps): RouteHandler[] & { shutdown(): void } {
  const sessions = createZaloClawbotSession({ allowed: zaloOwnerQrEnabled });
  const personalEnabled = () => deps.local && process.env.STARTUPBOT_ZALO_PERSONAL_PILOT === "1";
  const runtimeEnabled = () => personalEnabled() && process.platform !== "win32";
  const openPersonalDb = () => openZaloPrivateDatabase(homedir(), "inbox.sqlite", true);
  const lease = (accountId: string) => acquireZaloPersonalLease(homedir(), accountId);
  const personalRuntime = deps.zaloPersonalCredentials && createZaloPersonalRuntime({ enabled: runtimeEnabled,
    credentials: deps.zaloPersonalCredentials, openDatabase: openPersonalDb, acquireLease: lease,
    autoConfig: () => process.platform === "darwin" && process.env.STARTUPBOT_ZALO_PERSONAL_AUTO_REPLY === "1" && isZaloLocalModel(process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL ?? "")
      ? process.env.STARTUPBOT_ZALO_OWNER_LOCAL_MODEL : undefined });
  const personal = deps.zaloPersonalCredentials && personalRuntime && createZaloPersonalLogin({ allowed: personalEnabled,
    credentials: deps.zaloPersonalCredentials, onRemove: accountId => {
      const unblock = personalRuntime.blockAccount(accountId);
      try { const release = process.platform === "win32" ? () => {} : lease(accountId); return () => { try { release(); } finally { unblock(); } }; }
      catch { unblock(); throw Error("unavailable"); }
    }, onRemoved: accountId => { if (process.platform === "win32") return; const db = openPersonalDb();
      try { eraseZaloPersonalAccount(db, accountId); } finally { db.close(); } } });
  const discovery = createZaloOwnerDiscovery({ allowed: zaloOwnerDiscoveryEnabled });
  const ownerRuntime = createZaloOwnerRuntimeRoutes(deps.local, discovery, undefined, undefined, undefined, deps.zaloCredentials);
  return Object.assign([
    createSetupImportRoutes(deps),
    ...(personal && personalRuntime ? [
      createZaloPersonalLoginRoutes(deps.local, personal, personalEnabled),
      createZaloPersonalRuntimeRoutes(deps.local, runtimeEnabled, personalRuntime, personal, openPersonalDb, lease),
    ] : []),
    createZaloOfficialRoutes(deps.local),
    deps.zaloOaConnection ?? createZaloOaConnectionRoutes(deps.local, deps.zaloOaCredentials, undefined, undefined, undefined, deps.zaloOaRuntime?.beginRemoval),
    ...(deps.zaloOaRuntime ? [createZaloOaRuntimeRoutes(deps.local, deps.zaloOaRuntime)] : []),
    createZaloPairingRoutes(deps.local),
    createZaloReplyRoutes(deps.local),
    createZaloOwnerLocalReplyRoutes(deps.local, undefined, undefined, undefined, undefined, sessions),
    createZaloClawbotSessionRoutes(deps.local, sessions),
    createZaloOwnerDiscoveryRoutes(deps.local, discovery),
    createZaloOwnerPairingRoutes(deps.local, discovery, undefined, undefined, undefined, deps.zaloCredentials, ownerRuntime),
    ownerRuntime,
    createZaloOwnerChatRoutes(deps.local, discovery, ownerRuntime, deps.zaloCredentials),
    createZaloWorkflowReviewRoutes(deps.local),
    createZaloErasureRoutes(deps.local),
    zaloPeriodService(deps.local, { onChanged: deps.onLocalReportScheduleChanged }).route,
    createZaloKnowledgeRoutes(deps.local),
  ], { shutdown: () => {
    ownerRuntime.shutdown(); discovery.shutdown();
    personalRuntime?.shutdown(); personal?.cancel();
  } });
}
