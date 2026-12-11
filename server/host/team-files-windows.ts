import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { win32 } from "node:path";

// Windows PowerShell's inbox .NET Framework compiler emits this small helper once per server
// process. Handles are duplicated into this Node process before the acquiring helper exits:
// they stay locked throughout the callback even if every helper process has already exited.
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
    static string VolumePath(SafeFileHandle handle) {
        StringBuilder buffer = new StringBuilder(32768);
        uint size = GetFinalPathNameByHandleW(handle, buffer, (uint)buffer.Capacity, 1); // VOLUME_NAME_GUID
        if (size == 0) throw LastError();
        string path = buffer.ToString();
        if (size >= buffer.Capacity || !path.StartsWith(@"\\?\Volume{", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("A local volume is required");
        return path;
    }
    static void Acquire(IntPtr parent) {
        List<IntPtr> owned = new List<IntPtr>();
        try {
            string path = Console.ReadLine(); // Drive root first; successive names are single components.
            if (path == null || path.Length != 3 || path[1] != ':' || path[2] != '\\') throw new ArgumentException();
            for (;;) {
                // READ_ATTRIBUTES, SHARE_READ only, OPEN_EXISTING, BACKUP_SEMANTICS | OPEN_REPARSE_POINT.
                using (SafeFileHandle file = CreateFileW(path, 0x80, 1, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
                    if (file.IsInvalid) throw LastError();
                    AttributeTag info;
                    if (!GetFileInformationByHandleEx(file, 9, out info, 8)) throw LastError();
                    if ((info.Attributes & 0x400) != 0) throw new Win32Exception(1920); // reparse point
                    if ((info.Attributes & 0x10) == 0) throw new Win32Exception(267); // not a directory
                    path = VolumePath(file);
                    // A substituted drive can start below the volume root and would leave its real ancestors unpinned.
                    if (owned.Count == 0 && path.TrimEnd('\\').IndexOf('}') != path.TrimEnd('\\').Length - 1) throw new InvalidOperationException("A volume-rooted drive is required");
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
            foreach (IntPtr handle in owned) Release(parent, handle);
            throw;
        }
    }
    public static int Main(string[] args) {
        try {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            using (SafeFileHandle owner = Parent()) {
                if (args.Length == 1 && args[0] == "acquire") Acquire(owner.DangerousGetHandle());
                else if (args.Length == 1 && args[0] == "release") {
                    foreach (string h in Console.ReadLine().Split(',')) Release(owner.DangerousGetHandle(), new IntPtr(Int64.Parse(h, CultureInfo.InvariantCulture)));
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

let helper: string | undefined;
function executable() {
  if (helper) return helper;
  const work = mkdtempSync(win32.join(tmpdir(), "startupbot-team-pin-"));
  const target = win32.join(work, "team-directory-pin.exe");
  const powershell = win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const command = "$ErrorActionPreference='Stop'; Add-Type -TypeDefinition ([Console]::In.ReadToEnd()) -OutputAssembly $env:STARTUPBOT_PIN_OUTPUT -OutputType ConsoleApplication";
  try {
    execFileSync(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
      input: source, windowsHide: true, timeout: 30_000, stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PSModulePath: win32.join(win32.dirname(powershell), "Modules"), STARTUPBOT_PIN_OUTPUT: target },
    });
    helper = target;
    process.once("exit", () => { try { rmSync(work, { recursive: true, force: true }); } catch { /* A scanner may retain the executable. */ } });
    return target;
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

const invalidComponent = /[\x00-\x1f<>:"/\\|?*]|[ .]$|^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/iu;
function invoke(mode: "acquire" | "release", input: string): string {
  try {
    return execFileSync(executable(), [mode], { input, encoding: "utf8", windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    const winError = String((error as { stderr?: unknown }).stderr ?? "").trim();
    const code = ({ "2": "ENOENT", "3": "ENOENT", "267": "ENOTDIR", "1920": "ELOOP", "32": "EBUSY" } as Record<string, string>)[winError] ?? "EACCES";
    throw Object.assign(new Error("Could not pin the Team Files directory.", { cause: error }), { code });
  }
}

/** Pin each local directory from the drive root. Use the returned volume-GUID path for the action, so
 * remapping the original drive letter cannot redirect it. The action must complete all path opens synchronously. */
export function withWindowsTeamDirectory<T>(root: string, parts: readonly string[], action: (full: string) => T): T {
  if (process.platform !== "win32" || !/^[A-Za-z]:[\\/]/.test(root)) throw new Error("A local Windows Team Files root is required.");
  const drive = root.slice(0, 2) + "\\";
  const components = [...root.slice(3).split(/[\\/]/).filter(Boolean), ...parts];
  if (components.some(name => !name || invalidComponent.test(name) || Buffer.from(name).toString("utf8") !== name)) throw new Error("Invalid Team Files directory component.");
  const [handles, full] = invoke("acquire", [drive, ...components].join("\n")).replace(/\r?\n$/, "").split(/\r?\n/);
  if (!handles || !/^\d+(,\d+)*$/.test(handles) || !full || !full.startsWith("\\\\?\\Volume{")) throw new Error("Invalid directory pin response.");
  try { return action(full); }
  finally { invoke("release", handles); }
}
