import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPrBase } from "./ci-pr-base.mjs";

export function nativeRequired(files) {
  return !files.length || files.some(file => !/^(?:[\w.-]+\.md|docs\/[\w./-]+\.md|\.github\/FUNDING\.yml)$/.test(file));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkPrBase();
  const { BASE, HEAD } = process.env;
  let files = [];
  if ([BASE, HEAD].every(sha => /^[a-f0-9]{40}$/.test(sha))) {
    files = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", BASE + "..." + HEAD],
      { encoding: "utf8", timeout: 30000 }).split("\0").filter(Boolean);
  }
  console.log("required=" + nativeRequired(files));
}
