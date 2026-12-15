import { INJECT_SEP, localHost, localHosts } from "./drivers/local-inject.ts";
import { isContextName } from "./drivers/ollama-context.ts";
import type { InstanceConfigMap, ProviderInstance } from "./contracts.ts";
import type { SelectableInstance } from "./default-model-selection.ts";

function desktopId(host: string) {
  return "desktop" + host[0].toUpperCase() + host.slice(1);
}

export const DIRECT_OLLAMA = desktopId("ollama");
const hosts = new Map(localHosts().map(host => [desktopId(host.id), host]));

export function desktopLocalHost(id: string, config: unknown) {
  const host = hosts.get(id);
  return host && config && typeof config === "object" && "url" in config && config.url === host.baseUrl ? host : undefined;
}

export function addDesktopLocals(map: InstanceConfigMap) {
  if (process.env.OMB_DESKTOP_PARENT !== "1" || (map.codex?.driver !== "codex" && map.grok?.driver !== "grokAgent")) return;
  const disabled = new Set<string>();
  for (const { driver, enabled, config } of Object.values(map)) {
    if (enabled !== false || driver !== "openai-compat" || !config || typeof config !== "object" ||
        !("url" in config) || typeof config.url !== "string") continue;
    disabled.add(config.url.replace("://localhost:", "://127.0.0.1:").replace(/(?:\/v1)?\/?$/, ""));
  }
  for (const [id, host] of hosts) {
    if (Object.hasOwn(map, id) || disabled.has(host.baseUrl.replace(/\/v1$/, ""))) continue;
    const catalog = host.id === "ollama" || host.id === "lmstudio" ? host.id : undefined;
    map[id] = {
      driver: "openai-compat", displayName: host.label, access: "custom",
      config: { url: host.baseUrl, ...(catalog ? { catalog } : {}), ...(host.apiKeyEnv ? {} : { key: host.apiKey }), provider: "" },
    };
  }
}

export function desktopModelChoices<T extends SelectableInstance>(instances: T[], configs: InstanceConfigMap): T[] {
  const direct = new Map<string, Set<string>>();
  const listed = instances.filter(row => {
    if (row.driverKind !== "openai-compat") return true;
    const host = desktopLocalHost(row.instanceId, configs[row.instanceId]?.config);
    if (!host) return true;
    if (row.enabled === false || row.snapshot.state !== "available" || row.snapshot.authenticated === false ||
        row.snapshot.unverified || !row.models.options.length) return false;
    direct.set(host.baseUrl, new Set(row.models.options.map(option => option.id)));
    return true;
  });
  return listed.map(row => {
    if (row.instanceId === DIRECT_OLLAMA && direct.has(localHost("ollama")!.baseUrl)) {
      const otherModels = row.models.otherModels?.filter(o => !isContextName(o.id));
      return { ...row, models: { ...row.models, otherModels } };
    }
    if (row.driverKind !== "codex" && row.driverKind !== "grokAgent") return row;
    const options = row.models.options.filter(option => {
      const sep = option.id.indexOf(INJECT_SEP);
      if (!option.custom || sep < 1) return true;
      const host = localHost(option.id.slice(0, sep));
      return !host || !direct.get(host.baseUrl)?.has(option.id.slice(sep + INJECT_SEP.length));
    });
    if (options.length === row.models.options.length) return row;
    const chosen = options.some(o => o.id === row.models.default) ? row.models.default : options[0]?.id ?? "";
    return { ...row, models: { ...row.models, options, default: chosen } };
  });
}

export function plainDesktopReply(instance: Pick<ProviderInstance, "localModel" | "driverKind">, message: string) {
  return instance.driverKind === "openai-compat" && instance.localModel === true && requestsPlainReply(message);
}

export function requestsPlainReply(message: string) {
  return /(?:^|[.!?:;\n])\s*(?:no tools|do not use (?:any )?tools|without tools|không (?:sử dụng|dùng) công cụ)(?=$|[.!?:;,\s])/iu.test(message);
}

const TOOL_HELP = new Set(["setup", "files", "shell", "computer", "team-computer", "plan", "composio", "mcp",
  "browser", "data", "email", "tool-cues", "routine", "profile", "learn", "skills", "playbooks", "just-do-it"]);

export const needsPlainReplySection = (id: string) => !TOOL_HELP.has(id);
