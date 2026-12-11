import { closeSync, constants, fstatSync, mkdirSync, openSync, statSync } from "node:fs";
import { join } from "node:path";
import { withWindowsTeamDirectory } from "./team-files-windows.ts";

const directoryFlags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

/** The callback can address immediate children only and must finish before the directory handle closes. */
export function withTeamDirectory<T>(root: string, parts: string[], action: (directory: string) => T, options: { create?: boolean; crossMounts?: boolean; nativeNames?: boolean } = {}): T {
  if (parts.some(part => !part || part === "." || part === ".." || (options.nativeNames && process.platform !== "win32" ? /[/\0]/u : /[\\/\0]/u).test(part))) throw new Error("Invalid team directory name");
  if (process.platform === "win32") return withWindowsTeamDirectory(root, parts, action, options.create);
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
      const path = join(anchored(), part);
      let next: number;
      try { next = openSync(path, directoryFlags); }
      catch (error) {
        if (!options.create || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        try { mkdirSync(path, { mode: 0o700 }); }
        catch (mkdirError) { if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") throw mkdirError; }
        next = openSync(path, directoryFlags);
      }
      closeSync(fd);
      fd = next;
      if (!options.crossMounts && fstatSync(fd, { bigint: true }).dev !== device) throw new Error("Team files cannot cross filesystems");
    }
    return action(anchored());
  } finally {
    closeSync(fd);
  }
}
