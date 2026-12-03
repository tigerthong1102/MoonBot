const cellMode = process.argv[2] === "xlsx-cell";
const maximum = cellMode ? 512 * 1024 : 4 * 1024 * 1024;
try {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > maximum) throw new Error("Input limit");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, length);
  if (cellMode) {
    const { extractWorkbookCell } = await import("./reconciliation-cell.ts");
    const result = extractWorkbookCell(bytes, process.argv[3] ?? "", process.argv[4] ?? "");
    process.stdout.write(JSON.stringify(result));
  } else {
    const valid = process.argv[2] === "xlsx"
      ? (await import("./reconciliation-workbook.ts")).passiveWorkbook(bytes)
      : process.argv[2] === "pdf" && await (await import("./reconciliation-pdf.ts")).passivePdf(bytes);
    process.exitCode = valid ? 0 : 1;
  }
} catch {
  process.exitCode = 1;
}
export {};
