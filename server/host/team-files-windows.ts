import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createRequire } from "node:module";
import { win32 } from "node:path";
import { windowsReadMethods } from "./team-files-windows-read.ts";
import { windowsQuotaMethods } from "./team-files-windows-quota.ts";

// The server owns the directory handles for the entire synchronous callback, including after the helper exits.
const source = String.raw`
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class TeamDirectoryPin {
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessBasicInfo {
        public IntPtr ExitStatus, Peb, Affinity, Priority, ProcessId, ParentId;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct AttributeTag { public uint Attributes, Tag; }

    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int kind, out ProcessBasicInfo info, int size, out int read);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern SafeFileHandle OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool MoveFileExW(string source, string destination, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int kind, out AttributeTag tag, uint size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder path, uint capacity, uint flags);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool DuplicateHandle(IntPtr sourceProcess, IntPtr handle, IntPtr targetProcess, out IntPtr copy, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    static Win32Exception LastError() { return new Win32Exception(Marshal.GetLastWin32Error()); }

    // Operate on the direct caller only. The caller never supplies a process ID.
    static SafeFileHandle Parent() {
        ProcessBasicInfo info;
        int read;
        if (NtQueryInformationProcess(GetCurrentProcess(), 0, out info, Marshal.SizeOf(typeof(ProcessBasicInfo)), out read) != 0)
            throw new InvalidOperationException("Could not identify the caller");
        SafeFileHandle parent = OpenProcess(0x40, false, info.ParentId.ToInt32()); // PROCESS_DUP_HANDLE
        if (parent.IsInvalid) throw LastError();
        return parent;
    }
    static void Release(IntPtr parent, IntPtr handle) {
        IntPtr local;
        if (!DuplicateHandle(parent, handle, GetCurrentProcess(), out local, 0, false, 3)) throw LastError();
        if (!CloseHandle(local)) throw LastError();
    }
    static void ReleaseAll(IntPtr parent, List<IntPtr> held) {
        Exception failure = null;
        for (int i = held.Count - 1; i >= 0; --i) {
            try { Release(parent, held[i]); } catch (Exception error) { if (failure == null) failure = error; }
        }
        if (failure != null) throw failure;
    }
    static string VolumePath(SafeFileHandle handle) {
        StringBuilder buffer = new StringBuilder(32768);
        uint size = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 1); // VOLUME_NAME_GUID
        if (size == 0) throw LastError();
        string path = buffer.ToString();
        if (size >= buffer.Capacity || !path.StartsWith(@"\\?\Volume{", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("A local volume is required");
        return path;
    }
    static SafeFileHandle OpenDirectory(string path) {
        // READ_ATTRIBUTES, SHARE_READ only, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
        SafeFileHandle file = CreateFileW(path, 0x80, 1, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
        if (file.IsInvalid) throw LastError();
        try {
            AttributeTag info;
            if (!GetFileInformationByHandleEx(file, 9, out info, 8)) throw LastError();
            if ((info.Attributes & 0x400) != 0) throw new Win32Exception(1920); // reparse point
            if ((info.Attributes & 0x10) == 0) throw new Win32Exception(267); // not a directory
            return file;
        } catch {
            file.Dispose();
            throw;
        }
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern bool CreateDirectoryW(string path, IntPtr security);
    static SafeFileHandle AcquireDirectory(string path, bool create) {
        try { return OpenDirectory(path); }
        catch (Win32Exception e) {
            if (!create || (e.NativeErrorCode != 2 && e.NativeErrorCode != 3)) throw;
            if (!CreateDirectoryW(path, IntPtr.Zero) && Marshal.GetLastWin32Error() != 183) throw LastError();
            return OpenDirectory(path);
        }
    }
    static void Acquire(IntPtr parent, bool create, bool pinned) {
        List<IntPtr> owned = new List<IntPtr>();
        try {
            string path = Console.ReadLine(); // Drive root first; successive names are single components.
            if (String.IsNullOrEmpty(path)) throw new ArgumentException();
            if (pinned ? !path.StartsWith(@"\\?\Volume{", StringComparison.OrdinalIgnoreCase) :
                (path.Length != 3 || path[1] != ':' || path[2] != '\\')) throw new ArgumentException();
            for (;;) {
                using (SafeFileHandle file = AcquireDirectory(path, create && owned.Count > 0)) {
                    path = VolumePath(file);
                    // A substituted drive can start below the volume root and would leave its real ancestors unpinned.
                    if (!pinned && owned.Count == 0 && path.TrimEnd('\\').IndexOf('}') != path.TrimEnd('\\').Length - 1) throw new InvalidOperationException("A volume-rooted drive is required");
                    IntPtr held;
                    if (!DuplicateHandle(GetCurrentProcess(), file.DangerousGetHandle(), parent, out held, 0, false, 2)) throw LastError();
                    owned.Add(held);
                }
                string next = Console.ReadLine();
                if (next == null) break;
                path = path.TrimEnd('\\') + "\\" + next;
            }
            Console.WriteLine(String.Join(",", owned.ConvertAll(h => h.ToInt64().ToString(CultureInfo.InvariantCulture))));
            Console.WriteLine(path);
            Console.Out.Flush();
        } catch {
            ReleaseAll(parent, owned);
            throw;
        }
    }
    ${windowsQuotaMethods}
    ${windowsReadMethods}
    public static int Main(string[] args) {
        try {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            if (args.Length == 1 && args[0] == "read") {
                ReadBatch();
                return 0;
            }
            if (args.Length == 1 && args[0] == "usage") {
                Console.WriteLine(Usage(Console.ReadLine()).ToString(CultureInfo.InvariantCulture));
                return 0;
            }
            if (args.Length == 1 && args[0] == "rename") {
                string from = Console.ReadLine(), to = Console.ReadLine();
                if (!MoveFileExW(from, to, 0)) throw LastError();
                return 0;
            }
            using (SafeFileHandle owner = Parent()) {
                if (args.Length == 1 && (args[0] == "acquire" || args[0] == "ensure" || args[0] == "child" || args[0] == "ensure-child"))
                    Acquire(owner.DangerousGetHandle(), args[0].StartsWith("ensure"), args[0].EndsWith("child"));
                else if (args.Length == 1 && args[0] == "release") {
                    List<IntPtr> held = new List<IntPtr>();
                    foreach (string h in Console.ReadLine().Split(',')) held.Add(new IntPtr(Int64.Parse(h, CultureInfo.InvariantCulture)));
                    ReleaseAll(owner.DangerousGetHandle(), held);
                } else throw new ArgumentException();
            }
            return 0;
        } catch (Win32Exception e) {
            Console.Error.WriteLine(e.NativeErrorCode);
        } catch {
            Console.Error.WriteLine("invalid");
        }
        return 1;
    }
}`;

