import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ZipReader, Uint8ArrayReader, TextWriter } from "@zip.js/zip.js";
import { buildZip } from "./testing/zip-fixture.ts";
import { readWorkbookCell, verifyReconciliationDocument, verifiedReconciliationDocument } from "./reconciliation-document.ts";

const workbook = readFileSync(new URL("./testing/fixtures/reconciliation/reconciliation.xlsx", import.meta.url));
const pdf = readFileSync(new URL("./testing/fixtures/reconciliation/report.pdf", import.meta.url));

async function workbookWith(part: string, edit: (text: string) => string, extra?: string, renamedSheet?: string, styleFree = false) {
  const reader = new ZipReader(new Uint8ArrayReader(workbook));
  try {
    const members = [];
    for (const entry of await reader.getEntries()) {
      if (entry.directory || (styleFree && entry.filename === "xl/styles.xml")) continue;
      const data = await entry.getData(new TextWriter());
      const filename = renamedSheet ? entry.filename.replace("sheet1.xml", renamedSheet) : entry.filename;
      let xml = entry.filename === part ? edit(data) : data;
      if (styleFree && entry.filename === "[Content_Types].xml") xml = xml.replace(/<Override [^>]*PartName="\/xl\/styles.xml"[^>]*\/>/, "");
      if (styleFree && entry.filename === "xl/_rels/workbook.xml.rels") xml = xml.replace(/<Relationship [^>]*Type="[^"]+\/styles"[^>]*\/>/, "");
      if (renamedSheet) xml = xml.replaceAll("sheet1.xml", renamedSheet);
      members.push({ name: filename, data: xml });
    }
    if (extra) members.push({ name: extra, data: "fixture" });
    return buildZip(members);
  } finally { await reader.close(); }
}

