// Modified for StartupBot.
// Grok Build: the official `@cursor/sdk` agent, run in an engine process of its own (bridge.ts) that speaks ACP, so
// StartupBot's ACP runtime drives it like its other engines. The sign-in is the SDK's own login, kept per instance.
import { renameSync, rmSync } from "node:fs";
import type { ModelCatalog, ProviderDriver, ProviderInstance, ProviderSnapshot, SendTurnInput } from "../../contracts.ts";
import { DATA_DIR } from "../../config.ts";
import { resolveProxy } from "../../proxy-paths.ts";
import { currentEngineCatalog } from "../../model-manifest/manifest.ts";
import { DeviceAuthController, type DeviceSignIn } from "../device-auth.ts";
import { createAcpDriver, type AcpConfig, type AcpSupport } from "../acp/core.ts";
import { LiveSwitchRefused } from "../acp/driver-hooks.ts";
import { AcpReportedFailure } from "../acp/failure-words.ts";
import { catalogFromModels, GrokBuildAccountError, readGrokBuildModels, refusesPlan } from "./account.ts";
import { isCorruptCheckpointError } from "./agent-store.ts";
import { grokBuildSdkEntry, grokBuildSdkMounts, GROK_BUILD_SDK_VERSION, GROK_BUILD_SETUP } from "./local-sdk.ts";
import { paidPlanMessage, PlanVerdicts } from "./plan.ts";
import { credentialPath, ensurePrivateDirectory, grokBuildDirectory, GrokBuildCredentials, pendingCredentialPath, readCredentialFile } from "./credentials.ts";

export const GROK_BUILD_DRIVER = "grokBuild";
const DISPLAY_NAME = "Grok Build";
const BRIDGE = resolveProxy("drivers/grok-build/bridge");
const LOGIN_NOTE = "Grok Build is not signed in. Choose Sign in to Grok Build in engine setup, or set CURSOR_API_KEY for it.";
const SETTINGS_BASE = ["team", "mdm"] as const;

/** Every live instance's sign-in, by instance id: the ACP hooks name the instance, never its environment. */
const credentialsByInstance = new Map<string, GrokBuildCredentials>();

const plans = new PlanVerdicts();

/** A turn or request the account's plan refused: what a `session/*` error from the engine process, or an account read, says. */
export function planRefusal(error: unknown): boolean {
  if (error instanceof GrokBuildAccountError) return error.planRequired;
  const data = (error as { data?: { code?: unknown } } | null)?.data;
  return refusesPlan(data?.code, error instanceof Error ? error.message : undefined);
}

function credentials(instanceId: string): GrokBuildCredentials | undefined {
  return credentialsByInstance.get(instanceId);
}

/** Tests run the bridge on a fake SDK module; nothing outside the test runner can name one. */
function testSdkModule(): string | undefined {
  return process.env.VITEST ? process.env.OMB_GROK_BUILD_TEST_SDK : undefined;
}

function sdkArgs(): string[] {
  const fake = testSdkModule();
  if (fake) return ["--sdk-module", fake];
  const directory = process.env.STARTUPBOT_GROK_BUILD_SDK_DIR;
  return directory ? ["--sdk-dir", directory] : [];
}

export function grokBuildSdkVersion(): string | null {
  if (testSdkModule()) return "test";
  return grokBuildSdkEntry(process.env.STARTUPBOT_GROK_BUILD_SDK_DIR) ? GROK_BUILD_SDK_VERSION : null;
}

/** How a turn's approval level runs: Full access without the SDK's sandbox or reviewer; any other level with its reviewer,
 * and its filesystem sandbox where the SDK has one (none on Windows). The SDK raises no approval requests. */
export function grokBuildPolicy(fullAuto: boolean, platform: NodeJS.Platform = process.platform): { sandbox: boolean; autoReview: boolean } {
  return fullAuto ? { sandbox: false, autoReview: false } : { sandbox: platform !== "win32", autoReview: true };
}

