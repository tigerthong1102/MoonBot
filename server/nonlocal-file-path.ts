// UNC and Win32 device names are not local message files. Even resolving one may contact its server.
export function isNonLocalFilePath(path: string): boolean {
  const windows = path.replaceAll("/", "\\");
  if (windows.startsWith("\\\\") ||
      ((process.platform === "win32" || path.startsWith("\\")) && /^\\(?:\?\?|Device)\\/i.test(windows)) ||
      (process.platform === "win32" && /^[a-z]:(?!\\)/i.test(windows))) return true;
  // A Windows DOS device can also be spelled as a normal-looking filename, with extensions or trailing spaces.
  if (process.platform === "win32" && windows.split("\\").some((part) =>
    /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part.replace(/[. ]+$/, ""))
  )) return true;
  // A file URL may name a remote host even before the URL is decoded into a UNC path.
  if (/^file:/i.test(path)) {
    try {
      const url = new URL(path);
      return Boolean(url.hostname && url.hostname !== "localhost");
    } catch { /* the file-link parser separately refuses malformed URLs */ }
  }
  return false;
}
