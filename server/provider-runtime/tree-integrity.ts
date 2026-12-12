import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const verifiedFiles = new Map<string, { identity: string; digest: string }>();

export function runtimeTreeDigest(root: string, packageFilesOnly = false): string {
  const hash = createHash("sha256");
  let entries = 0, bytes = 0;
  function visit(dir: string, prefix: string): void {
    for (const name of readdirSync(dir).sort()) {
      if (packageFilesOnly && !prefix && name === "node_modules") continue;
      if (++entries > 16_000 || prefix.length > 512) throw new Error("The SDK contains unexpected files.");
      const path = join(dir, name);
      const key = prefix + name;
      const stat = lstatSync(path, { bigint: true });
      const uid = process.getuid?.();
      if (uid !== undefined && ((stat.uid !== 0n && stat.uid !== BigInt(uid)) || (stat.mode & 0o022n) !== 0n)) throw new Error("The SDK contains an untrusted file.");
      if (stat.isDirectory()) {
        hash.update(JSON.stringify(["dir", key]));
        visit(path, key + "/");
      } else {
        if (!stat.isFile() || (!packageFilesOnly && stat.nlink !== 1n)) throw new Error("The SDK contains an unsupported file.");
        bytes += Number(stat.size);
        if (bytes > 128 * 1024 * 1024) throw new Error("The SDK exceeds the expected size.");
        const identity = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join("/");
        let cached = verifiedFiles.get(path);
        if (cached?.identity !== identity) {
          cached = { identity, digest: createHash("sha256").update(readFileSync(path)).digest("hex") };
          verifiedFiles.set(path, cached);
        }
        hash.update(JSON.stringify(["file", key, cached.digest]));
      }
    }
  }
  visit(root, "");
  return hash.digest("hex");
}

// Hash of the complete platform-independent tree extracted from the SHA-512 pins with the separate Claude CLI.
export const CLAUDE_TREE_DIGEST = "4373a8d5b030fd7faf37257aab0df3391a3379d2b2beb7cf218649d6782278c1";
