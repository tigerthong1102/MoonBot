import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Kind = "pdf" | "xlsx";
export const DOCUMENT_BYTES = 4 * 1024 * 1024;
const checked = new Set<string>();
const key = (kind: Kind, bytes: Buffer) => kind + ":" + createHash("sha256").update(bytes).digest("hex");
const source = new URL("./reconciliation-document.worker.ts", import.meta.url);
const worker = fileURLToPath(existsSync(source) ? source : new URL("./reconciliation-document.worker.js", import.meta.url));
const options = {
  timeout: 15_000, maxBuffer: 1024, windowsHide: true,
  env: { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
};
function args(kind: Kind | "xlsx-cell") { return ["--max-old-space-size=128", "--disable-warning=ExperimentalWarning", worker, kind]; }
function remember(digest: string) {
  if (checked.size >= 128) checked.delete(checked.values().next().value!);
  checked.add(digest);
}
function refused(kind: Kind) {
  return Object.assign(new Error(kind === "pdf" ? "Use a static report.pdf without interactive actions, embedded files or forms (up to 4 MiB)." : "Use a value-only reconciliation.xlsx with numeric totals and plain source references. Formulas, external relationships and embedded content cannot be delivered (up to 4 MiB)."), { status: 400 });
}

export async function verifyReconciliationDocument(kind: Kind, bytes: Buffer): Promise<void> {
  if (!bytes.length || bytes.length > DOCUMENT_BYTES) throw refused(kind);
  const digest = key(kind, bytes);
  if (checked.has(digest)) return;
  await new Promise<void>((resolve, reject) => {
    const child = execFile(process.execPath, args(kind), options, error => error ? reject(refused(kind)) : resolve());
    child.stdin?.on("error", () => reject(refused(kind)));
    child.stdin?.end(bytes);
  });
  remember(digest);
}

export function verifiedReconciliationDocument(kind: Kind, bytes: Buffer): boolean {
  if (!bytes.length || bytes.length > DOCUMENT_BYTES) return false;
  const digest = key(kind, bytes);
  if (checked.has(digest)) return true;
  const result = spawnSync(process.execPath, args(kind), { ...options, input: bytes });
  if (result.status !== 0) return false;
  remember(digest);
  return true;
}

let readingCell = false;

/** Offline only. Reads a stored cell as source text and never evaluates a formula. */
export async function readWorkbookCell(bytes: Buffer, sheet: string, address: string) {
  const denied = () => new Error("Unable to read the selected value-only worksheet cell.");
  if (!bytes.length || bytes.length > 512 * 1024 || !sheet || sheet.length > 31 || sheet.includes("\0") ||
      !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(address)) throw denied();
  type Cell = ReturnType<typeof import("./reconciliation-cell.ts").extractWorkbookCell>;
  if (readingCell) throw denied();
  readingCell = true;
  return new Promise<Cell>((resolve, reject) => {
    const header = Buffer.from(JSON.stringify({ sheet, address }));
    const size = Buffer.alloc(2);
    size.writeUInt16BE(header.length);
    const child = execFile(process.execPath, args("xlsx-cell"),
      { ...options, killSignal: "SIGKILL", maxBuffer: 16 * 1024 }, (error, stdout) => {
        if (error) { reject(denied()); return; }
        try { resolve(JSON.parse(stdout) as Cell); } catch { reject(denied()); }
      });
    child.stdin?.on("error", () => child.kill("SIGKILL"));
    child.stdin?.end(Buffer.concat([size, header, bytes]));
  }).finally(() => { readingCell = false; });
}