/** The Cursor settings layers a turn loads: the account's team and admin policy always; the person's own MCP servers,
 * rules and plugins only when the bot takes the person's own MCP setup; the project's only at Full access. A tool
 * selection loads none of the person's or the project's, so only the selected servers are there. */
export function grokBuildSettings(turn: Pick<SendTurnInput, "mcpFromUserConfig" | "toolScope">, fullAuto: boolean): string[] {
  const own = turn.toolScope === undefined;
  return [...SETTINGS_BASE, ...(own && turn.mcpFromUserConfig ? ["user", "plugins"] : []), ...(own && fullAuto ? ["project"] : [])];
}

export function grokBuildSpawnArgs(config: AcpConfig, turn: SendTurnInput, catalog: ModelCatalog): string[] {
  const policy = grokBuildPolicy(config.fullAuto);
  return [
    "--sandbox", policy.sandbox ? "on" : "off",
    "--auto-review", policy.autoReview ? "on" : "off",
    "--settings", grokBuildSettings(turn, config.fullAuto).join(","),
    "--model", turn.model || catalog.default,
  ];
}

function loginFailure(output: string): string {
  if (/creating an SDK API key failed/i.test(output)) {
    return "Grok Build signed you in but could not create a key for StartupBot. Your team's settings may not allow API keys: ask a team admin, or set CURSOR_API_KEY for this engine.";
  }
  if (/timed out|Login failed/i.test(output)) return "Grok Build sign-in did not finish in time. Start sign-in again.";
  if (/Cannot find (module|package)/i.test(output)) return GROK_BUILD_SETUP;
  return "Grok Build sign-in did not finish. Check this server's connection, then try again.";
}

/** The SDK's login, run as `bridge.js login`: it prints the one link that finishes it and writes the minted key to the
 * instance's pending file, which becomes the sign-in only once the login command has finished. */
function deviceSignIn(): DeviceSignIn {
  return {
    provider: "grokBuild",
    product: DISPLAY_NAME,
    account: DISPLAY_NAME,
    homeEnv: "OMB_GROK_BUILD_DIR",
    homeDir: ".grok-build",
    loginArgs: [BRIDGE, "login", ...sdkArgs()],
    env: { ELECTRON_RUN_AS_NODE: "1" },
    install: GROK_BUILD_SETUP,
    failure: loginFailure,
    signedIn: (env) => {
      const directory = env.OMB_GROK_BUILD_DIR;
      if (!directory) return false;
      const pending = pendingCredentialPath(directory);
      const read = readCredentialFile(pending);
      if (!read || read === "unknown") return false;
      renameSync(pending, credentialPath(directory));
      return true;
    },
    signInState: (env) => env.OMB_GROK_BUILD_DIR ? new GrokBuildCredentials(env.OMB_GROK_BUILD_DIR, () => ({})).signInState() : "unknown",
    removeCredentials: (env) => {
      if (env.OMB_GROK_BUILD_DIR) new GrokBuildCredentials(env.OMB_GROK_BUILD_DIR, () => ({})).clear();
    },
  };
}

