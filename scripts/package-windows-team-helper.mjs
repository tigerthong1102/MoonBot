import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileWindowsTeamHelper } from "../server/host/team-files-windows.ts";

const executable = "team-directory-pin.exe";
const loader = "team-directory-pin.cjs";
const loaderSource = new URL("../server/host/team-files-windows-verified.cjs", import.meta.url);
function boundLoader(bytes) {
  const digest = createHash("sha256").update(bytes).digest("hex");
  return readFileSync(loaderSource, "utf8").replace("__TEAM_PIN_SHA256__", digest);
}

export function buildWindowsTeamHelper(directory, compiled = compileWindowsTeamHelper()) {
  const target = join(directory, executable);
  const expected = boundLoader(readFileSync(compiled));
  copyFileSync(compiled, target);
  if (boundLoader(readFileSync(target)) !== expected) throw new Error("Windows directory helper copy failed.");
  writeFileSync(join(directory, loader), expected);
}

export async function stageWindowsTeamHelper(build, destination, sign) {
  const bytes = readFileSync(join(build, executable));
  const expected = boundLoader(bytes);
  if (readFileSync(join(build, loader), "utf8") !== expected || readFileSync(join(destination, loader), "utf8") !== expected) {
    throw new Error("Windows directory helper does not match the server build.");
  }
  const target = join(destination, executable);
  writeFileSync(target, bytes, { flag: "wx" });
  const pending = join(destination, loader + "." + randomUUID());
  try {
    await sign(target);
    const signed = boundLoader(readFileSync(target));
    if (signed !== expected) {
      writeFileSync(pending, signed, { flag: "wx" });
      renameSync(pending, join(destination, loader));
    }
  } catch (error) {
    rmSync(target, { force: true });
    rmSync(pending, { force: true });
    throw error;
  }
}
