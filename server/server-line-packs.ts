// Modified for StartupBot.
import { readFileSync } from "node:fs";
import names from "../shared/app-language-names.json" with { type: "json" };
import { addServerLinePacks } from "./server-lines.ts";

function read(code: string) {
  const file = new URL(`../src/locales/${code}.json`, import.meta.url);
  const pack = JSON.parse(readFileSync(file, "utf8"));
  return Object.fromEntries(Object.entries(pack).filter(([key, value]) => key.startsWith("server.") && typeof value === "string")) as Record<string, string>;
}

addServerLinePacks(Object.fromEntries(Object.keys(names).filter(code => code !== "en").map(code => [code, () => read(code)])));