declare const __STARTUPBOT_BUNDLED_WINDOWS_PINS__: boolean;
let helper: string | undefined;
function executable(): string {
  if (typeof __STARTUPBOT_BUNDLED_WINDOWS_PINS__ !== "undefined" && __STARTUPBOT_BUNDLED_WINDOWS_PINS__) {
    const verified = createRequire(import.meta.url)("./team-directory-pin.cjs") as () => string;
    return verified();
  }
  return helper ??= compileWindowsTeamHelper();
}

export function compileWindowsTeamHelper(): string {
  const powershell = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const compile = `
$ErrorActionPreference = 'Stop'
$base = [Environment]::GetFolderPath('LocalApplicationData')
if ([string]::IsNullOrWhiteSpace($base)) { throw 'Local application data is unavailable' }
$work = [IO.Path]::Combine($base, 'startupbot-team-pin-' + [Guid]::NewGuid().ToString('N'))
$acl = New-Object Security.AccessControl.DirectorySecurity
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl.SetOwner($owner)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
[void][IO.Directory]::CreateDirectory($work, $acl)
try {
    $env:TEMP = $work
    $env:TMP = $work
    $target = [IO.Path]::Combine($work, 'team-directory-pin.exe')
    Add-Type -TypeDefinition ([Console]::In.ReadToEnd()) -OutputAssembly $target -OutputType ConsoleApplication
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    [Console]::Write($target)
} catch {
    [IO.Directory]::Delete($work, $true)
    throw
}`;
  const target = execFileSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", compile], {
    input: source, encoding: "utf8", windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PSModulePath: win32.join(win32.dirname(powershell), "Modules") },
  });
  if (!win32.isAbsolute(target) || win32.basename(target) !== "team-directory-pin.exe" ||
      !/^startupbot-team-pin-[a-f0-9]{32}$/.test(win32.basename(win32.dirname(target)))) throw new Error("Invalid directory pin executable.");
  process.once("exit", () => { try { rmSync(win32.dirname(target), { recursive: true, force: true }); } catch { /* The system scanner may still hold the executable. */ } });
  return target;
}