const plainWorkbook = (part = "", edit: (xml: string) => string = xml => xml, name?: string) =>
  workbookWith(part, edit, undefined, name, true);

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
    const plain = await plainWorkbook();
    const simultaneous = await Promise.allSettled([readWorkbookCell(plain, "Reconciliation", "A1"), readWorkbookCell(plain, "Reconciliation", "B2")]);
    expect(simultaneous.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    const copied = await plainWorkbook("xl/worksheets/sheet1.xml", xml => xml.replace("<v>700</v>", "<v>-0012.500</v>"));
    expect(await readWorkbookCell(copied, "Reconciliation", "B2")).toEqual({
      workbookSha256: createHash("sha256").update(copied).digest("hex"), sheet: "Reconciliation", address: "B2",
      kind: "number", value: "-0012.500",
    });
    expect(await readWorkbookCell(plain, "Reconciliation", "A2")).toMatchObject({ kind: "text", value: "INV-1" });
    const remapped = await plainWorkbook("xl/workbook.xml", xml => xml.replace('name="Reconciliation"', 'name="Ledger"'), "sheet17.xml");
    expect(await readWorkbookCell(remapped, "Ledger", "B2")).toMatchObject({ sheet: "Ledger", address: "B2", value: "700" });
    await expect(readWorkbookCell(plain, "Wrong sheet", "A2")).rejects.toThrow();
  });

  it("rejects ambiguous coordinates, unsupported values, styles and concealed sources", async () => {
    const plain = await plainWorkbook();
    for (const [before, after] of [
      ['r="B2"', 'r="A2"'], ['r="B2"', 'r="B1"'], ['t="n"', 't="s"'], ['t="n"', 't="d"'],
      ['t="n"', 's="1" t="n"'], ['<row r="2">', '<row hidden="1" r="2">'],
      ['<v>700</v>', '<f>300+400</f><v>700</v>'], ['<v>700</v>', '<v>700</v><v>2</v>'],
      ['<v>700</v>', '<v>NaN</v>'], ['<v>700</v>', '<v>' + '1'.repeat(2049) + '</v>'],
    ]) {
      const bytes = await plainWorkbook("xl/worksheets/sheet1.xml", xml => xml.replace(before!, after!));
      await expect(readWorkbookCell(bytes, "Reconciliation", "B2")).rejects.toThrow();
    }
    for (const [part, edit] of [
      ["xl/workbook.xml", (xml: string) => xml.replace('state="visible"', 'state="veryHidden"')],
      ["xl/_rels/workbook.xml.rels", (xml: string) => xml.replace('Id="rId1"', 'TargetMode="External" Id="rId1"')],
    ] as const) await expect(readWorkbookCell(await plainWorkbook(part, edit), "Reconciliation", "B2")).rejects.toThrow();
    await expect(readWorkbookCell(plain, "Reconciliation", "XFE1")).rejects.toThrow();
    await expect(readWorkbookCell(plain, "Reconciliation", "B5")).rejects.toThrow();
  });

  it("refuses implicit styles, concealed zero values and misleading display strings", async () => {
    const styled = await workbookWith("xl/styles.xml", xml => xml.replace("<font>", "<font><strike/>"));
    await expect(readWorkbookCell(styled, "Reconciliation", "B2")).rejects.toThrow();
    for (const visibility of [
      (xml: string) => xml.replace("<sheetView ", '<sheetView showZeros="0" '),
      (xml: string) => xml.replace("<sheetFormatPr ", '<sheetFormatPr defaultColWidth="0" '),
    ]) {
      const bytes = await plainWorkbook("xl/worksheets/sheet1.xml", xml => visibility(xml.replace(">700<", ">0<")));
      await expect(readWorkbookCell(bytes, "Reconciliation", "B2")).rejects.toThrow();
    }
    for (const unsafe of ["a\u202Eb", "a\ufffdb"]) {
      const sheet = await plainWorkbook("xl/workbook.xml", xml => xml.replace('name="Reconciliation"', `name="${unsafe}"`));
      await expect(readWorkbookCell(sheet, unsafe, "B2")).rejects.toThrow();
      const value = await plainWorkbook("xl/worksheets/sheet1.xml", xml => xml.replace("INV-1", unsafe));
      await expect(readWorkbookCell(value, "Reconciliation", "A2")).rejects.toThrow();
    }
  });

  it("validates every sheet identity including unselected OOXML escapes and duplicate IDs", async () => {
    async function twoSheets(name: string, sheetId: string) {
      const reader = new ZipReader(new Uint8ArrayReader(await plainWorkbook()));
      const members = [];
      try {
        for (const entry of await reader.getEntries()) {
          if (entry.directory) continue;
          let data = await entry.getData(new TextWriter());
          if (entry.filename === "xl/workbook.xml") data = data.replace("</sheets>",
            `<sheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" name="${name}" sheetId="${sheetId}" r:id="rId17"/></sheets>`);
          if (entry.filename === "xl/_rels/workbook.xml.rels") data = data.replace("</Relationships>",
            '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet17.xml" Id="rId17"/></Relationships>');
          if (entry.filename === "[Content_Types].xml") data = data.replace("</Types>",
            '<Override PartName="/xl/worksheets/sheet17.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
          if (entry.filename === "xl/worksheets/sheet1.xml") members.push({name:"xl/worksheets/sheet17.xml", data});
          members.push({name:entry.filename, data});
        }
      } finally { await reader.close(); }
      return buildZip(members);
    }
    expect(await readWorkbookCell(await twoSheets("Ledger", "17"), "Ledger", "B2")).toMatchObject({ value:"700" });
    for (const name of ["Ledger_x005F_2026", "Ledger_x202E_2026"]) {
      const unsafe = await twoSheets(name, "17");
      for (const requested of [name, "Reconciliation"]) await expect(readWorkbookCell(unsafe, requested, "B2")).rejects.toThrow();
    }
    await expect(readWorkbookCell(await twoSheets("Ledger", "1"), "Reconciliation", "B2")).rejects.toThrow();
    for (const id of ["", ' sheetId="4294967296"']) {
      const invalid = await plainWorkbook("xl/workbook.xml", xml => xml.replace(' sheetId="1"', id));
      await expect(readWorkbookCell(invalid, "Reconciliation", "B2")).rejects.toThrow();
    }
  });

  it("accepts only bounded metadata from stdin, keeping source names out of process arguments", async () => {
    const bytes = await plainWorkbook();
    const header = Buffer.from(JSON.stringify({ sheet: "Reconciliation", address: "A2" }));
    const length = Buffer.alloc(2);
    length.writeUInt16BE(header.length);
    const script = fileURLToPath(new URL("./reconciliation-document.worker.ts", import.meta.url));
    const run = (input: Buffer) => spawnSync(process.execPath, [script, "xlsx-cell"], {input, timeout: 5000});
    expect(JSON.parse(run(Buffer.concat([length, header, bytes])).stdout.toString()).value).toBe("INV-1");
    for (const input of [Buffer.from([1, 1]), Buffer.from([0, 2, 123]), bytes]) {
      const rejected = run(input);
      expect(rejected.status).toBe(1);
      expect(rejected.stdout.length).toBe(0);
    }
  });

  it("refuses alternate ZIP metadata in either directory while the original validator remains compatible", async () => {
    const plain = await plainWorkbook();
    const extra = Buffer.from([0xfe, 0xca, 0, 0]);
    for (const central of [false, true]) {
      const bytes = Buffer.from(plain);
      const end = bytes.length - 22;
      const directory = bytes.readUInt32LE(end + 16);
      const size = bytes.readUInt32LE(end + 12);
      let last = directory;
      while (last + 46 + bytes.readUInt16LE(last + 28) < end) last += 46 + bytes.readUInt16LE(last + 28);
      const local = bytes.readUInt32LE(last + 42);
      const insert = central ? end : local + 30 + bytes.readUInt16LE(local + 26);
      bytes.writeUInt16LE(extra.length, central ? last + 30 : local + 28);
      if (central) bytes.writeUInt32LE(size + extra.length, end + 12);
      else bytes.writeUInt32LE(directory + extra.length, end + 16);
      const modified = Buffer.concat([bytes.subarray(0, insert), extra, bytes.subarray(insert)]);
      await verifyReconciliationDocument("xlsx", modified);
      await expect(readWorkbookCell(modified, "Reconciliation", "A2")).rejects.toThrow();
    }
  });

  it("refuses input, decompression and integrity failures before returning a cell", async () => {
    await expect(readWorkbookCell(Buffer.alloc(512 * 1024 + 1), "Reconciliation", "A1")).rejects.toThrow();
    for (const declaredBytes of [3, 2 * 1024 * 1024 + 1]) {
      const bytes = buildZip([{ name: "xl/workbook.xml", data: "small fixture", declaredBytes }]);
      await expect(readWorkbookCell(bytes, "Reconciliation", "A1")).rejects.toThrow();
    }
    const corrupt = Buffer.from(await plainWorkbook());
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
