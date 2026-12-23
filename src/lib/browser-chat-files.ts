// Read documents on this device. Never upload the original archive or silently
// send a partial extraction as if it were the full document.
function officeText(file: File): Promise<string> {
  const worker = new Worker(new URL("./browser-chat-office.worker.ts", import.meta.url), { type: "module" });
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("timeout")), 30000);
    worker.onerror = () => { clearTimeout(timer); reject(Error("format")); };
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (typeof data === "string") resolve(data);
      else reject(Error("format"));
    };
    worker.postMessage(file);
  }).finally(() => worker.terminate());
}

async function extract(file: File) {
  if (/\.(docx|xlsx)$/i.test(file.name)) return officeText(file);
  if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
    const { pdfText } = await import("@/components/knowledge/pdf-text");
    const { text, coverage } = await pdfText(await file.arrayBuffer());
    if (coverage.missing.length) throw Error("scanned page");
    return text;
  }
  if (file.size > 192000 || (!file.type.startsWith("text/") &&
      !/\.(txt|json|md|csv|tsv|log|xml|yaml|yml)$/i.test(file.name))) throw Error("format");
  return new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
}

export async function readChatFiles(files: File[], used: number) {
  if (files.length > 10 || files.reduce((n, f) => n + f.size, 0) > 12 * 1024 * 1024) throw Error("size");
  const result: string[] = [];
  for (const file of files) {
    const content = await extract(file);
    if (!content.trim() || content.includes("\0")) throw Error("format");
    const document = file.name + "\n" + content;
    used += document.length;
    if (used > 48000) throw Error("length");
    result.push(document);
  }
  return result;
}
