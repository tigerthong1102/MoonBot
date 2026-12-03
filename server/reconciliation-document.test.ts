import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ZipReader, Uint8ArrayReader, TextWriter } from "@zip.js/zip.js";
import { buildZip } from "./testing/zip-fixture.ts";
import { readWorkbookCell, verifyReconciliationDocument, verifiedReconciliationDocument } from "./reconciliation-document.ts";

const workbook = readFileSync(new URL("./testing/fixtures/reconciliation/reconciliation.xlsx", import.meta.url));
const pdf = readFileSync(new URL("./testing/fixtures/reconciliation/report.pdf", import.meta.url));

async function workbookWith(part: string, edit: (text: string) => string, extra?: string, renamedSheet?: string) {
  const reader = new ZipReader(new Uint8ArrayReader(workbook));
  try {
    const members = [];
    for (const entry of await reader.getEntries()) {
      if (entry.directory) continue;
      const data = await entry.getData(new TextWriter());
      const filename = renamedSheet ? entry.filename.replace("sheet1.xml", renamedSheet) : entry.filename;
      let xml = entry.filename === part ? edit(data) : data;
      if (renamedSheet) xml = xml.replaceAll("sheet1.xml", renamedSheet);
      members.push({ name: filename, data: xml });
    }
    if (extra) members.push({ name: extra, data: "fixture" });
    return buildZip(members);
  } finally { await reader.close(); }
}

