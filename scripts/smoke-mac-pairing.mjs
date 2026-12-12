import { extractFile } from "@electron/asar";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";

if (process.platform !== "darwin") throw Error("Run on macOS after preparing the desktop package");
const directory = "release/pairing-qa";
// A rebuilt ad hoc binary must not ask to use the installed app's Keychain entry.
const name = "StartupBot Pairing QA " + randomUUID();
execFileSync("pnpm", ["exec", "electron-builder", "--config", "electron-builder.internal.yml", "--mac", "dir",
  "--" + (process.arch === "arm64" ? "arm64" : "x64"), "--publish", "never",
  "--config.directories.output=" + directory, "--config.extraMetadata.productName=" + name],
{ stdio: "inherit", env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" } });
const app = path.join(directory, process.arch === "arm64" ? "mac-arm64" : "mac", "StartupBot.app");
const metadata = JSON.parse(extractFile(path.join(app, "Contents", "Resources", "app.asar"), "package.json"));
if (metadata.productName !== name) throw Error("Missing isolated QA product name");
execFileSync(process.execPath, ["scripts/smoke-internal-desktop.mjs", "--app", app, "--require-phone-key",
  "--output", path.join(directory, "smoke")], { stdio: "inherit" });