export const GROK_BUILD_SUPPORT: AcpSupport = {
  driverKind: GROK_BUILD_DRIVER,
  displayName: DISPLAY_NAME,
  get models() { return currentEngineCatalog("grokBuild"); },
  // A name for Settings only: the engine process is always this app's own runtime (resolveCommand).
  defaultCli: "grok-build",
  nativeSource: "grokBuild.acp",
  images: true,
  loginNote: LOGIN_NOTE,
  install: { docsUrl: "https://cursor.com/docs/api/sdk/typescript" },
  ownMcpOverHttp: "advertised",
  shareProcess: true,
  coldStartCost: "expensive",
  steer: {
    kind: "prompt",
    capability: "grokBuild.steer",
    folded: (reply) => (reply as { _meta?: { grokBuild?: { steered?: unknown } } } | null)?._meta?.grokBuild?.steered === true,
  },
  resolveCommand: async (env) => ({
    command: process.execPath,
    args: [BRIDGE, ...sdkArgs()],
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
    ro: grokBuildSdkMounts(process.env.STARTUPBOT_GROK_BUILD_SDK_DIR),
  }),
  spawnArgs: (config, turn) => grokBuildSpawnArgs(config, turn, GROK_BUILD_SUPPORT.models),
  // The model changes inside a live session (session/set_model), so it does not start another process.
  spawnContractArgs: (config, turn) => grokBuildSpawnArgs(config, { ...turn, model: undefined }, GROK_BUILD_SUPPORT.models),
  transformEnv: (env) => {
    for (const name of ["GROK_BUILD_API_KEY", "CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"]) delete env[name];
  },
  resolveModels: async (_env, _config, instanceId) => {
    if (!grokBuildSdkVersion()) throw new Error(GROK_BUILD_SETUP);
    const current = credentials(instanceId)?.current();
    if (!current) throw new Error(LOGIN_NOTE);
    try {
      const models = await readGrokBuildModels(current.apiKey);
      plans.note(instanceId, current.apiKey, "paid");
      return catalogFromModels(models, currentEngineCatalog("grokBuild"));
    } catch (error) {
      if (error instanceof GrokBuildAccountError && (error.planRequired || error.signedOut)) plans.note(instanceId, current.apiKey, error.planRequired ? "required" : "rejected");
      throw error;
    }
  },
  classifyError: (error) => {
    if (planRefusal(error)) {
      // The next status read asks the account again, so every view of this engine says so too.
      plans.forget();
      return "inactive_subscription";
    }
    const kind = (error as { data?: { grokBuild?: unknown } } | null)?.data?.grokBuild;
    if (kind === "auth" || (error instanceof GrokBuildAccountError && error.signedOut)) return "invalid_credentials";
    if (kind === "rate_limit") return "quota_or_region_restriction";
    if (kind === "network") return "upstream_outage";
    return undefined;
  },
  describeAccountError: (code) => code === "invalid_credentials"
    ? "Grok Build refused this sign-in. Sign in to Grok Build again in engine setup."
    : code === "inactive_subscription" ? paidPlanMessage("login") : undefined,
  accountErrorText: (code) => code === "inactive_subscription" ? { key: "chat.notice.grokBuildPaidPlan" } : undefined,
  reportedFailure: (error) => {
    const kind = (error as { data?: { grokBuild?: unknown } } | null)?.data?.grokBuild;
    if (kind !== "corrupt_checkpoint" && !isCorruptCheckpointError(error)) return undefined;
    return Object.assign(
      new AcpReportedFailure({
        message: "Grok Build's saved session checkpoint could not be read, so this conversation could not continue in that session. Send your message again to continue in a new session.",
      }, false),
      { acpSessionBroken: true, acpSessionFailure: true },
    );
  },
  pickAuthMethod: (methods) => methods.some((method) => method.id === "openmausbot-key") ? "openmausbot-key" : null,
  authMeta: (_env, instanceId) => {
    const apiKey = instanceId ? credentials(instanceId)?.current()?.apiKey : undefined;
    return apiKey ? { apiKey } : undefined;
  },
  authFailure: "fail",
  requireAuthenticationBeforeSpawn: true,
  // Security: the SDK raises no approval requests, so nothing could ask the person before it controls their own computer.
  localComputerFullAccessOnly: true,
  isAuthenticated: async (_env, _config, instanceId) => {
    if (!grokBuildSdkVersion()) return false;
    const current = credentials(instanceId)?.current();
    if (!current) return false;
    // Unknown is not signed in: only a positive answer from Cursor's account endpoint unlocks a turn.
    return (await plans.check(instanceId, current.apiKey)).verdict === "paid";
  },
  snapshot: async (_env, _config, instanceId): Promise<ProviderSnapshot> => {
    const version = grokBuildSdkVersion();
    if (!version) return { state: "unavailable", reason: GROK_BUILD_SETUP, sdkSetup: "grok" };
    const current = credentials(instanceId)?.current();
    if (!current) return { state: "available", version, authenticated: false };
    const { verdict, email } = await plans.check(instanceId, current.apiKey);
    const known = current.email ?? email;
    const account = { method: current.method, ...(known ? { email: known } : {}) };
    if (verdict === "required") {
      return {
        state: "available", version, authenticated: false, account,
        paidPlanRequired: current.method, authenticationUnavailableReason: paidPlanMessage(current.method),
      };
    }
    if (verdict === "unknown") {
      return { state: "available", version, authenticated: false, unverified: true, account,
        authenticationUnavailableReason: "Grok Build account status could not be verified. Check the connection and try again." };
    }
    return { state: "available", version, authenticated: verdict === "paid", account };
  },
  async configureSession({ request, sessionId, turn, currentModelId }) {
    if (!turn.model || turn.model === currentModelId) return;
    try {
      await request("session/set_model", { sessionId, modelId: turn.model });
    } catch (error) {
      throw new LiveSwitchRefused(`Grok Build did not switch to ${turn.model}: ${(error as Error).message}`);
    }
  },
};

