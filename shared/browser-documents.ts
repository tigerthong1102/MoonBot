// The composer marks only files it actually extracted. Ordinary pasted blocks,
// filename-looking text and provider replies must remain readable verbatim.
export type WebFileParts = [index: number, length: number][];

export function splitBrowserDocuments(text: string, parts: unknown) {
  if (!Array.isArray(parts) || !parts.length || parts.length > 128) return;
  const files: {name: string; text: string}[] = [];
  let display = "", cursor = 0, last = 0;
  for (const part of parts) {
    if (!Array.isArray(part) || part.length !== 2) return;
    const [index, length] = part;
    if (!Number.isSafeInteger(index) || index <= last || !Number.isSafeInteger(length) || length < 3 || length > text.length) return;
    const start = '<pasted-text index="' + index + '">\n';
    const prefix = text.indexOf(start, cursor);
    if (prefix < 0 || (prefix && text.slice(prefix-2, prefix) !== "\n\n")) return;
    const begin = prefix + start.length, end = begin + length;
    const suffix = "\n</pasted-text>";
    if (!text.startsWith(suffix, end)) return;
    const content = text.slice(begin, end);
    const eol = content.indexOf("\n");
    if (eol <= 0 || eol > 255 || eol === content.length - 1) return;
    const name = content.slice(0, eol);
    if (/[\\/\r\u202a-\u202e\u2066-\u2069]/u.test(name)) return;
    files.push({name, text: content});
    display += text.slice(cursor, Math.max(0, prefix-2));
    cursor = end + suffix.length;
    if (cursor < text.length && !text.startsWith("\n\n", cursor)) return;
    last = index;
  }
  return {display: (display + text.slice(cursor)).trim(), files};
}
