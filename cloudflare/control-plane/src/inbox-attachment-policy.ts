import { HTTPError } from "./http-error";

export const attachmentExtensions = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "heif",
  "avif",
  "mp3",
  "wav",
  "m4a",
  "webm",
  "mp4",
  "mov",
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "txt",
  "csv",
  "md",
  "markdown",
];

export function checkAttachmentName(name: string) {
  const parts = name.normalize("NFKC").toLowerCase().split(".");
  if (
    parts.length < 2 ||
    !attachmentExtensions.includes(parts.at(-1)!) ||
    /[\p{Cf}]/u.test(name) ||
    parts
      .slice(1, -1)
      .some((part) =>
        /^(?:exe|msi|bat|cmd|ps1|vbs|js|scr|lnk|apk|dmg|pkg|app|sh|html?|svg|zip|rar|7z|docm|xlsm|pptm)$/.test(
          part.trim(),
        ),
      )
  )
    throw new HTTPError(415, "attachment_blocked");
}

// Reject recognizable executable or active content even when the filename is permitted.
// Prefix filtering cannot certify a document as virus-free.
export function checkAttachmentBytes(bytes: Uint8Array) {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart();
  const magic = Array.from(bytes.subarray(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
  if (
    /^(?:4d5a|7f454c46|feedfa(?:ce|cf)|(?:ce|cf)faedfe|cafebabe|d0cf11e0|52617221|377abcaf)/.test(magic) ||
    /^(?:#!|<!doctype\s+html|<(?:html|script|svg|iframe|hta:application)\b)/i.test(prefix)
  )
    throw new HTTPError(415, "attachment_blocked");
}

const latin = new TextDecoder("latin1");
const decode = (bytes: Uint8Array) => latin.decode(bytes);
const blocked = () => new HTTPError(415, "attachment_blocked");

// This is an early content policy, independent of the optional antivirus.
// Keep overlap between chunks so an object name can span two upload parts.
export function policy(name: string) {
  const extension = name.normalize("NFKC").split(".").pop()?.toLowerCase();
  const requiredPart = new Map([
    ["docx", "word/document.xml"],
    ["pptx", "ppt/presentation.xml"],
    ["xlsx", "xl/workbook.xml"],
  ]).get(extension ?? "");
  let previous = new Uint8Array(0);
  let format: "pdf" | "office" | "other" | undefined;
  let contentTypes = false,
    document = false;
  return {
    push(bytes: Uint8Array) {
      const part = bytes;
      if (!format) {
        checkAttachmentBytes(bytes);
        const zip = [80, 75, 3, 4].every((value, i) => part[i] === value);
        if (zip && !requiredPart) throw blocked();
        format = zip
          ? "office"
          : extension === "pdf" || decode(part.subarray(0, 1024)).includes("%PDF-")
            ? "pdf"
            : "other";
      }
      if (format === "other") return;
      const data = new Uint8Array(previous.length + part.length);
      data.set(previous);
      data.set(part, previous.length);
      if (format === "office") {
        const text = decode(data);
        if (/vbaProject\.bin|\/activeX\/|\/embeddings\/oleObject/i.test(text)) throw blocked();
        contentTypes ||= text.includes("[Content_Types].xml");
        document ||= Boolean(requiredPart && text.includes(requiredPart));
      } else if (data.includes(47)) {
        const text = decode(data).replace(/#([0-9a-f]{2})/gi, (_, hex: string) =>
          String.fromCharCode(parseInt(hex, 16)),
        );
        if (/\/(?:JavaScript|JS|Launch|EmbeddedFiles?|RichMedia|SubmitForm|ImportData)\b/i.test(text)) throw blocked();
      }
      previous = data.slice(-96);
    },
    finish() {
      if (format === "office" && !(contentTypes && document)) throw blocked();
    },
  };
}
