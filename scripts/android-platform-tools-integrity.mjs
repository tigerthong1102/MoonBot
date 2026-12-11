// Source: https://dl.google.com/android/repository/repository2-3.xml (platform-tools, 37.0.3).
import { pinForPlatform } from "./android-platform-tools.mjs";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const treeHashes = {
  "darwin": "9c0f24e2b13800304002f83fa0ee06dcf0b8971698e09b093f1ef52e8ab1a5d5",
  "linux": "745c8a52439bc3ed9476700bd07252875b7f64ee689bf7fec2bd7c480ca01ec0",
  "win32": "8310948f74ed5717c1646cdd8b783670632be4c756231e86e05b7f2ebdda98ec"
};

export function platformToolsPin(platform) {
  const pin = pinForPlatform(platform);
  if (!pin) throw new Error(`Android Platform Tools are unsupported on ${platform}`);
  return { url: pin.url, archiveHash: pin.sha256, treeHash: treeHashes[platform] };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function verifyPlatformToolsArchive(bytes, expected) {
  if (sha256(bytes) !== expected) throw new Error("Android Platform Tools archive SHA-256 mismatch");
}

export function verifyPlatformToolsTree(root, expected) {
  const records = [];
  function visit(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const relative = prefix + entry.name;
      if (entry.isDirectory()) visit(path, relative + "/");
      else if (entry.isFile()) records.push(relative + "\0" + sha256(readFileSync(path)) + "\n");
      else throw new Error("Unexpected link or special file in Android Platform Tools");
    }
  }
  visit(root, "");
  if (sha256(records.sort().join("")) !== expected) throw new Error("Android Platform Tools file inventory SHA-256 mismatch");
}
