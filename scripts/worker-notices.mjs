// Stage a local Wrangler dry-run package. Keep maps and developer paths out of the handoff.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { bundleNotices } from "./bundle-notices.mjs";
import { distributionNotices } from "./distribution-notices.mjs";

const [directory, meta, target] = process.argv.slice(2);
if (!target) throw new Error("Expected Worker directory, Wrangler metafile and new destination");
const { outputs } = JSON.parse(readFileSync(meta, "utf8"));
const runtime = Object.entries(outputs).filter(([path]) => !path.endsWith(".map"));
if (runtime.length !== 1 || !runtime[0][1].entryPoint || !/\.m?js$/.test(runtime[0][0])) {
  throw new Error("Review new Worker output layout");
}
const [[file, info]] = runtime;
const entry = readFileSync(resolve(directory, file));
if (entry.length !== info.bytes) throw new Error("Mismatched Worker bundle");
const inputs = Object.keys(info.inputs).filter(path => path.includes("node_modules/"))
  .map(path => resolve(directory, path));
if (inputs.some(path => !existsSync(path))) throw new Error("Unresolved Worker packages");
const notices = inputs.length ? bundleNotices(inputs) : undefined;
if (notices && !JSON.parse(notices).components.length) throw new Error("Empty Worker attribution report");
mkdirSync(target);
writeFileSync(resolve(target, basename(file)), entry);
writeFileSync(resolve(target, "THIRD_PARTY_NOTICES.txt"), distributionNotices());
if (notices) writeFileSync(resolve(target, "THIRD-PARTY-NOTICES.json"), notices);
