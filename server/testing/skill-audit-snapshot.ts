import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const auditSnapshot: Record<string, string> = JSON.parse(readFileSync("server/testing/fixtures/skill-audit-before.json", "utf8"));

export function restoreAuditSnapshot(name: string, destination: string) {
  if (name === "media-before-analytics") restoreAuditSnapshot("media-before-bgm", destination);
  for (const [path, contents] of Object.entries(auditSnapshot)) {
    if (!path.startsWith(`${name}/`)) continue;
    const output = join(destination, path.slice(name.length + 1));
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, Buffer.from(contents, "base64"));
  }
}
