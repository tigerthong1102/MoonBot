import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx");
const browser = readFileSync(require.resolve("xlsx/dist/xlsx.full.min.js"), "utf8");
const worker = readFileSync(new URL("./sheet-worker.js", import.meta.url), "utf8");

function readColumn(properties, hidden = 0) {
  const sheet = XLSX.utils.aoa_to_sheet([["Amount"], [10], [999], [20]]);
  Object.assign(sheet, properties);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Review");
  book.Workbook = { Sheets: [{ Hidden: hidden }] };
  const bytes = XLSX.write(book, { type: "array", bookType: "xlsx", cellStyles: true });
  const answers = [];
  const self = { postMessage: (value) => answers.push(value) };
  runInNewContext(browser + "\n" + worker, { self, ArrayBuffer, Uint8Array, importScripts() {} });
  self.onmessage({ data: { bytes, column: "A" } });
  assert.equal(answers.length, 1);
  return answers[0];
}

test("the browser reader returns visible numbers and rejects hidden worksheet data before preview", () => {
  assert.equal(readColumn({}), "10\n999\n20");
  assert.equal(readColumn({ "!rows": [{}, {}, { hidden: true }] }), null);
  assert.equal(readColumn({ "!cols": [{ hidden: true }] }), null);
  assert.equal(readColumn({}, 1), null);
});