describe("passive reconciliation documents", () => {
  it("preserves the exact workbook and PDF that carry numeric totals and source identifiers", async () => {
    for (const [kind, bytes] of [["xlsx", workbook], ["pdf", pdf]] as const) {
      const digest = createHash("sha256").update(bytes).digest("hex");
      await verifyReconciliationDocument(kind, bytes);
      expect(verifiedReconciliationDocument(kind, bytes)).toBe(true);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(digest);
    }
  });

  it("reads one exact stored cell with workbook digest and source coordinates", async () => {
    const simultaneous = await Promise.allSettled([readWorkbookCell(workbook, "Reconciliation", "A1"), readWorkbookCell(workbook, "Reconciliation", "B2")]);
    expect(simultaneous.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    const copied = await workbookWith("xl/worksheets/sheet1.xml", xml => xml.replace("<v>700</v>", "<v>-0012.500</v>"));
    expect(await readWorkbookCell(copied, "Reconciliation", "B2")).toEqual({
      workbookSha256: createHash("sha256").update(copied).digest("hex"), sheet: "Reconciliation", address: "B2",
      kind: "number", value: "-0012.500",
    });
    expect(await readWorkbookCell(workbook, "Reconciliation", "A2")).toMatchObject({ kind: "text", value: "INV-1" });
    const remapped = await workbookWith("xl/workbook.xml", xml => xml.replace('name="Reconciliation"', 'name="Ledger"'), undefined, "sheet17.xml");
    expect(await readWorkbookCell(remapped, "Ledger", "B2")).toMatchObject({ sheet: "Ledger", address: "B2", value: "700" });
    await expect(readWorkbookCell(workbook, "Wrong sheet", "A2")).rejects.toThrow();
  });

  it("rejects ambiguous coordinates, unsupported values, styles and concealed sources", async () => {
    for (const [before, after] of [
      ['r="B2"', 'r="A2"'], ['r="B2"', 'r="B1"'], ['t="n"', 't="s"'], ['t="n"', 't="d"'],
      ['t="n"', 's="1" t="n"'], ['<row r="2">', '<row hidden="1" r="2">'],
      ['<v>700</v>', '<f>300+400</f><v>700</v>'], ['<v>700</v>', '<v>700</v><v>2</v>'],
      ['<v>700</v>', '<v>NaN</v>'], ['<v>700</v>', '<v>' + '1'.repeat(2049) + '</v>'],
    ]) {
      const bytes = await workbookWith("xl/worksheets/sheet1.xml", xml => xml.replace(before!, after!));
      await expect(readWorkbookCell(bytes, "Reconciliation", "B2")).rejects.toThrow();
    }
    for (const [part, edit] of [
      ["xl/workbook.xml", (xml: string) => xml.replace('state="visible"', 'state="veryHidden"')],
      ["xl/styles.xml", (xml: string) => xml.replace('numFmtId="0"', 'numFmtId="14"')],
      ["xl/_rels/workbook.xml.rels", (xml: string) => xml.replace('Id="rId1"', 'TargetMode="External" Id="rId1"')],
    ] as const) await expect(readWorkbookCell(await workbookWith(part, edit), "Reconciliation", "B2")).rejects.toThrow();
    await expect(readWorkbookCell(workbook, "Reconciliation", "XFE1")).rejects.toThrow();
    await expect(readWorkbookCell(workbook, "Reconciliation", "B5")).rejects.toThrow();
  });

  it("refuses input, decompression and integrity failures before returning a cell", async () => {
    await expect(readWorkbookCell(Buffer.alloc(512 * 1024 + 1), "Reconciliation", "A1")).rejects.toThrow();
    for (const declaredBytes of [3, 2 * 1024 * 1024 + 1]) {
      const bytes = buildZip([{ name: "xl/workbook.xml", data: "small fixture", declaredBytes }]);
      await expect(readWorkbookCell(bytes, "Reconciliation", "A1")).rejects.toThrow();
    }
    const corrupt = Buffer.from(workbook);
    corrupt.writeUInt32LE(0, 14);
    await expect(readWorkbookCell(corrupt, "Reconciliation", "A1")).rejects.toThrow();
  });

  it("refuses safe sample formulas, non-internal relationships, embedded parts and unknown worksheet instructions", async () => {
    for (const tampered of [
      await workbookWith("xl/worksheets/sheet1.xml", s => s.replace("<v>700</v>", "<f>SUM(300,400)</f><v>700</v>")),
      await workbookWith("xl/_rels/workbook.xml.rels", s => s.replace('Id="rId1"', 'TargetMode="External" Id="rId1"')),
      await workbookWith("xl/workbook.xml", s => s, "xl/embeddings/fixture.bin"),
      await workbookWith("xl/worksheets/sheet1.xml", s => s.replace("</worksheet>", "<futureFeature/></worksheet>")),
    ]) {
      await expect(verifyReconciliationDocument("xlsx", tampered)).rejects.toThrow(/value-only/);
      expect(verifiedReconciliationDocument("xlsx", tampered)).toBe(false);
    }
  });

  it("accepts the tagged structure attributes used by Chromium when printing a reconciliation table", async () => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText("Source [2]: 700.00 - 650.00 = 50.00");
    const attrs = doc.context.obj([{ O: "Layout" }, { O: "Table" }]);
    const structure = doc.context.obj({ Type: "StructElem", S: "Table", A: attrs });
    doc.catalog.set(PDFName.of("StructTreeRoot"), doc.context.obj({ Type: "StructTreeRoot", K: structure }));
    await verifyReconciliationDocument("pdf", Buffer.from(await doc.save()));
  });

  it("refuses a fillable PDF, an attachment, an incomplete PDF and non-documents", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    doc.getForm().createTextField("Source note").addToPage(page);
    const interactive = Buffer.from(await doc.save());
    await expect(verifyReconciliationDocument("pdf", interactive)).rejects.toThrow(/static report/);
    const action = await PDFDocument.create();
    action.addPage();
    action.catalog.set(PDFName.of("OpenAction"), action.context.obj({ Type: "Action", S: "Named", N: "NextPage" }));
    expect(verifiedReconciliationDocument("pdf", Buffer.from(await action.save()))).toBe(false);
    const attached = await PDFDocument.create();
    attached.addPage();
    await attached.attach(Buffer.from("fixture"), "note.txt");
    for (const contents of [Buffer.from(await attached.save()), Buffer.from("%PDF-1.4\n%%EOF"), Buffer.from("no document")]) {
      expect(verifiedReconciliationDocument("pdf", contents)).toBe(false);
    }
  });
});
