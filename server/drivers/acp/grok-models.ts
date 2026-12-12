import { stripVTControlCharacters } from "node:util";

import type { ModelCatalog } from "../../contracts.ts";
import { ENGINE_MODEL_ID } from "../../model-manifest/schema.ts";
import { execCli } from "../../procs.ts";
import { readGrokModelsLogin } from "./grok-sign-in.ts";

/** Grok 1.0.106 lists one ID per bullet under "Available models:" and marks its default. */
export function parseGrokAccountModels(stdout: string, configured: ModelCatalog): ModelCatalog | undefined {
  const text = stripVTControlCharacters(stdout);
  if (readGrokModelsLogin(text) !== "signed-in") return;
  const listing = /(?:^|\n)Available models:[ \t]*\r?\n([^]*?)(?:\r?\n\s*\r?\n|$)/.exec(text)?.[1];
  if (listing === undefined) return;
  const ids = new Set<string>();
  const known = new Map(configured.options.map((option) => [option.id, option]));
  for (const line of listing.split(/\r?\n/)) {
    const id = /^\s*[-*]\s+(\S+)(?:\s|$)/.exec(line)?.[1];
    if (id && id.length <= 160 && ENGINE_MODEL_ID.grok.test(id)) ids.add(id);
  }
  if (!ids.size) return;
  const options = Array.from(ids, (id) => known.get(id) ?? { id, label: id });
  const preferred = /^Default model:\s*(\S+)[ \t]*$/m.exec(text)?.[1];
  return { default: preferred && ids.has(preferred) ? preferred : options[0]!.id, options };
}

export function grokAccountModels(cli: string, env: NodeJS.ProcessEnv, configured: ModelCatalog): Promise<ModelCatalog> {
  return new Promise((resolve, reject) => {
    execCli(cli, ["models"], { env, timeout: 8000, maxBuffer: 65_536 }, (error, stdout) => {
      const catalog = !error && parseGrokAccountModels(stdout, configured);
      if (catalog) resolve(catalog);
      else reject(new Error("Grok could not verify the models for this account."));
    });
  });
}
