import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = resolve(process.argv[2] ?? "shared/skill-md.ts");
const { scanSkillText } = await import(pathToFileURL(modulePath));
const decoder = new TextDecoder("utf-8", { fatal: true });
const files = [];

for (const entry of readdirSync("skills/catalog", { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  const bytes = readFileSync(path);
  let text;
  try { text = decoder.decode(bytes); } catch { continue; }
  if (!text.includes("\u0000")) files.push([path, text]);
}
files.sort(([a], [b]) => a.localeCompare(b));

const start = performance.now();
const warnings = files.map(([path, text]) => [path, scanSkillText(text)]);
const ms = performance.now() - start;
console.log(JSON.stringify({
  ms: Math.round(ms * 10) / 10,
  files: files.length,
  filesWithWarnings: warnings.filter(([, codes]) => codes.length > 0).length,
  digest: createHash("sha256").update(JSON.stringify(warnings)).digest("hex"),
}));
