// Workbook cells and labels are untrusted. Export only new numeric rows and fixed labels.
importScripts("./sheet-reader.js");

function readColumn(sheet, bounds, name) {
  if (!/^[A-Z]{1,3}$/.test(name)) throw Error();
  const header = sheet[name + "1"];
  if (sheet["!rows"]?.[0]?.hidden || header?.t !== "s" || !header.v.trim() || header.f != null || header.F != null)
    throw Error();
  const c = XLSX.utils.decode_col(name);
  if (c > 16383 || c < bounds.s.c || c > bounds.e.c || sheet["!cols"]?.[c]?.hidden) throw Error();
  if (sheet["!merges"]?.some((m) => m.s.c <= c && c <= m.e.c && m.e.r >= 1)) throw Error();
  const values = [];
  for (let r = 1; r <= bounds.e.r; r++) {
    const cell = sheet[name + (r + 1)];
    if (
      sheet["!rows"]?.[r]?.hidden ||
      !cell ||
      cell.f != null ||
      cell.F != null ||
      cell.t !== "n" ||
      !Number.isSafeInteger(cell.v) ||
      Math.abs(cell.v) >= 1e12
    )
      throw Error();
    values.push(cell.v);
  }
  return values;
}

function compare(left, right, column, against) {
  const label = against + " − " + column;
  const rows = [["Dòng gốc", column, against, label]];
  let a = 0, b = 0, absolute = 0, largest = 0;
  for (const [i, value] of left.entries()) {
    const delta = right[i] - value;
    a += value;
    b += right[i];
    absolute += Math.abs(delta);
    largest = Math.max(largest, Math.abs(delta));
    if (delta) rows.push([i + 2, value, right[i], delta]);
  }
  const metrics = [
    ["Số dòng", left.length],
    ["Số dòng lệch", rows.length - 1],
    ["Tổng " + column, a],
    ["Tổng " + against, b],
    ["Chênh lệch " + label, b - a],
    ["Tổng độ lệch tuyệt đối", absolute],
    ["Lệch lớn nhất", largest],
  ];
  const summary = [
    left.length + " dòng · " + (rows.length - 1) + " dòng lệch",
    "Tổng " + column + " = " + a + " · Tổng " + against + " = " + b,
    "Chênh lệch " + label + " = " + (b - a),
    "Tổng độ lệch tuyệt đối = " + absolute + " · Lệch lớn nhất = " + largest,
  ].join("\n");
  const result = XLSX.utils.book_new();
  for (const [name, data, widths] of [
    ["Tổng hợp", metrics, [32, 22]],
    ["Dòng lệch", rows, [14, 19, 19, 20]],
  ]) {
    const page = XLSX.utils.aoa_to_sheet(data);
    page["!cols"] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(result, page, name);
  }
  return { summary, report: XLSX.write(result, { type: "array", bookType: "xlsx" }) };
}

self.onmessage = ({ data: { bytes, column, against, analyze } }) => {
  try {
    if (bytes.byteLength > 2000000 || new DataView(bytes).getUint32(0) !== 0x504b0304) throw Error();
    const book = XLSX.read(bytes, {
      type: "array",
      sheets: 0,
      cellFormula: true,
      cellHTML: false,
      cellDates: true,
      cellStyles: true,
    });
    const sheet = book.Sheets[book.SheetNames[0]];
    const bounds = XLSX.utils.decode_range(sheet["!ref"]);
    if (bounds.e.r < 1 || bounds.e.r > 500 || bounds.s.r !== 0 || book.Workbook?.Sheets?.[0]?.Hidden)
      throw Error();
    const left = readColumn(sheet, bounds, column);
    if (against === undefined) return self.postMessage(left.join("\n"));
    if (column === against) throw Error();
    const right = readColumn(sheet, bounds, against);
    const result = compare(left, right, column, against);
    if (analyze) result.deltas = left.map((value, i) => right[i] - value);
    self.postMessage(result, [result.report]);
  } catch {
    self.postMessage(null);
  }
};
