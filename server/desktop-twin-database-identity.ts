import { statSync } from "node:fs";

export function messageFileIdentity(file: string) {
  try {
    const stat = statSync(file, { bigint: true });
    return stat.isFile() && stat.ino && stat.birthtimeNs ? `${stat.dev}:${stat.ino}:${stat.birthtimeNs}` : undefined;
  } catch { return; }
}