const invalidComponent = /[<>:"/\\|?*]|[ .]$|^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu;
function invoke(mode: "acquire" | "ensure" | "child" | "ensure-child" | "release" | "rename" | "usage", input: string): string {
  try {
    return execFileSync(executable(), [mode], { input, encoding: "utf8", windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    const winError = String((error as { stderr?: unknown }).stderr ?? "").trim();
    const code = ({ "2": "ENOENT", "3": "ENOENT", "267": "ENOTDIR", "1920": "ELOOP", "32": "EBUSY", "17": "EXDEV", "80": "EEXIST", "183": "EEXIST" } as Record<string, string>)[winError] ?? "EACCES";
    throw Object.assign(new Error(`Could not ${mode} the Team Files entry.`, { cause: error }), { code });
  }
}

/** Pin each local directory from the drive root. Use the returned volume-GUID path for the action, so
 * remapping the original drive letter cannot redirect it. The action must complete all path opens synchronously. */
export function withWindowsTeamDirectory<T>(root: string, parts: readonly string[], action: (full: string) => T, create = false): T {
  if (process.platform !== "win32" || !/^[A-Za-z]:[\\/]/.test(root)) throw new Error("A local Windows Team Files root is required.");
  const drive = root.slice(0, 2) + "\\";
  const components = [...root.slice(3).split(/[\\/]/).filter(Boolean), ...parts];
  return withWindowsPins(drive, components, create ? "ensure" : "acquire", action);
}

export function withWindowsPinnedChildren<T>(root: string, parts: string[], action: (full: string) => T, create: boolean): T {
  if (!root.startsWith("\\\\?\\Volume{") || /[\r\n]/.test(root)) throw new Error("Invalid pinned Windows directory.");
  return withWindowsPins(root, parts, create ? "ensure-child" : "child", action);
}

function withWindowsPins<T>(root: string, components: string[], mode: "acquire" | "ensure" | "child" | "ensure-child", action: (full: string) => T): T {
  if (components.some(name => !name || invalidComponent.test(name) || Array.from(name).some(c => c.charCodeAt(0) < 32) || Buffer.from(name).toString("utf8") !== name)) throw new Error("Invalid Team Files directory component.");
  const [handles, full] = invoke(mode, [root, ...components].join("\n")).replace(/\r?\n$/, "").split(/\r?\n/);
  if (!handles || !/^\d+(,\d+)*$/.test(handles) || !full || !full.startsWith("\\\\?\\Volume{")) throw new Error("Invalid directory pin response.");
  try { return action(full); }
  finally { invoke("release", handles); }
}

export function renameWindowsTeamEntryNoReplace(source: string, destination: string): void {
  if (process.platform !== "win32" || [source, destination].some(path => !win32.isAbsolute(path) || /[\n\r]/.test(path))) {
    throw new Error("Invalid Windows Team Files rename paths.");
  }
  invoke("rename", source + "\n" + destination);
}

/** Count ordinary files while keeping both the root and each enumerated directory pinned. */
export function windowsTeamDirectoryUsage(root: string): number {
  return withWindowsTeamDirectory(root, [], directory => {
    const raw = invoke("usage", directory).trim();
    const bytes = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(bytes)) throw new Error("Invalid Team Files usage.");
    return bytes;
  });
}

export function readWindowsTeamFiles(directory: string, paths: string[], limit: number): Array<Buffer | null> {
  if (paths.some(path => path.split("/").some(name => !name || invalidComponent.test(name) || /[\r\n\0]/u.test(name)))) {
    throw new Error("Invalid Windows template file name.");
  }
  let bytes: Buffer;
  try {
    bytes = execFileSync(executable(), ["read"], { input: [directory, String(limit), ...paths].join("\n"),
      maxBuffer: Math.max(65_536, limit + 4 * paths.length + 1), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    if (String((error as { stderr?: unknown }).stderr ?? "").trim() === "223") throw Object.assign(new Error("File exceeds byte limit"), { code: "EFBIG" });
    throw error;
  }
  let offset = 0;
  const files = paths.map(() => {
    const size = bytes.readInt32LE(offset);
    offset += 4;
    if (size === -1) return null;
    if (size < 0 || offset + size > bytes.length) throw new Error("Invalid template file response.");
    const file = bytes.subarray(offset, offset + size);
    offset += size;
    return file;
  });
  if (offset !== bytes.length) throw new Error("Unexpected template file response.");
  return files;
}
