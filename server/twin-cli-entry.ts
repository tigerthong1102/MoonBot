import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function isTwinCliEntry(moduleUrl: string) {
  const entry = process.argv[1];
  if (!entry) return false;
  if (moduleUrl === pathToFileURL(entry).href) return true;
  try {
    return moduleUrl === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}
