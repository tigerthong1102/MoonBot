import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fs = vi.hoisted(() => ({
  realpath: vi.fn(),
  stat: vi.fn(),
  open: vi.fn(),
  readdir: vi.fn(),
  lstat: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => ({ ...await original<typeof import("node:fs/promises")>(), ...fs }));
const syncFs = vi.hoisted(() => ({ realpath: vi.fn(), lstat: vi.fn() }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  return { ...real, realpathSync: Object.assign(syncFs.realpath, { native: syncFs.realpath }),
    lstatSync: syncFs.lstat, promises: { ...real.promises, ...fs } };
});
vi.mock("./config.ts", async () => {
  const { resolve } = await import("node:path");
  return { DATA_DIR: resolve("fixture-data"), ATTACHMENTS_DIR: resolve("fixture-attachments") };
});

import { readBotFile, saveBotAttachment } from "./bot-attachment.ts";
import { openInboxFile } from "./host/handoff-inbox.ts";
import { ATTACHMENTS_DIR } from "./attachments.ts";
import { canOpenOutsideWorkspaceMessageFile, listMessageFolder, openFileSavedSince, openMessageFile, openMessageFolderEntry, openOutsideWorkspaceMessageFile } from "./message-file.ts";

const workspace = resolve("fixture-workspace");
const file = join(workspace, "report.md");
const close = vi.fn(async () => {});
const directory = { isDirectory: () => true, isFile: () => false };
const regular = { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false, size: 3, dev: 1, ino: 2, mtimeMs: 10 };

beforeEach(() => {
  vi.clearAllMocks();
  // No actual filesystem operations. Every path reaching fs is only recorded.
  fs.realpath.mockImplementation(async (path) => String(path));
  fs.stat.mockImplementation(async (path) => String(path) === file ? regular : directory);
  fs.open.mockImplementation(async () => ({ stat: async () => regular, close, readFile: async () => Buffer.from("abc") }));
  syncFs.realpath.mockImplementation((path) => String(path));
  syncFs.lstat.mockReturnValue(directory);
  fs.readdir.mockResolvedValue(["report.md"]);
  fs.lstat.mockResolvedValue(regular);
});

const networkPaths = [
  String.raw`\\synthetic.invalid\share\preview.png`,
  "//synthetic.invalid/share/preview.png",
  String.raw`\/synthetic.invalid/share/preview.png`,
  "file://synthetic.invalid/share/preview.png",
  "%5C%5Csynthetic.invalid%5Cshare%5Cpreview.png",
  String.raw`\\?\UNC\synthetic.invalid\share\preview.png`,
  String.raw`\\.\PIPE\placeholder`,
  String.raw`\\?\C:\fixture\preview.png`,
  String.raw`\??\UNC\synthetic.invalid\share\preview.png`,
  "%5C%3F%3F%5CUNC%5Csynthetic.invalid%5Cshare%5Cpreview.png",
];

describe("message file paths are local before filesystem resolution", () => {
  it.each(networkPaths)("refuses %s before any filesystem resolution", async (path) => {
    const denied = { status: 403, code: "nonlocal_file_path" };
    await expect(openMessageFile(path, [workspace])).rejects.toMatchObject(denied);
    await expect(listMessageFolder(path, [workspace])).rejects.toMatchObject(denied);
    await expect(openMessageFolderEntry(path, "report.md", [workspace])).rejects.toMatchObject(denied);
    expect(await canOpenOutsideWorkspaceMessageFile(path, [workspace])).toBe(false);
    await expect(openOutsideWorkspaceMessageFile(path, [workspace])).rejects.toMatchObject(denied);
    await expect(openFileSavedSince(path, { since: 0, refuse: [] })).rejects.toMatchObject(denied);
    for (const call of [...Object.values(fs), ...Object.values(syncFs)]) expect(call).not.toHaveBeenCalled();
  });

  it("does not resolve a configured UNC root alongside an allowed local root", async () => {
    const networkRoot = String.raw`\\synthetic.invalid\share`;
    const opened = await openMessageFile("report.md", [networkRoot, workspace]);
    expect(opened.path).toBe(file);
    await opened.handle.close();
    await listMessageFolder(workspace, [networkRoot, workspace]);
    expect(fs.realpath).not.toHaveBeenCalledWith(networkRoot);
    for (const [path] of fs.realpath.mock.calls) expect(String(path)).not.toContain("synthetic.invalid");
  });

  it("does not stat an allowed root whose canonical path is nonlocal", async () => {
    const alias = resolve("local-alias"), nonlocal = String.raw`\\synthetic.invalid\share`;
    fs.realpath.mockImplementation(async (path) => String(path) === alias ? nonlocal : String(path));
    await listMessageFolder(workspace, [alias, workspace]);
    expect(fs.realpath).toHaveBeenCalledWith(alias);
    expect(fs.stat).not.toHaveBeenCalledWith(nonlocal);
  });

  it("refuses an outside grant when any protected root is nonlocal or cannot be resolved", async () => {
    const deniedRoot = resolve("protected-root");
    const remote = String.raw`\\synthetic.invalid\share`;
    for (const root of [remote, deniedRoot]) {
      fs.realpath.mockImplementation(async (path) => {
        if (String(path) === deniedRoot) throw Object.assign(new Error("permission refused"), { code: "EACCES" });
        return String(path);
      });
      vi.clearAllMocks();
      const expected = { status: 403, code: root === remote ? "nonlocal_file_path" : "protected_roots_unavailable" };
      expect(await canOpenOutsideWorkspaceMessageFile(file, [root])).toBe(false);
      await expect(openOutsideWorkspaceMessageFile(file, [root])).rejects.toMatchObject(expected);
      await expect(openFileSavedSince(file, { since: 0, refuse: [root] })).rejects.toMatchObject(expected);
      expect(fs.realpath).not.toHaveBeenCalledWith(file);
      expect(fs.realpath).not.toHaveBeenCalledWith(remote);
      expect(fs.stat).not.toHaveBeenCalled();
      expect(fs.open).not.toHaveBeenCalled();
    }
    // A local protected root that resolves to a network root must fail closed too, without stat/open.
    fs.realpath.mockImplementation(async (path) => String(path) === deniedRoot ? remote : String(path));
    vi.clearAllMocks();
    expect(await canOpenOutsideWorkspaceMessageFile(file, [deniedRoot])).toBe(false);
    await expect(openOutsideWorkspaceMessageFile(file, [deniedRoot])).rejects.toMatchObject({ code: "nonlocal_file_path" });
    await expect(openFileSavedSince(file, { since: 0, refuse: [deniedRoot] })).rejects.toMatchObject({ code: "nonlocal_file_path" });
    expect(fs.realpath).not.toHaveBeenCalledWith(file);
    expect(fs.stat).not.toHaveBeenCalled();
  });

  it.runIf(process.platform === "win32")("denies encoded drive-relative and slash-prefixed NT device paths on Windows", async () => {
    for (const path of ["%44%3Apreview.png", "/%3F%3F/UNC/synthetic.invalid/share/preview.png", "NUL.txt", "COM1"]) {
      await expect(openMessageFile(path, [workspace])).rejects.toMatchObject({ status: 403, code: "nonlocal_file_path" });
      await expect(listMessageFolder(path, [workspace])).rejects.toMatchObject({ status: 403, code: "nonlocal_file_path" });
      for (const call of [...Object.values(fs), ...Object.values(syncFs)]) expect(call).not.toHaveBeenCalled();
    }
  });

  it("keeps relative and absolute local filenames and folder entries usable", async () => {
    for (const path of ["report.md", file]) {
      const opened = await openMessageFile(path, [workspace]);
      expect(opened.path).toBe(file);
      await opened.handle.close();
    }
    await expect(listMessageFolder(workspace, [workspace])).resolves.toMatchObject({
      entries: [{ name: "report.md", bytes: 3 }],
    });
    const entry = await openMessageFolderEntry(workspace, "report.md", [workspace]);
    expect(entry.path).toBe(file);
    await entry.handle.close();
    expect(fs.realpath).toHaveBeenCalledWith(file);
  });
});

describe("nonlocal file refusal is terminal for public bot attachment APIs", () => {
  const inbox = { taskWorkspaces: workspace, botId: "bot", threadId: "thread" };
  const denied = { status: 403, code: "nonlocal_file_path" };

  // Unlike transcript links, bot attachment paths are literal filenames; percent escapes are not decoded.
  it.each(networkPaths.filter((path) => !path.startsWith("%")))("does not fall back for %s", async (path) => {
    const attached = vi.fn(() => []);
    const results: PromiseSettledResult<unknown>[] = [];
    for (const input of [
      { path, roots: [workspace] },
      { path, roots: [workspace], inbox, attached, anyReadable: [workspace], savedThisTurn: { since: 0, refuse: [workspace] } },
      { path, roots: [workspace], guest: { root: "/share", host: workspace } },
    ]) {
      results.push(...await Promise.allSettled([readBotFile(input), saveBotAttachment(input)]));
    }
    await expect(openInboxFile(path, inbox, 100)).resolves.toBeNull();
    for (const call of [...Object.values(fs), ...Object.values(syncFs)]) expect(call).not.toHaveBeenCalled();
    expect(attached).not.toHaveBeenCalled();
    for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: denied });
  });

  it("stops on a nonlocal canonical source result instead of trying the inbox or stored attachment fallback", async () => {
    const nonlocal = String.raw`\\synthetic.invalid\share\report.md`;
    fs.realpath.mockImplementation(async (path) => String(path) === file ? nonlocal : String(path));
    const attached = vi.fn(() => []);
    await expect(readBotFile({ path: file, roots: [workspace], inbox, attached })).rejects.toMatchObject(denied);
    expect(attached).not.toHaveBeenCalled();
    expect(syncFs.realpath).not.toHaveBeenCalled();
    expect(fs.stat).not.toHaveBeenCalledWith(nonlocal);
    expect(fs.open).not.toHaveBeenCalled();
  });

  it("skips an unsafe stored candidate without resolving it, while opening a valid stored file", async () => {
    const stored = join(ATTACHMENTS_DIR, "stored.md");
    const nonlocal = String.raw`\\synthetic.invalid\share\hidden.md`;
    const alias = join(ATTACHMENTS_DIR, "alias.md");
    fs.realpath.mockImplementation(async (path) => String(path) === alias ? nonlocal : String(path));
    fs.stat.mockImplementation(async (path) => [file, stored].includes(String(path)) ? regular : directory);
    const result = await readBotFile({ path: stored, roots: [workspace], attached: () => [
      { path: nonlocal, name: "hidden.md" },
      { path: alias, name: "alias.md" },
      { path: stored, name: "shared.md" },
    ] });
    expect(result).toMatchObject({ name: "shared.md", content: Buffer.from("abc") });
    expect(fs.realpath).not.toHaveBeenCalledWith(nonlocal);
    expect(fs.stat).not.toHaveBeenCalledWith(nonlocal);
  });

  it("opens an ordinary local bot file", async () => {
    await expect(readBotFile({ path: "report.md", roots: [workspace] })).resolves.toMatchObject({
      name: "report.md", content: Buffer.from("abc"),
    });
  });
});
