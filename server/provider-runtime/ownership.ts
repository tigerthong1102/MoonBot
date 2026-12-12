import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";

const checkAcl = `
$ErrorActionPreference = 'Stop'
$PSModuleAutoLoadingPreference = 'None'
$user = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($env:STARTUPBOT_INSTALL -eq '1' -and [Security.Principal.WindowsPrincipal]::new($user).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 21 }
$trusted = @($user.User.Value, 'S-1-5-18', 'S-1-5-32-544', 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
$writes = [Security.AccessControl.FileSystemRights]'Write,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership'
$paths = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:STARTUPBOT_ACL_PATHS))
foreach ($path in $paths.Split([char]0)) {
  $acl = [System.IO.Directory]::GetAccessControl($path)
  if ($trusted -notcontains $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value) { exit 22 }
  foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
    if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $writes) -and
        ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
        $trusted -notcontains $rule.IdentityReference.Value) { exit 23 }
  }
}
`;

const aclCache = new Map<string, string>();

export function assertPrivateAncestors(path: string, installing = false): void {
  const uid = process.getuid?.();
  const target = realpathSync(path);
  let current = target;
  const windows = process.platform === "win32";
  const profile = windows ? realpathSync(userInfo().homedir) : undefined;
  const names: string[] = [], identities: string[] = [];
  for (;;) {
    const info = lstatSync(current, { bigint: true });
    const stickyAncestor = current !== target && info.uid === 0n && (info.mode & 0o1000n) !== 0n;
    if (!info.isDirectory() || (uid !== undefined && ((info.uid !== BigInt(uid) && info.uid !== 0n)
      || ((info.mode & 0o022n) !== 0n && !stickyAncestor)))) throw new Error("A private, user-owned SDK folder is required.");
    if (windows) { names.push(current); identities.push(String(info.ctimeNs)); }
    if (dirname(current) === current || current === profile) break;
    current = dirname(current);
  }
  if (!windows) return;
  if (installing && relative(current, profile!) !== "") throw new Error("Use a data folder in the Windows user profile for a local SDK.");
  const stamp = identities.join("/");
  if (!installing && aclCache.get(target) === stamp) return;
  const system = process.env.SystemRoot;
  if (!system || !isAbsolute(system)) throw new Error("Windows security services are unavailable.");
  const shell = join(system, "System32", "WindowsPowerShell", "v1.0");
  const local = join(profile!, "AppData", "Local");
  execFileSync(join(shell, "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", checkAcl], {
      env: {
        SystemRoot: system, WINDIR: system, USERPROFILE: profile, LOCALAPPDATA: local, APPDATA: join(profile!, "AppData", "Roaming"),
        TEMP: join(local, "Temp"), TMP: join(local, "Temp"), PSModulePath: join(shell, "Modules"), PATH: join(system, "System32"),
        STARTUPBOT_INSTALL: installing ? "1" : "0", STARTUPBOT_ACL_PATHS: Buffer.from(names.join("\0")).toString("base64"),
      },
      windowsHide: true, timeout: 20_000, stdio: "ignore",
    });
  aclCache.set(target, stamp);
}
