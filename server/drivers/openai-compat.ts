// Modified for StartupBot.
import { openRouterTokenRates, isStandardOpenRouterQuoteRoute } from "../../shared/openrouter-catalog-price.ts";
import { desktopLocalHost } from "../desktop-local.ts";
import { isIP } from "node:net";

// Transcript-replay driver for OpenRouter, Groq, Together, llama.cpp, and
// other endpoints that speak the OpenAI chat-completions contract.
import { titleCaseModelId, type ModelCatalog, type ProviderDriver } from "../contracts.ts";
import { onWorkspaceServer, operatorEnvKey } from "../credential-env.ts";
import { isLoopback } from "../provider-key-check.ts";
import { isGlmOrigin } from "../../shared/glm-provider.ts";
import { directHostApiKey, idsFromModelsPayload, lmStudioV1Catalog } from "./local-inject.ts";
import { isContextName, isOllama, pickedName, serveWithWindow } from "./ollama-context.ts";
import { isOllamaServer, OLLAMA_PLACEHOLDER_KEY, ollamaOrigin, ollamaUnavailable, onOllamaPort, probeOllama, thinkingEffort, type OllamaModel, type OllamaStatus } from "./ollama.ts";
import { createOpenAIChatRuntime } from "./openai-chat.ts";
import { decodeCustomHeaders, type OpenAICompatCustomHeadersConfig } from "./openai-compat-headers.ts";
import { API_EFFORTS, OPENAI_REASONING, decodeReasoningEfforts, reasoningBody, reasoningCatalog, reasoningChoices, rememberReasoning, waitForCatalog, type ReasoningChoices } from "./compat-reasoning.ts";
import {
  freeDefault, freeFallbackCatalog, freeLabel, freeToolModels, freeToolsFirst, isOpenRouterOrigin, openRouterFreeTier,
  supportsRouterChat, textOnlyModels, withOpenRouterTurns, type OpenRouterModelRow,
} from "./openrouter-free.ts";

const DRIVER_KIND = "openai-compat";
const DEFAULT_IDLE_TIMEOUT_MS = 180_000;
const idleTimeoutMs = () => {
  const raw = process.env.OPENMAUS_OPENAI_COMPAT_IDLE_TIMEOUT_MS;
  if (!raw) return DEFAULT_IDLE_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1_000 && value <= 2_147_483_647 ? value : DEFAULT_IDLE_TIMEOUT_MS;
};
const LIVENESS_EVERY_MS = 30_000;
const livenessEveryMs = () => {
  const value = Number(process.env.OPENMAUS_OPENAI_COMPAT_PROBE_MS);
  return Number.isSafeInteger(value) && value >= 100 ? value : LIVENESS_EVERY_MS;
};
/** Ollama, LM Studio or llama.cpp on this machine or a home or office network: asking it for its models is free. */
export function onThisNetwork(url: string): boolean {
  let host: string;
  try { host = new URL(url).hostname.replace(/^\[|\]$/g, ""); } catch { return false; }
  if (isLoopback(host) || host.endsWith(".local")) return true;
  // A name is not an address: `10.example.com` is someone else's server, and only a literal in these ranges is ours.
  if (isIP(host) === 0) return false;
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /^f[cd][0-9a-f]{2}:/i.test(host);
}
const DEFAULT_MODELS: ModelCatalog = {
  default: "meta-llama/llama-3.3-70b-instruct",
  options: [
    { id: "meta-llama/llama-3.3-70b-instruct", label: "Llama 3.3 70B (OpenRouter)", custom: true },
    { id: "llama-3.3-70b-versatile", label: "Llama 3.3 70B (Groq)", custom: true },
  ],
};

const NO_MODELS: ModelCatalog = { default: "", options: [] };
const OLLAMA_STATUS_MS = 5_000;
const OLLAMA_FIRST_LIST_MS = 2_000;

/** Qwen3.6's chat template drops earlier turns' thinking unless asked to keep it, which changes the prompt's start at every
 * new message; a hybrid model then reads it all again. llama.cpp, vLLM and SGLang pass these to the template, and a
 * template without the option ignores it. https://huggingface.co/Qwen/Qwen3.6-35B-A3B#preserve-thinking */
const KEEP_EARLIER_THINKING = { preserve_thinking: true };

const EFFORT_CHOICES = API_EFFORTS.map((id) => ({ id, label: titleCaseModelId(id, /[-_ ]+/) }));
const withEffort = (effort: string | undefined) => effort ? { reasoning_effort: effort } : {};
const localFacts = ({ bytes, parameters, quantization, tools, vision }: OllamaModel) => ({
  ...(bytes ? { bytes } : {}), ...(parameters ? { parameters } : {}), ...(quantization ? { quantization } : {}),
  ...(tools !== undefined ? { tools } : {}), ...(vision !== undefined ? { vision } : {}),
});

