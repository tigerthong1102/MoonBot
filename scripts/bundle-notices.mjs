// Record the npm code that actually entered each bundle. Deduplicate license texts
// by content, retaining a per-package list of the original file names.
import { distributionNotices } from "./distribution-notices.mjs";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, resolve, sep } from "node:path";

const licenseName = /^(?:licen[cs]e|copying|copyright|notice)(?:$|[. _-])/i;

export function bundleNotices(ids) {
  const roots = new Set();
  // A package can contain nested manifests for ESM/CJS exports. Its license
  // belongs to the top-level npm package, irrespective of the selected entry.
  for (let id of ids) {
    id = id.replace(/^\0+/, "").split("?")[0];
    if (!id.includes("node_modules") || !existsSync(id)) continue;
    const file = realpathSync(isAbsolute(id) ? id : resolve(id));
    const marker = sep + "node_modules" + sep;
    const index = file.lastIndexOf(marker);
    if (index < 0) continue;
    const parts = file.slice(index + marker.length).split(sep);
    const count = parts[0].startsWith("@") ? 2 : 1;
    const root = file.slice(0, index + marker.length) + parts.slice(0, count).join(sep);
    if (existsSync(join(root, "package.json"))) roots.add(root);
  }
  const components = [];
  const texts = new Map();
  for (const root of roots) {
    const meta = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const files = {};
    for (const file of readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
      if (!file.isFile() || !licenseName.test(file.name)) continue;
      const data = readFileSync(join(root, file.name));
      if (data.includes(0) || data.length > 8_000_000) throw new Error(`Inspect bundled notice ${meta.name}/${file.name}`);
      const key = createHash("sha256").update(data).digest("hex");
      texts.set(key, data.toString("utf8"));
      files[file.name] = key;
    }
    const supplement = {
      "@better-auth/utils@0.4.2": "better-auth-utils.txt",
      "@better-auth/utils@0.5.0": "better-auth-utils.txt",
      "lazy-val@1.0.5": "lazy-val-1.0.5.txt",
      "saxes@6.0.0": "saxes-6.0.0.txt",
      "remark-math@6.0.0": "remark-math.txt",
      "rehype-katex@7.0.1": "remark-math.txt",
    }[meta.name + "@" + meta.version];
    if (!Object.keys(files).length && supplement) {
      const bytes = readFileSync(fileURLToPath(new URL("../third_party/bundle-licenses/" + supplement, import.meta.url)));
      const key = createHash("sha256").update(bytes).digest("hex");
      texts.set(key, bytes.toString("utf8"));
      files[supplement] = key;
    }
    if (!Object.keys(files).length) throw new Error(`Missing bundled license text for ${meta.name}@${meta.version}`);
    const license = typeof meta.license === "string" ? meta.license : meta.license?.type;
    components.push({
      name: meta.name, version: meta.version, ...(license && { declaredLicense: license }),
      ...(meta.repository && { repository: typeof meta.repository === "string" ? meta.repository : meta.repository.url }),
      files,
    });
  }
  components.sort((a, b) => a.name.localeCompare(b.name, "en") || a.version.localeCompare(b.version, "en"));
  const unique = [...new Set(components.map((component) => JSON.stringify(component)))].map((value) => JSON.parse(value));
  return JSON.stringify({ schema: 1, components: unique, texts: Object.fromEntries([...texts].sort(([a], [b]) => a.localeCompare(b, "en"))) }, null, 2) + "\n";
}

export const rendererNotices = {
  name: "startupbot-renderer-notices",
  apply: "build",
  generateBundle(_options, bundle) {
    const inputs = new Set(this.getModuleIds());
    // Rollup does not include copied assets in the renderer's module graph.
    for (const asset of Object.values(bundle)) {
      if (asset.type === "asset" && asset.fileName.startsWith("zalo/")) {
        for (const file of asset.originalFileNames) inputs.add(file);
      }
    }
    this.emitFile({ type: "asset", fileName: "licenses/THIRD_PARTY_NOTICES.txt", source: distributionNotices() });
    this.emitFile({ type: "asset", fileName: "licenses/renderer-components.json", source: bundleNotices(inputs) });
  },
};
