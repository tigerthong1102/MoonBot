// The loopback injection ID is shared by server discovery and the model picker.
export const LOCAL_INJECT_HOST_IDS = ["omlx", "ollama", "local_ollama", "exo", "lmstudio", "unsloth", "unsloth_api", "rapid_mlx"] as const;
export const INJECT_SEP = "::";
export const LOCAL_INJECT_MODEL_ID = /^[\w][\w./:+@-]*$/;
const hosts = new Set<string>(LOCAL_INJECT_HOST_IDS);

export function parseLocalInjectId(id: string | null | undefined): { host: string; model: string } | null {
  if (!id) return null;
  const sep = id.indexOf(INJECT_SEP);
  if (sep <= 0) return null;
  const host = id.slice(0, sep), model = id.slice(sep + INJECT_SEP.length);
  return hosts.has(host) && LOCAL_INJECT_MODEL_ID.test(model) ? { host, model } : null;
}
