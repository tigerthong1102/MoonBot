import { MAX_MANIFEST_BYTES, readPanelManifest } from "./panel-plugins/manifest.ts";
import { holdsCredential, redactSecretsInText } from "./redact.ts";

export const maxShareBytes = MAX_MANIFEST_BYTES;
export const pluginFile = /^[a-z0-9][a-z0-9-]{0,63}\.plugin\.json$/;
const size = (value: string) => new TextEncoder().encode(value).length;

export function shareContent(kind: "skill" | "plugin", input: string) {
  if (size(input) > maxShareBytes) throw Error("share_too_large");
  let body = input;
  let name = "SKILL.md";
  if (!input.trim() || input.includes("\0") || /[\uD800-\uDFFF]/u.test(input)) throw Error("invalid_request");
  if (kind === "plugin") {
    try {
      const manifest = readPanelManifest(input);
      for (const panel of manifest.contributes.panels) {
        for (const row of panel.rows) {
          const pair = row.label + "=" + row.value;
          if (redactSecretsInText(pair) !== pair) throw Error("contains_secret");
        }
      }
      name = manifest.id + ".plugin.json";
      body = JSON.stringify(manifest);
    } catch (error) {
      if (error instanceof Error && error.message === "contains_secret") throw error;
      throw Error("invalid_plugin");
    }
  }
  if (holdsCredential(body) || redactSecretsInText(body) !== body) throw Error("contains_secret");
  return { body, name };
}