const acpDriver = createAcpDriver(GROK_BUILD_SUPPORT);

export const GrokBuildDriver: ProviderDriver<AcpConfig> = {
  ...acpDriver,
  metadata: { ...acpDriver.metadata, displayName: DISPLAY_NAME },
  async create(input): Promise<ProviderInstance> {
    const directory = grokBuildDirectory(input.instanceId, DATA_DIR);
    // Only credentials explicitly saved for this provider instance may override its browser sign-in. Inherited host
    // variables belong to the operator process and must never impersonate the person signing in from this instance.
    const store = new GrokBuildCredentials(directory, () => input.environment);
    credentialsByInstance.set(input.instanceId, store);
    const base = await acpDriver.create({ ...input, config: { ...input.config, cli: process.execPath } });
    const signIn = new DeviceAuthController(deviceSignIn(), {
      cli: process.execPath,
      environment: () => {
        ensurePrivateDirectory(directory);
        const env: Record<string, string | undefined> = { ...process.env, ...input.environment, OMB_GROK_BUILD_DIR: directory };
        for (const name of ["GROK_BUILD_API_KEY", "CURSOR_API_KEY", "CURSOR_AUTH_TOKEN"]) delete env[name];
        return env;
      },
      onAuthenticated: async () => { await base.refreshModels?.(); },
    });
    const dropPending = () => rmSync(pendingCredentialPath(directory), { force: true });
    return {
      ...base,
      get models() { return base.models; },
      get modelsUnconfirmed() { return base.modelsUnconfirmed; },
      get modelsUnreadable() { return base.modelsUnreadable; },
      get startupModelRefresh() { return base.startupModelRefresh; },
      startAuthentication: async () => {
        if (!grokBuildSdkVersion()) throw new Error(GROK_BUILD_SETUP);
        dropPending();
        return signIn.start();
      },
      // Signed in to an account whose plan cannot run MausBot: the sign-in ends saying so, not "connected".
      getAuthentication: async (flowId) => {
        const status = await signIn.get(flowId);
        if (status.phase !== "succeeded") return status;
        const current = store.current();
        if (!current || (await plans.check(input.instanceId, current.apiKey)).verdict !== "required") return status;
        return { ...status, phase: "failed", reason: "plan_required", message: paidPlanMessage(current.method) };
      },
      cancelAuthentication: async () => {
        try { await signIn.cancel(); } finally { dropPending(); }
      },
      signOut: async () => {
        await signIn.signOut();
        plans.forget(input.instanceId);
        await base.adapter.stopAll();
        await base.refreshModels?.().catch(() => {});
      },
      dispose: async () => {
        await signIn.dispose().catch(() => {});
        if (credentialsByInstance.get(input.instanceId) === store) credentialsByInstance.delete(input.instanceId);
        await base.dispose();
      },
    };
  },
};
