import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");
const code = readFileSync(require.resolve("xlsx/dist/xlsx.full.min.js"), "utf8") +
  "\n" + readFileSync(new URL("./sheet-worker.js", import.meta.url), "utf8");

function compare(rows, properties = {}, column = "A", against = "C", language) {
  const sheet = XLSX.utils.aoa_to_sheet([["Actual", "Private", "Target"], ...rows]);
  Object.assign(sheet, properties);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Private ledger");
  const bytes = XLSX.write(book, { type: "array", bookType: "xlsx", cellStyles: true });
  const results = [];
  const self = { postMessage: (data) => results.push(structuredClone(data)) };
  runInNewContext(code, { self, ArrayBuffer, Uint8Array, importScripts() {} });
  self.onmessage({ data: { bytes, column, against, language } });
  assert.equal(results.length, 1);
  return results[0];
}

test("opposite discrepancies stay visible even when totals agree, exported rows trace back to source", () => {
  const rows = [[20, "unselected", 10], [-5, "=SUM(A2)", -5], [15, "hidden detail", 25]];
  const result = compare(rows);
  assert.equal(result.summary, "3 dòng · 2 dòng lệch\nTổng A = 30 · Tổng C = 30\nChênh lệch C − A = 0\nTổng độ lệch tuyệt đối = 20 · Lệch lớn nhất = 10");
  assert.equal(result.summary.includes("unselected"), false);
  const saved = XLSX.read(result.report, { type: "array", cellFormula: true });
  assert.deepEqual(saved.SheetNames, ["Tổng hợp", "Dòng lệch"]);
  const diff = XLSX.utils.sheet_to_json(saved.Sheets["Dòng lệch"], { header: 1 });
  assert.deepEqual(diff, [["Dòng gốc", "A", "C", "C − A"], [2, 20, 10, -10], [4, 15, 25, 10]]);
  const summary = XLSX.utils.sheet_to_json(saved.Sheets["Tổng hợp"], { header: 1 });
  assert.deepEqual(summary.slice(-3).map((row) => row[1]), [0, 20, 10]);
  for (const sheet of Object.values(saved.Sheets)) {
    assert.doesNotMatch(JSON.stringify(sheet), /Private|unselected|hidden detail|SUM/);
    assert.ok(Object.values(sheet).every((cell) => !cell.f));
  }
});

test("equal, signed and largest allowed columns stay exact", () => {
  assert.match(compare([[0, "", 0]]).summary, /1 dòng · 0 dòng lệch/);
  const rows = Array.from({ length: 500 }, () => [-999999999999, "", 999999999999]);
  assert.match(compare(rows).summary, /C − A = 999999999999000/);
  assert.equal(compare([...rows, rows[0]]), null);
});

test("reject ambiguous, incomplete, hidden, date, merged or calculated input on either side", () => {
  const rows = [[1, 2, 3]];
  for (const header of [{ t: "z" }, 42, "  ", { t: "s", f: '"Actual"', v: "Actual" }]) {
    for (const key of ["A1", "C1"]) {
      const cell = typeof header === "object" ? header : { t: typeof header === "string" ? "s" : "n", v: header };
      assert.equal(compare(rows, { [key]: cell }), null);
    }
  }
  assert.equal(compare(rows, { "!rows": [{ hidden: true }] }), null);
  for (const name of ["A", "XFE", "a", "", "C2"]) assert.equal(compare(rows, {}, "A", name), null);
  for (const item of [null, 1.5, new Date(), "3", { t: "n", f: "1+2", v: 3 }])
    assert.equal(compare([[1, 2, item]]), null);
  assert.equal(compare(rows, { "!cols": [{}, {}, { hidden: true }] }), null);
  assert.equal(compare(rows, { "!rows": [{}, { hidden: true }] }), null);
  assert.equal(compare(rows, { "!merges": [XLSX.utils.decode_range("B2:C2")] }), null);
});

test("the English preview and export agree without exposing other cells", () => {
  const result = compare([[20, "private", 10], [15, "private", 25]], {}, "A", "C", "en");
  assert.match(result.summary, /Rows: 2 · Mismatches: 2/);
  assert.match(result.summary, /Total absolute difference = 20/);
  const saved = XLSX.read(result.report, { type: "array" });
  assert.deepEqual(saved.SheetNames, ["Summary", "Mismatches"]);
  assert.doesNotMatch(JSON.stringify(saved.Sheets), /private/i);
  assert.equal(saved.Sheets.Summary.B6.v, 20);
});
