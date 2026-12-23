import mammoth from "mammoth";
import { read, utils } from "xlsx";
import { assertOfficeZipInflates } from "./office-limits";

self.onmessage = async ({data: file}: MessageEvent<File>) => {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    await assertOfficeZipInflates(bytes, 16 * 1024 * 1024);
    if (/\.docx$/i.test(file.name)) {
      const { value } = await mammoth.extractRawText({ arrayBuffer });
      self.postMessage(value.length <= 48000 ? value : null);
      return;
    }
    const book = read(bytes, {type:"array", dense:true, sheetRows:10001});
    let text = "", cells = 0;
    for (const name of book.SheetNames) {
      const sheet = book.Sheets[name];
      if (!sheet?.["!ref"]) continue;
      const {s,e} = utils.decode_range(sheet["!fullref"] ?? sheet["!ref"]);
      cells += (e.r - s.r + 1) * (e.c - s.c + 1);
      if (e.r >= 10000 || e.c >= 512 || cells > 100000) throw Error("size");
      const csv = utils.sheet_to_csv(sheet, {blankrows:false});
      if (csv.trim()) text += name + "\n" + csv + "\n";
      if (text.length > 48000) throw Error("size");
    }
    self.postMessage(text);
  } catch {
    self.postMessage(null);
  }
};
