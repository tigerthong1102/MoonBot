import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { getSystemErrorName } from "node:util";
import { renameWindowsTeamEntryNoReplace } from "./team-files-windows.ts";

const darwinRename = `
ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]]);
ObjC.bindFunction("__error", ["int *", []]);
function run(paths) {
  return $.renamex_np(paths[0], paths[1], 4) === 0 ? "0" : String($.__error()[0]);
}`;

// Linux renameat2(AT_FDCWD, from, AT_FDCWD, to, RENAME_NOREPLACE).
const linuxRename = `
import ctypes, errno, os, sys
libc = ctypes.CDLL(None, use_errno=True)
rename = getattr(libc, 'renameat2', None)
if rename is None:
    print(errno.ENOTSUP)
else:
    result = rename(-100, os.fsencode(sys.argv[1]), -100, os.fsencode(sys.argv[2]), 1)
    print(0 if result == 0 else ctypes.get_errno())
`;

function unsupported(): Error {
  return Object.assign(new Error("Atomic no-replace rename is unavailable."), { code: "ENOTSUP" });
}

/** Both paths must be absolute and their directories must remain pinned until the call returns. */
export function renameTeamEntryNoReplace(source: string, destination: string): void {
  const paths = [source, destination];
  if (paths.some(path => !isAbsolute(path) || path.includes("\0"))) throw new Error("Invalid Team Files rename paths.");
  if (process.platform === "win32") return renameWindowsTeamEntryNoReplace(source, destination);
  const descriptors: number[] = [];
  let executable: string, args: string[];
  if (process.platform === "darwin") {
    executable = "/usr/bin/osascript";
    args = ["-l", "JavaScript", "-e", darwinRename, ...paths];
  } else if (process.platform === "linux") {
    // /proc/self changes process across spawn. Duplicate only the directory descriptors named by these paths.
    const inherited = paths.map(path => path.replace(/^\/proc\/self\/fd\/(\d+)(?=\/)/, (_, fd: string) => {
      descriptors.push(Number(fd));
      return "/proc/self/fd/" + (descriptors.length + 2);
    }));
    const python = ["/usr/bin/python3", "/usr/local/bin/python3"].find(file => existsSync(file));
    if (python) {
      executable = python;
      args = ["-I", "-S", "-c", linuxRename, ...inherited];
    } else {
      // The minimal Linux image has perl-base. These are the Linux x86-64 and AArch64 ABI syscall numbers.
      const syscall = process.arch === "x64" ? 316 : process.arch === "arm64" ? 276 : null;
      if (syscall === null || !existsSync("/usr/bin/perl")) throw unsupported();
      executable = "/usr/bin/perl";
      args = ["-f", "-e", "my ($nr,$from,$to)=@ARGV; print syscall(0+$nr,-100,$from,-100,$to,1) == 0 ? 0 : 0+$!;", "--", String(syscall), ...inherited];
    }
  } else throw unsupported();
  const result = spawnSync(executable, args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "pipe", ...descriptors], windowsHide: true });
  if (result.error || result.status !== 0 || !/^\d+$/.test(result.stdout.trim())) throw unsupported();
  const errno = Number(result.stdout.trim());
  if (errno !== 0) throw Object.assign(new Error("Could not rename the Team Files entry."), { code: getSystemErrorName(-errno) });
}
