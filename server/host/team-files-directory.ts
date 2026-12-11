import { closeSync, constants, fstatSync, openSync, statSync } from "node:fs";
import { join } from "node:path";
import { withWindowsTeamDirectory } from "./team-files-windows.ts";

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

/** The callback can address immediate children only and must finish before the directory handle closes. */
export function withTeamDirectory<T>(root: string, parts: string[], action: (directory: string) => T): T {
  if (parts.some(part => !part || part === "." || part === ".." || /[\\/\0]/u.test(part))) throw new Error("Invalid team directory name");
  if (process.platform === "win32") return withWindowsTeamDirectory(root, parts, action);
  if (process.platform !== "linux" && process.platform !== "darwin") throw new Error("Secure team directories unavailable");
  let fd = openSync(root, directoryFlags);
  try {
    const device = fstatSync(fd, { bigint: true }).dev;
    const anchored = () => {
      if (process.platform === "linux") return `/proc/self/fd/${fd}`;
      const stat = fstatSync(fd, { bigint: true });
      const path = `/.vol/${stat.dev}/${stat.ino}`;
      const located = statSync(path, { bigint: true });
      if (located.dev !== stat.dev || located.ino !== stat.ino) throw new Error("Secure directory identity unavailable");
      return path;
    };
    for (const part of parts) {
      const next = openSync(join(anchored(), part), directoryFlags);
      closeSync(fd);
      fd = next;
      if (fstatSync(fd, { bigint: true }).dev !== device) throw new Error("Team files cannot cross filesystems");
    }
    return action(anchored());
  } finally {
    closeSync(fd);
  }
}
