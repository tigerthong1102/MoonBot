// Read only the selected column in an isolated worker. Never evaluate workbook formulas.
importScripts("./sheet-reader.js");
self.onmessage = ({ data: { bytes, column } }) => {
  try {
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
    if (bounds.e.r > 500 || bounds.s.r !== 0 || book.Workbook?.Sheets?.[0]?.Hidden) throw Error();
    if (sheet["!cols"]?.[XLSX.utils.decode_col(column)]?.hidden) throw Error();
    const values = [];
    for (let r = 1; r <= bounds.e.r; r++) {
      const cell = sheet[column + (r + 1)];
      if (
        sheet["!rows"]?.[r]?.hidden ||
        !cell ||
        cell.f ||
        cell.F ||
        cell.t !== "n" ||
        !Number.isSafeInteger(cell.v) ||
        Math.abs(cell.v) >= 1e12
      )
        throw Error();
      values.push(cell.v);
    }
    if (!values.length) throw Error();
    self.postMessage(values.join("\n"));
  } catch {
    self.postMessage(null);
  }
};