const DEFAULT_KEY_ENV = "OPENAI_COMPAT_API_KEY";
/** A provider's own key: such an instance never falls back to the workspace OpenAI-compatible key, URL,
 * model or routing. */
const OWN_KEY_ENVS = new Set(["OMB_OPENAI_API_KEY", "OMB_OPENROUTER_API_KEY"]);

const OPENAI_MODELS: ModelCatalog = {
  default: "gpt-5",
  options: [
    { id: "gpt-5", label: "gpt-5" },
    { id: "gpt-5-mini", label: "gpt-5-mini" },
  ],
};

/** Gemini takes a clip inline in the request; a larger one keeps going as sampled frames. */
const GEMINI_VIDEO_BYTES = 12 * 1024 * 1024;

/** Google's Gemini API, added as an OpenAI-compatible server (Settings → API keys → Other). */
function isGeminiOrigin(url: string): boolean {
  try {
    return new URL(url).origin === "https://generativelanguage.googleapis.com";
  } catch {
    return false;
  }
}

/** Gemini's /models names each model "models/<id>" and also lists embedding, speech, image and live-audio models. */
function geminiChatModelId(id: string): string | null {
  const bare = id.replace(/^models\//, "");
  return bare.startsWith("gemini-") && !/embedding|tts|image|live|native-audio/.test(bare) ? bare : null;
}

/** OpenAI's /models also lists embeddings, speech, images, moderation and Responses-only models. */
export function isOpenAIChatModel(id: string): boolean {
  if (id.startsWith("ft:")) {
    const parts = id.split(":");
    if (parts.length < 4 || !parts.at(-1)) return false;
    id = parts[1]!;
  }
  if (!/^(gpt-|chatgpt-|o\d)/i.test(id)) return false;
  return !/(audio|realtime|tts|transcribe|search|image|embedding|moderation|instruct|codex|computer-use|deep-research|-pro\b)/i.test(id);
}

export interface OpenAICompatConfig {
  tools?: boolean;
  url: string;
  apiKeyEnv: string;
  /** Which model list the server serves besides /models: OpenAI's own, LM Studio's native /api/v1/models, or
   * Ollama's /api/tags. */
  catalog?: "openai" | "lmstudio" | "ollama";
  key?: string;
  model?: string;
  provider?: string;
  managedModels?: string[];
  /** Optional model-specific reasoning choices for endpoints that do not advertise them. */
  reasoningEfforts?: Record<string, string[]>;
  /** How long a turn waits for the next piece of a reply before giving up; unset follows the server's default. */
  replyWaitMinutes?: number;
  /** Opt-in outbound HTTP headers with trusted runtime variables such as {threadId}. */
  customHeaders?: OpenAICompatCustomHeadersConfig;
  /** The server serves a local model from an address that is not on this machine or network: a tunnel, a VPN
   * hostname or a reverse proxy in front of Ollama, LM Studio or llama.cpp. Local-model turn handling applies. */
  local?: boolean;
  /** Requests the server serves at once: raises the local-server queue past its conservative single slot. For
   * servers that batch concurrent requests themselves (oMLX's max_concurrent_requests, vLLM, …) — without it, turns
   * to the same origin are serialized one at a time to spare llama.cpp's shared KV cache. */
  localConcurrency?: number;
}

/** Whether a turn on this server gets local-model handling: text-form tool-call recovery, the repeat guard and
 * corrective rounds. An address on this network says yes on its own; `local` opts in one that is not. */
export function servesLocalModel(config: Pick<OpenAICompatConfig, "url" | "local">): boolean {
  return config.local === true || onThisNetwork(config.url);
}

const CATALOGS = ["openai", "lmstudio", "ollama"] as const;
export const MAX_REPLY_WAIT_MINUTES = 60;
const isReplyWait = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_REPLY_WAIT_MINUTES;

function positiveTokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** The window a /models row advertises: OpenRouter's context_length and top_provider.context_length, vLLM's
 * max_model_len and the like. A serving provider may cap the usable window below the model's nominal one. */
export function advertisedContextWindow(row: Record<string, unknown>): number | undefined {
  const limits = ["context_length", "context_window", "max_model_len", "max_context_length", "contextWindow"].map((key) => positiveTokens(row[key]));
  const provider = row.top_provider;
  if (provider && typeof provider === "object") limits.push(positiveTokens((provider as Record<string, unknown>).context_length));
  const valid = limits.filter((value): value is number => value !== undefined);
  return valid.length ? Math.min(...valid) : undefined;
}

function isOpenRouterUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

const isClaudeModel = (model: string) => /^anthropic\//iu.test(model);

/** OpenRouter caches a Claude prompt only when asked; `session_id` keeps one thread on the provider that holds its cache.
 * https://openrouter.ai/docs/features/prompt-caching */
function openRouterPromptCache(threadId: string | undefined): Record<string, unknown> {
  return { cache_control: { type: "ephemeral" }, ...(threadId ? { session_id: threadId } : {}) };
}

function loopbackLmStudioV1Url(baseUrl: string): string | null {
  try {
    const url = new URL(baseUrl);
    const host = url.hostname.toLowerCase();
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return null;
    if (url.pathname.replace(/\/+$/, "") !== "/v1") return null;
    return `${url.origin}/api/v1/models`;
  } catch {
    return null;
  }
}

function decodeConfig(raw: unknown): OpenAICompatConfig {
  const config = (raw ?? {}) as Record<string, unknown>;
  const reasoningEfforts = decodeReasoningEfforts(config.reasoningEfforts);
  if (config.tools !== undefined && typeof config.tools !== "boolean") throw new Error("tools must be a boolean");
  if (config.managedModels !== undefined && (!Array.isArray(config.managedModels) || !config.managedModels.length || config.managedModels.some(model => typeof model !== "string" || !model.trim()))) throw new Error("Invalid managed models.");
  const ownKey = typeof config.apiKeyEnv === "string" && OWN_KEY_ENVS.has(config.apiKeyEnv);
  if (config.catalog !== undefined && !CATALOGS.includes(config.catalog as never)) throw new Error("catalog must be \"openai\", \"lmstudio\" or \"ollama\"");
  if (config.replyWaitMinutes !== undefined && !isReplyWait(config.replyWaitMinutes)) throw new Error(`replyWaitMinutes must be a whole number from 1 to ${MAX_REPLY_WAIT_MINUTES}`);
  if (config.local !== undefined && typeof config.local !== "boolean") throw new Error("local must be a boolean");
  const envUrl = ownKey ? undefined : process.env.OPENAI_COMPAT_URL;
  const inherits = !ownKey && onWorkspaceServer(config.url, envUrl);
  return {
    ...(config.tools !== undefined ? { tools: config.tools as boolean } : {}),
    ...(config.managedModels ? { managedModels: config.managedModels as string[] } : {}),
    ...(reasoningEfforts ? { reasoningEfforts } : {}),
    ...(isReplyWait(config.replyWaitMinutes) ? { replyWaitMinutes: config.replyWaitMinutes } : {}),
    ...(config.local === true ? { local: true } : {}),
    ...(config.customHeaders !== undefined ? { customHeaders: decodeCustomHeaders(config.customHeaders) } : {}),
    url: (typeof config.url === "string" && config.url ? config.url : envUrl || "https://openrouter.ai/api/v1")
      .replace(/\/+$/, ""),
    apiKeyEnv: typeof config.apiKeyEnv === "string" && config.apiKeyEnv
      ? config.apiKeyEnv
      : DEFAULT_KEY_ENV,
    ...(CATALOGS.includes(config.catalog as never) ? { catalog: config.catalog as OpenAICompatConfig["catalog"] } : {}),
    key: typeof config.key === "string" && config.key ? config.key : undefined,
    model: typeof config.model === "string" && config.model
      ? config.model
      : inherits ? process.env.OPENAI_COMPAT_MODEL || undefined : undefined,
    // An explicit empty override disables inherited routing; absent still inherits the global pin.
    provider: typeof config.provider === "string"
      ? config.provider || undefined
      : inherits ? process.env.OPENAI_COMPAT_PROVIDER || undefined : undefined,
  };
}

export const OpenAICompatDriver: ProviderDriver<OpenAICompatConfig> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: "Other (OpenAI-compatible)",
    supportsMultipleInstances: true,
    access: "api",
  },
  models: DEFAULT_MODELS,
  install: {
    docsUrl: "https://openrouter.ai/keys",
    settings: "connections",
    signInCommand: "Save an OpenAI-compatible API key in Settings → AI → Providers, or set OPENAI_COMPAT_API_KEY on the server.",
  },
  decodeConfig,
  defaultConfig: () => decodeConfig({}),

  async create(input) {
    const { config } = input;
    const desktopHost = desktopLocalHost(input.instanceId, config);
    const directCatalog = desktopHost && desktopHost.id !== "ollama" && !config.managedModels && !config.model;
    // An instance naming its own key variable reads only that one: the workspace key must not reach its host.
    const ownKeyVariable = config.apiKeyEnv !== DEFAULT_KEY_ENV;
    const savedKey = config.key ?? (desktopHost
      ? await directHostApiKey(desktopHost, { ...process.env, ...input.environment })
      : undefined) ??
      input.environment[config.apiKeyEnv] ??
      (ownKeyVariable ? undefined : input.environment[DEFAULT_KEY_ENV]) ??
      operatorEnvKey(config.apiKeyEnv) ??
      (ownKeyVariable ? undefined : operatorEnvKey(DEFAULT_KEY_ENV)) ??
      "";
    // A server someone gave a fixed model list to is not asked what else it might be, unless it is on Ollama's own port.
    const ollamaCandidate = !directCatalog && (config.catalog === "ollama" || (config.catalog === undefined && (onOllamaPort(config.url) || (onThisNetwork(config.url) && !config.managedModels))));
    // Another server on this network is only asked for Ollama's model list once it has answered Ollama's version route.
    const answersAsOllama = () => isOllamaServer(config) || isOllama(ollamaOrigin(config.url));
    if (!savedKey && ollamaCandidate && !isOllamaServer(config) && await answersAsOllama()) await probeOllama(config.url, { timeoutMs: 1_500 });
    if (savedKey?.startsWith("sbpilot_") && (!savedKey.startsWith("sbpilot_engine_") || process.env.OMB_CLOUD_ROLE === "team" || input.environment.OMB_CLOUD_ROLE === "team")) {
      throw new Error("Use a personal pilot engine token on a personal StartupBot host. Team members can use their own pilot wallets.");
    }
    const apiKey = savedKey || (ollamaCandidate && isOllamaServer(config) ? OLLAMA_PLACEHOLDER_KEY : "");
    const missingKey = !ownKeyVariable || OWN_KEY_ENVS.has(config.apiKeyEnv)
      ? "No API key — open Settings → AI → Providers."
      : `no API key — set ${config.apiKeyEnv} or add it to the instance config`;
    const glm = isGlmOrigin(config.url);
    const seeded = config.catalog === "openai" ? OPENAI_MODELS : isOllamaServer(config) || glm || directCatalog ? NO_MODELS : DEFAULT_MODELS;
    let catalog: ModelCatalog = config.managedModels
      ? { default: config.managedModels[0], options: config.managedModels.map(id => ({ id, label: id })) }
      : config.model
      ? {
          default: config.model,
          options: seeded.options.some((model) => model.id === config.model)
            ? seeded.options
            : [{ id: config.model, label: config.model, custom: true }, ...seeded.options],
        }
      : seeded;
    const openRouter = Boolean(apiKey) && !config.managedModels && isOpenRouterOrigin(config.url);
    const batchOnly = (model: string) => openRouter && model.endsWith(":batch");
    const savedBatch = config.model && batchOnly(config.model) ? config.model : undefined;
    const batchCatalog = savedBatch ? { default: "", options: [], otherModels: [{ id: savedBatch, label: savedBatch, custom: true }] } : undefined;
    if (batchCatalog) catalog = batchCatalog;
    // The first turn can time out waiting for /key. Never expose a paid seed while that check is pending.
    const pendingTier = openRouter && !config.model ? { ...seeded, default: "", defaultIsAuthoritative: true as const } : undefined;
    if (pendingTier) catalog = pendingTier;
    const gemini = isGeminiOrigin(config.url);
    const freeTier = () => openRouter ? openRouterFreeTier(apiKey, config.url) : Promise.resolve(null);

    const facts = new Map<string, OllamaModel>();
    let textOnly = new Set<string>();
    const reasoningMetadata = new Map<string, ReasoningChoices>();
    // An observed account-specific duplicate is an explicit negative discovery, not an unknown
    // manual model. Keep it quarantined across inconclusive refreshes until a compatible single
    // row actually confirms that same ID; a saved bot may not have a provider-level pin.
    const routerDuplicateQuarantine = new Set<string>();
    const reasoningFor = (model: string) => reasoningChoices({
      model, catalog, metadata: reasoningMetadata, configured: config.reasoningEfforts,
      manual: config.catalog !== "openai" && !openRouter && !isOllamaServer(config),
      wire: isOpenRouterOrigin(config.url) ? "nested" : "flat",
    });
    const fact = (model: string) => facts.get(model) ?? facts.get(`${model}:latest`);
    let ollama: { at: number; status: Promise<OllamaStatus> } | null = null;
    const checkOllama = () => {
      if (!ollama || Date.now() - ollama.at > OLLAMA_STATUS_MS) ollama = { at: Date.now(), status: probeOllama(config.url, { key: apiKey, timeoutMs: 3_000 }) };
      return ollama.status;
    };
    // A saved custom id can be absent from discovery. Only block ids we know are inventory-only.
    const inventoryId = (id: string) => gemini ? id.replace(/^models\//, "") : id;
    const unavailable = (model: string, has: (id: string) => boolean) =>
      has(inventoryId(model)) || (isOllamaServer(config) && !model.includes(":") && has(`${model}:latest`));
    const blockedPin = () => {
      const pin = config.model;
      return pin ? catalog.otherModels?.find(option => unavailable(pin, id => id === option.id)) : undefined;
    };
    const localCatalog = (options: ModelCatalog["options"], inventory: Set<string>): ModelCatalog => {
      const previous = blockedPin();
      if (previous && !options.some(option => config.model && unavailable(config.model, id => id === option.id)))
        inventory.add(previous.id);
      for (const item of options) inventory.delete(item.id);
      const selected = config.model;
      const blocked = selected && unavailable(selected, (id) => inventory.has(id));
      if (selected && !blocked && !options.some(({ id }) => id === selected)) {
        options.unshift({ id: selected, label: selected, custom: true });
      }
      const otherModels = [...inventory].map((id) => ({ id, label: id, custom: true }));
      return { default: blocked ? "" : selected ?? options[0]?.id ?? "", options, ...(otherModels.length ? { otherModels } : {}) };
    };
    let generation = 0;
    const listOllama = async (request: number): Promise<boolean> => {
      if (!await answersAsOllama()) return false;
      const inventory = new Set<string>();
      const status = await probeOllama(config.url, { key: apiKey, timeoutMs: 8_000, capabilities: true, inventory });
      if (request !== generation) return true;
      ollama = { at: Date.now(), status: Promise.resolve(status) };
      if (!isOllamaServer(config) || (status.state !== "ready" && status.state !== "no-models")) return false;
      facts.clear();
      for (const model of status.models) facts.set(model.name, model);
      if (config.managedModels) return true;
      const options: ModelCatalog["options"] = status.models.map((model) => ({
        id: model.name, label: model.name, custom: true, local: localFacts(model),
        ...(model.thinking ? { variants: model.thinking.choices.map((id) => ({ id, label: titleCaseModelId(id, /[-_ ]+/) })) } : {}),
      }));
      catalog = localCatalog(options, inventory);
      return true;
    };

    const takesEffort = (id: string) => config.catalog === "openai" && OPENAI_REASONING.test(id);
    const apiEffort = (model: string, variant: string | undefined): { reasoning?: { effort: string }; reasoning_effort?: string; provider?: { require_parameters: true } } => {
      const selected = reasoningFor(model);
      const listed = catalog.options.find((option) => option.id === model)?.variants;
      // An OpenAI or OpenRouter level the model no longer lists is left out, as before, so a saved level never fails the turn.
      if (variant && (config.catalog === "openai" || openRouter) && !(selected?.choices ?? listed ?? []).some((choice) => choice.id === variant)) return {};
      const explicit = reasoningBody(selected, variant);
      if (explicit) return openRouter ? { ...explicit, provider: { require_parameters: true } } : explicit;
      if (!variant || !listed?.some((choice) => choice.id === variant)) return {};
      return config.catalog === "openai" ? { reasoning_effort: variant } : openRouter ? { reasoning: { effort: variant }, provider: { require_parameters: true } } : {};
    };

    const clearAccountCatalog = (request: number) => {
      if (request !== generation) return;
      if (directCatalog) { catalog = NO_MODELS; return; }
      if (!openRouter) return;
      const pin = blockedPin();
      const held = new Map([...routerDuplicateQuarantine].map(id => [id, { id, label: id, custom: true }]));
      if (pin && !held.has(pin.id)) held.set(pin.id, { ...pin, custom: true });
      const blocked = config.model && unavailable(config.model, id => held.has(id));
      const next = config.model && !blocked ? { default: config.model, options: [{ id: config.model, label: config.model, custom: true }] } : NO_MODELS;
      catalog = held.size ? { ...next, defaultIsAuthoritative: true, otherModels: [...held.values()] } : next;
      textOnly.clear();
      reasoningMetadata.clear();
    };
    const fetchModels = async () => {
      if (!apiKey) return;
      const request = ++generation;
      if (ollamaCandidate && await listOllama(request)) return;
      if (config.managedModels) return;
      try {
        // Only a server added as LM Studio: any other local server would get a request it never serves.
        const nativeUrl = config.catalog === "lmstudio" ? loopbackLmStudioV1Url(config.url) : null;
        if (nativeUrl) {
          try {
            const native = await fetch(nativeUrl, {
              redirect: "error",
              headers: { authorization: `Bearer ${apiKey}` },
              signal: AbortSignal.timeout(8_000),
            });
            if (native.ok) {
              const inventory = new Set<string>();
              let parsed: ReturnType<typeof lmStudioV1Catalog> = null;
              try {
                parsed = lmStudioV1Catalog(await native.json(), inventory);
              } catch {
                parsed = null;
              }
              if (parsed && inventory.size) {
                const options: ModelCatalog["options"] = parsed.ids.map((id) => {
                  const contextWindow = positiveTokens(parsed.windows.get(id));
                  return { id, label: id, custom: true, ...(contextWindow ? { contextWindow } : {}) };
                });
                if (request === generation) catalog = localCatalog(options, inventory);
                return;
              }
            }
          } catch {
            // Native LM Studio catalog unavailable; try OpenAI-compatible /models below.
          }
        }
        const response = await fetch(openRouter ? `${config.url}/models/user` : `${config.url}/models`, {
          ...(openRouter || directCatalog ? { redirect: "error" as const } : {}),
          headers: { authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) return clearAccountCatalog(request);
        type Row = OpenRouterModelRow & Record<string, unknown> & { name?: unknown; created?: unknown; owned_by?: unknown };
        const json = await response.json() as { data?: Row[] } | Row[];
        let rows = Array.isArray(json) ? json : Array.isArray(json.data) ? json.data : [];
        if (request !== generation) return;
        if (directCatalog) {
          const chat = new Set(idsFromModelsPayload(rows, desktopHost.id === "rapid_mlx" ? "rapid-mlx" : undefined));
          rows = rows.filter(row => typeof row?.id === "string" && chat.has(row.id));
        }
        const otherModels = new Map<string, { id: string; label: string; custom?: boolean }>();
        const markOther = (row: Row, id: string) => {
          const label = typeof row.name === "string" && row.name.trim() ? row.name : id;
          otherModels.set(id, { id, label, ...(config.catalog === "openai" ? {} : { custom: true }) });
        };
        // OpenAI lists its catalog unordered and mixed with non-chat models.
        if (config.catalog === "openai") {
          const created=(row: Row) => typeof row.created==="number" && Number.isSafeInteger(row.created) && row.created>0 && row.created<=Math.floor(Date.now()/1000) ? row.created : 0;
          rows = rows.slice().sort((a, b) => created(b)-created(a) || (String(a.id)<String(b.id)?-1:String(a.id)>String(b.id)?1:0));
        }
        // OpenRouter's variants and prices describe the same account row. Ambiguous IDs must not
        // mix a first row's price/availability with a later row's effort or free-tool capability.
        // Keep them as non-runnable inventory, including an intentional configured pin, until a
        // later unambiguous account response confirms that ID again.
        const conflicts = new Set<string>();
        if (openRouter) {
          const ids = new Set<string>();
          for (const row of rows) {
            const id = typeof row?.id === "string" ? inventoryId(row.id) : "";
            if (!id || isContextName(id)) continue;
            if (ids.has(id)) conflicts.add(id);
            else ids.add(id);
          }
          for (const id of conflicts) routerDuplicateQuarantine.add(id);
          rows = rows.filter(row => {
            const id = typeof row?.id === "string" ? inventoryId(row.id) : "";
            if (!conflicts.has(id)) return true;
            // Do not promote even a conflicting duplicate's display label from either row.
            otherModels.set(id, { id, label: id, custom: true });
            return false;
          });
        }
        const seen = new Set<string>(conflicts);
        const options: ModelCatalog["options"] = [];
        for (const row of rows) {
          const rawId = typeof row?.id === "string" ? row.id : "";
          const id = inventoryId(rawId);
          if (!id || seen.has(id) || isContextName(id)) continue;
          seen.add(id);
          if ((config.catalog === "openai" && !isOpenAIChatModel(id)) || (gemini && !geminiChatModelId(id)) ||
              (openRouter && !supportsRouterChat(row))) {
            markOther(row, id);
            continue;
          }
          const label = typeof row.name === "string" && row.name.trim() ? row.name : id;
          const contextWindow = advertisedContextWindow(row);
          const tokenRates = openRouter && isStandardOpenRouterQuoteRoute(config) ? openRouterTokenRates(row.pricing) : undefined;
          options.push({
            id,
            label: openRouter ? freeLabel(label, row) : label,
            ...(contextWindow ? { contextWindow } : {}),
            ...(tokenRates ? { tokenRates:{...tokenRates,expiresAt:Date.now()+86_400_000}, priceApplicable:true } : {}),
            ...(takesEffort(id) ? { variants: EFFORT_CHOICES } : {}),
            ...(config.catalog === "openai" || glm ? {} : { custom: true }),
          });
        }
        if (!options.length && !otherModels.size) return clearAccountCatalog(request);
        // llama.cpp serves its configured slot size, which can be below the model's training window; never autoload.
        const servingWindows = new Map<string, number>();
        for (const selected of rows.filter((row) => row.owned_by === "llamacpp" && typeof row.id === "string")) {
          try {
            const url = new URL(config.url);
            url.pathname = url.pathname.replace(/\/v1\/?$/, "").replace(/\/$/, "") + "/props";
            url.searchParams.set("model", String(selected.id));
            url.searchParams.set("autoload", "false");
            const props = await fetch(url, { redirect: "error", headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(3_000) });
            if (!props.ok) continue;
            const json = await props.json() as { default_generation_settings?: { n_ctx?: unknown } };
            const window = positiveTokens(json.default_generation_settings?.n_ctx);
            const option = options.find((option) => option.id === selected.id);
            if (window && option) {
              option.contextWindow = window;
              servingWindows.set(option.id, window);
            }
          } catch {}
        }
        const free = openRouter && (await freeTier()) !== false;
        if (request !== generation) return;
        if (openRouter) {
          // Only these options came from a single chat-compatible discovery row. A missing ID,
          // failed catalog, inventory-only row, or manual pin insertion cannot clear quarantine.
          for (const option of options) routerDuplicateQuarantine.delete(option.id);
          for (const id of routerDuplicateQuarantine) {
            if (!otherModels.has(id)) otherModels.set(id, { id, label: id, custom: true });
          }
          textOnly = new Set(textOnlyModels(rows));
        }
        reasoningMetadata.clear();
        rememberReasoning(reasoningMetadata, rows, (id) => gemini ? geminiChatModelId(id) : id);
        // An aggregate boolean reports parameter support, not the levels available on this key/route.
        if (openRouter) for (const [id, spec] of reasoningMetadata)
          if (spec.inferred || spec.wire !== "nested") reasoningMetadata.set(id, {choices: [], wire: "nested"});
        const freeTools = free ? freeToolModels(rows).filter((id) => !otherModels.has(id)) : [];
        const ordered = freeToolsFirst(options, freeTools);
        const pin = blockedPin();
        if (pin && config.model && !unavailable(config.model, id => seen.has(id))) otherModels.set(pin.id, pin);
        const blocked = config.model && unavailable(config.model, id => otherModels.has(id));
        if (config.model && !blocked && !ordered.some((model) => model.id === config.model)) {
          // A single-model llama.cpp server answers any model name with the one model it serves.
          const contextWindow = rows.length === 1 && rows[0].owned_by === "llamacpp" ? servingWindows.get(String(rows[0].id)) : undefined;
          ordered.unshift({ id: config.model, label: config.model, ...(contextWindow ? { contextWindow } : {}), custom: true });
        }
        catalog = {
          default: blocked ? "" : config.model ?? (free ? freeDefault(freeTools) : config.catalog==="openai"
            ? ordered.find(option=>{const row=rows.find(item=>item.id===option.id);
                return !row || row.created===undefined || (typeof row.created==="number" && Number.isSafeInteger(row.created) && row.created>0 && row.created<=Math.floor(Date.now()/1000));})?.id
            : ordered[0]?.id) ?? "",
          ...(openRouter || config.catalog === "openai" || blocked ? { defaultIsAuthoritative: true as const } : {}),
          options: ordered,
          ...(otherModels.size ? { otherModels: [...otherModels.values()] } : {}),
        };
      } catch { clearAccountCatalog(request); }
    };
    const loading = apiKey ? Promise.all([
      config.model ? null : freeTier().then((free) => {
        if (catalog === pendingTier && free !== null) catalog = free ? freeFallbackCatalog(seeded) : seeded;
      }),
      fetchModels(),
    ]) : null;

    const origin = onThisNetwork(config.url) ? config.url.replace(/\/v1$/, "") : null;
    const servedModel = async (model: string, requestTokens: number) => {
      if (!model.trim() || batchOnly(model) || (config.catalog === "openai" && !isOpenAIChatModel(model)) || unavailable(model, (id) => routerDuplicateQuarantine.has(id) || Boolean(catalog.otherModels?.some((item) => item.id === id)))) {
        throw new Error("No compatible model selected. Choose a chat model from this connection.");
      }
      if (directCatalog || !origin || !await isOllama(origin)) return model;
      const served = await serveWithWindow(origin, model, fetch, undefined, requestTokens);
      const option = served.window ? catalog.options.find((entry) => entry.id === model) : undefined;
      if (option) option.contextWindow = served.capacity ?? served.window;
      return served.model;
    };

    // The first list says which models can call tools, and is what the engine list shows right after adding Ollama.
    if (loading && (directCatalog || isOllamaServer(config))) await Promise.race([loading, new Promise((done) => { setTimeout(done, OLLAMA_FIRST_LIST_MS).unref(); })]);
    let firstGlmList: Promise<unknown> | null = glm && loading ? loading.finally(() => { firstGlmList = null; }) : null;

    const runtime = createOpenAIChatRuntime({
      input,
      driverKind: DRIVER_KIND,
      servedModel,
      apiKey,
      apiUrl: config.url,
      tools: config.tools,
      computerUse: true,
      textOnly: apiKey.startsWith("sbpilot_engine_"),
      nudgeAnnouncedAction: true,
      models: () => reasoningCatalog(catalog, reasoningFor),
      prepareTurn: (turn, signal) => loading && (turn.variant || directCatalog || isOllamaServer(config)) ? waitForCatalog(loading, signal) : undefined,
      selectedReasoning: (model, variant) => Boolean(variant && fact(model)?.thinking?.choices.includes(variant)),
      refreshModels: async () => { if (firstGlmList) {
          await firstGlmList;
          if (catalog !== seeded) return;
        }
        await fetchModels(); },
      imageInput: (model) => fact(model)?.vision ?? !textOnly.has(model),
      ...(gemini ? { videoBytes: GEMINI_VIDEO_BYTES } : {}),
      toolUse: (model) => fact(model)?.tools ?? true,
      ...(directCatalog ? {
        serverUnavailable: async () => catalog.options.length ? null : { reason: "No local chat models available." },
      } : ollamaCandidate ? {
        serverUnavailable: async () => {
          if (!isOllamaServer(config)) return null;
          const status = await checkOllama();
          const reason = ollamaUnavailable(status, config.catalog === "ollama");
          return reason ? { reason, ollama: { state: status.state, url: status.url, ...(status.problem ? { problem: status.problem } : {}) } } : null;
        },
      } : {}),
      modelVariants: true,
      requestBody: (model, messages, stream, variant, threadId, selectedModel) => ({
        model,
        messages,
        stream,
        stream_options: stream ? { include_usage: true } : undefined,
        ...withEffort(thinkingEffort(fact(pickedName(model))?.thinking, variant)),
        ...apiEffort(selectedModel ?? model, variant),
        ...(config.provider && isOpenRouterUrl(config.url)
          ? { provider: { ...apiEffort(selectedModel ?? model, variant).provider, order: [config.provider], allow_fallbacks: false } }
          : {}),
        ...(isOpenRouterUrl(config.url) && isClaudeModel(model) ? openRouterPromptCache(threadId) : {}),
        ...(onThisNetwork(config.url) ? { chat_template_kwargs: KEEP_EARLIER_THINKING } : {}),
      }),
      httpErrorLabel: "upstream",
      missingKeyError: missingKey,
      unavailableReason: missingKey,
      timeoutMs: config.replyWaitMinutes ? config.replyWaitMinutes * 60_000 : idleTimeoutMs(),
      ...(config.customHeaders ? { customHeaders: config.customHeaders } : {}),
      ...(servesLocalModel(config) ? { livenessEveryMs: livenessEveryMs(), localModel: true, ...(config.localConcurrency ? { localConcurrency: config.localConcurrency } : {}) } : {}),
      reasoning: true,
      billing: "metered",
      includeUsageInCompleted: true,
      retryScale: Number(process.env.FAKE_OPENAI_COMPAT_RETRY_SCALE ?? "1"),
      nativeLog: {
        source: "openai-compat.chat.completions",
        outgoing: (_turn, messages, model, tools) => ({
          model,
          messageCount: messages.length,
          tools: tools.map(tool => tool.function.name),
        }),
        incoming: ({ text, reasoning, usage }) => ({
          textLength: text.length,
          reasoningLength: reasoning.length,
          usage,
        }),
      },
    });
    return openRouter && loading ? withOpenRouterTurns(runtime, loading) : runtime;
  },
};
