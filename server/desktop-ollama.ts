import { isContextName } from "./drivers/ollama-context.ts";
import type { InstanceConfigMap } from "./contracts.ts";
import type { SelectableInstance } from "./default-model-selection.ts";

export const DIRECT_OLLAMA = "desktopOllama";

export function addDesktopOllama(map: InstanceConfigMap) {
  if (process.env.OMB_DESKTOP_PARENT !== "1" || Object.hasOwn(map, DIRECT_OLLAMA)) return;
  if (map.codex?.driver !== "codex" && map.grok?.driver !== "grokAgent") return;
  if (Object.values(map).some(({ driver, config, enabled }) => enabled === false && driver === "openai-compat" &&
      config && typeof config === "object" && "url" in config && typeof config.url === "string" &&
      /^http:\/\/(?:127\.0\.0\.1|localhost):11434(?:\/v1)?\/?$/.test(config.url))) return;
  map[DIRECT_OLLAMA] = {
    driver: "openai-compat", displayName: "Ollama", access: "custom",
    config: { url: "http://127.0.0.1:11434/v1", catalog: "ollama", key: "ollama", provider: "" },
  };
}

export function desktopModelChoices<T extends SelectableInstance>(instances: T[], configs: InstanceConfigMap): T[] {
  const local = instances.find(row => row.instanceId === DIRECT_OLLAMA);
  const config = configs[DIRECT_OLLAMA]?.config;
  if (!local || local.driverKind !== "openai-compat" || !config || typeof config !== "object" ||
      !("catalog" in config) || config.catalog !== "ollama") return instances;
  if (local.snapshot.state !== "available" || local.enabled === false) return instances.filter(row => row !== local);
  const ids = new Set(local.models.options.filter(option => option.custom).map(option => option.id));
  if (!ids.size) return instances.filter(row => row !== local);
  return instances.map(row => {
    if (row === local) {
      const otherModels = row.models.otherModels?.filter(o => !isContextName(o.id));
      return { ...row, models: { ...row.models, otherModels } };
    }
    if (row.driverKind !== "codex" && row.driverKind !== "grokAgent") return row;
    const options = row.models.options.filter(option => !option.custom || !/^(?:local_)?ollama::/.test(option.id)
      || !ids.has(option.id.slice(option.id.indexOf("::") + 2)));
    if (options.length === row.models.options.length) return row;
    const chosen = options.some(o => o.id === row.models.default) ? row.models.default : options[0]?.id ?? "";
    return { ...row, models: { ...row.models, options, default: chosen } };
  });
}

export function plainDesktopReply(instance: { instanceId: string; driverKind: string }, message: string) {
  return instance.instanceId === DIRECT_OLLAMA && instance.driverKind === "openai-compat" && requestsPlainReply(message);
}

export function requestsPlainReply(message: string) {
  return /(?:^|[.!?:;\n])\s*(?:no tools|do not use (?:any )?tools|without tools|không (?:sử dụng|dùng) công cụ)(?=$|[.!?:;,\s])/iu.test(message);
}

const TOOL_HELP = new Set(["setup", "files", "shell", "computer", "team-computer", "plan", "composio", "mcp",
  "browser", "data", "email", "tool-cues", "routine", "profile", "learn", "skills", "playbooks", "just-do-it"]);

export const needsPlainReplySection = (id: string) => !TOOL_HELP.has(id);
