import { createHash } from "node:crypto";
import { posix } from "node:path";
import { SaxesParser, type SaxesTagNS } from "saxes";
import { validatedWorkbookSources } from "./reconciliation-workbook.ts";

const unsafeDisplay = /[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\ufffd]|_x[0-9a-f]{4}_/iu;
const spreadsheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const fail = (): never => { throw new Error("Unable to read the selected value-only worksheet cell."); };
const attr = (node: SaxesTagNS, key: string) => node.attributes[key]?.value;
const isFalse = (value: string | undefined) => value === undefined || value === "0" || value === "false";

// Parse the same validated bytes. Keep the path so a stray <v> or a nested
// worksheet element cannot supply the value of an unrelated cell.
function visit(xml: string, enter: (node: SaxesTagNS, path: string) => void,
               value?: (text: string, path: string) => void) {
  const parser = new SaxesParser({ xmlns: true });
  const stack: string[] = [];
  parser.on("opentag", node => { stack.push(node.local); enter(node, stack.join("/")); });
  parser.on("closetag", () => { stack.pop(); });
  const text = (s: string) => value?.(s, stack.join("/"));
  parser.on("text", text);
  parser.on("cdata", text);
  parser.write(xml).close();
}

function worksheet(parts: Map<string, string>, sheet: string) {
  let id: string | undefined;
  const seen = new Set<string>();
  const sheetIds = new Set<number>();
  visit(parts.get("xl/workbook.xml")!, (node, path) => {
    if (node.local === "workbookView" && attr(node, "visibility") && attr(node, "visibility") !== "visible") fail();
    if (node.local !== "sheet") return;
    const name = attr(node, "name") ?? fail();
    const sheetId = attr(node, "sheetId") ?? fail();
    if (!/^[1-9][0-9]{0,9}$/.test(sheetId) || Number(sheetId) > 0xffffffff || sheetIds.has(Number(sheetId))) fail();
    sheetIds.add(Number(sheetId));
    if (path !== "workbook/sheets/sheet" || !name || name.length > 31 || unsafeDisplay.test(name) || seen.has(name.toUpperCase())) fail();
    seen.add(name.toUpperCase());
    if (name !== sheet) return;
    if (attr(node, "state") && attr(node, "state") !== "visible") fail();
    id = Object.values(node.attributes).find(a => a.uri === relationships && a.local === "id")?.value;
  });
  if (!id) fail();
  let file: string | undefined;
  const targets = new Set<string>();
  visit(parts.get("xl/_rels/workbook.xml.rels")!, (node, path) => {
    if (attr(node, "Type") !== relationships + "/worksheet") return;
    const target = posix.resolve("/xl", attr(node, "Target")!).slice(1);
    if (path !== "Relationships/Relationship" || targets.has(target)) fail();
    targets.add(target);
    if (attr(node, "Id") === id) file = target;
  });
  return parts.get(file ?? "") ?? fail();
}

function rowOf(ref: string) {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(ref);
  if (!match || (match[1]!.length === 3 && match[1]! > "XFD") || Number(match[2]) > 1048576) return fail();
  return match[2]!;
}

function readCell(xml: string, address: string) {
  const targetRow = rowOf(address);
  const rowPath = "worksheet/sheetData/row", cellPath = rowPath + "/c";
  let row: string | undefined, active = false, count = 0, text = "", kind: "text" | "number" | undefined;
  let expectedPath = "", leafCount = 0, sheets = 0;
  const seenRows = new Set<string>(), seenCells = new Set<string>();
  visit(xml, (node, path) => {
    if (node.uri !== spreadsheet) fail();
    if (node.local === "sheetData" && (path !== "worksheet/sheetData" || ++sheets !== 1)) fail();
    if (["mergeCell", "autoFilter", "col"].includes(node.local)) fail();
    if (node.local === "sheetView" && ![undefined, "1", "true"].includes(attr(node, "showZeros"))) fail();
    if (node.local === "sheetFormatPr") {
      if (!isFalse(attr(node, "zeroHeight"))) fail();
      for (const key of ["defaultRowHeight", "defaultColWidth", "baseColWidth"]) {
        const size = attr(node, key);
        if (size !== undefined && !(Number(size) > 0 && Number.isFinite(Number(size)))) fail();
      }
    }
    if (node.local === "row") {
      row = attr(node, "r") ?? fail();
      if (path !== rowPath || !row || seenRows.has(row)) fail();
      seenRows.add(row);
      if (row === targetRow && (!isFalse(attr(node,"hidden")) || attr(node,"s") || Number(attr(node,"ht")) === 0)) fail();
    }
    if (node.local === "c") {
      const ref = attr(node, "r") ?? fail();
      if (path !== cellPath || rowOf(ref) !== row || seenCells.has(ref)) fail();
      seenCells.add(ref);
      active = ref === address;
      if (!active) return;
      if (++count > 1 || attr(node,"s") !== undefined) fail();
      const type = attr(node,"t");
      if (type === "inlineStr") kind = "text";
      else if (type === "n" || type === undefined) kind = "number";
      else fail();
      expectedPath = kind === "text" ? cellPath + "/is/t" : cellPath + "/v";
    } else if (active && path.startsWith(cellPath + "/")) {
      if (path === expectedPath) { if (++leafCount !== 1) fail(); }
      else if (!(kind === "text" && path === cellPath + "/is")) fail();
    }
  }, (chunk, path) => {
    if (active && path === expectedPath) {
      text += chunk;
      if (Buffer.byteLength(text) > 2048) fail();
    } else if (active && path.startsWith(cellPath) && chunk.trim()) fail();
  });
  if (!kind || count !== 1 || leafCount !== 1 || !text.length || unsafeDisplay.test(text)) return fail();
  if (kind === "number" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(text)) fail();
  return { kind, value: text };
}

export function extractWorkbookCell(bytes: Buffer, sheet: string, address: string) {
  if (!sheet || sheet.length > 31 || unsafeDisplay.test(sheet)) fail();
  rowOf(address);
  const parts = validatedWorkbookSources(bytes);
  // Even a cell without an explicit style inherits the workbook’s default XF.
  // The extraction profile only handles workbooks with no styles part.
  if (parts.has("xl/styles.xml")) fail();
  const cell = readCell(worksheet(parts, sheet), address);
  return { workbookSha256: createHash("sha256").update(bytes).digest("hex"), sheet, address, ...cell };
}
