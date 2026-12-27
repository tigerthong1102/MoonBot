/* PDFium executes in a dedicated WebKit worker with a 128 MiB WASM maximum. */
var Module = {
  locateFile: name => 'startupbotpdf://bundle/' + name,
  onRuntimeInitialized: () => { Module._FPDF_InitLibrary(); postMessage({ ready: true }); },
  onAbort: () => { postMessage({ error: 'limit' }); },
};

async function startPDFium() {
  // A streaming compile failure in the bundled loader otherwise fetches the same WASM again.
  const response = await fetch('startupbotpdf://bundle/pdfium.wasm', { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error('PDF engine unavailable');
  Module.wasmBinary = await response.arrayBuffer();
  if (!Module.wasmBinary.byteLength) throw new Error('Empty PDF engine');
  importScripts('pdfium.js');
}

startPDFium().catch(() => postMessage({ error: 'invalid' }));

self.onmessage = ({ data }) => {
  let source = 0, doc = 0, page = 0, textPage = 0, bitmap = 0, colors = 0, reference = 0, scratch = 0;
  try {
    const bytes = Uint8Array.from(atob(data.pdf), c => c.charCodeAt(0));
    if (!bytes.length || bytes.length > 4 * 1024 * 1024) throw 'limit';
    source = Module._malloc(bytes.length);
    if (!source) throw 'limit';
    Module.HEAPU8.set(bytes, source);
    doc = Module._FPDF_LoadMemDocument(source, bytes.length, 0);
    if (!doc || Module._FPDF_GetSecurityHandlerRevision(doc) !== -1) throw 'invalid';
    const count = Module._FPDF_GetPageCount(doc);
    if (count < 1) throw 'invalid';
    if (count > 50) throw 'limit';
    if (data.page === null) { postMessage({ count }); return; }
    if (!Number.isInteger(data.page) || data.page < 0 || data.page >= count) throw 'invalid';
    page = Module._FPDF_LoadPage(doc, data.page);
    if (!page) throw 'invalid';
    const width = Module._FPDF_GetPageWidthF(page), height = Module._FPDF_GetPageHeightF(page);
    if (!(width >= 1 && width <= 4096 && height >= 1 && height <= 4096)) throw 'limit';
    if (Module._FPDFPage_GetAnnotCount(page) !== 0) throw 'unsupportedPage';
    const objects = Module._FPDFPage_CountObjects(page);
    if (objects < 1 || objects > 10000) throw 'unsupportedPage';
    colors = Module._malloc(16);
    if (!colors) throw 'limit';
    for (let i = 0; i < objects; i++) {
      const object = Module._FPDFPage_GetObject(page, i);
      if (!object || Module._FPDFPageObj_GetType(object) !== 1 || Module._FPDFTextObj_GetTextRenderMode(object) !== 0 || Module._FPDFPageObj_HasTransparency(object)) throw 'unsupportedPage';
      // PDFium's Type 3 font implementation has no underlying font byte
      // stream. Reject it: its glyph programs can paint images unrelated to
      // the Unicode text. The pinned engine's regular and fallback fonts
      // expose their actual font data through this API.
      const font = Module._FPDFTextObj_GetFont(object);
      Module.HEAPU32[colors >> 2] = 0;
      if (!font || !Module._FPDFFont_GetFontData(font, 0, 0, colors) || !Module.HEAPU32[colors >> 2]) throw 'unsupportedPage';
      const clip = Module._FPDFPageObj_GetClipPath(object);
      if (clip && Module._FPDFClipPath_CountPaths(clip) > 0) throw 'unsupportedPage';
      if (!Module._FPDFPageObj_GetFillColor(object, colors, colors+4, colors+8, colors+12) || Module.HEAPU32[(colors+12)>>2] !== 255) throw 'unsupportedPage';
      // The preview has a white background. Reject low-contrast text that may
      // be extracted but overlooked even when reconstruction pixels match.
      const linear = [0, 4, 8].map(offset => {
        const c = Module.HEAPU32[(colors + offset) >> 2] / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
      if (1.05 / (luminance + 0.05) < 4.5) throw 'unsupportedPage';
    }
    textPage = Module._FPDFText_LoadPage(page);
    if (!textPage) throw 'unsupportedPage';
    const chars = Module._FPDFText_CountChars(textPage);
    if (chars < 1 || chars > 8192) throw 'limit';
    let text = '';
    for (let i = 0; i < chars; i++) {
      const c = Module._FPDFText_GetUnicode(textPage, i);
      if (!c || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff) || c === 0xfffd || Module._FPDFText_HasUnicodeMapError(textPage, i)) throw 'unsupportedPage';
      if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || (c >= 0x7f && c <= 0x9f)) throw 'unsupportedPage';
      text += String.fromCodePoint(c);
    }
    if (!text.trim()) throw 'unsupportedPage';
    if (new TextEncoder().encode(text).length > 8192) throw 'limit';
    const maxScale = 3072 / Math.max(width, height);
    const scale = maxScale < 1 ? maxScale : Math.min(4, Math.floor(maxScale));
    const w = Math.max(1, Math.floor(width * scale)), h = Math.max(1, Math.floor(height * scale));
    const pixelsPerPoint = Math.min(w / width, h / height);
    bitmap = Module._FPDFBitmap_Create(w, h, 1);
    if (!bitmap) throw 'limit';
    Module._FPDFBitmap_FillRect(bitmap, 0, 0, w, h, 0xffffffff);
    Module._FPDF_RenderPageBitmap(bitmap, page, 0, 0, w, h, 0, 0);
    const ptr = Module._FPDFBitmap_GetBuffer(bitmap), stride = Module._FPDFBitmap_GetStride(bitmap);
    if (!ptr || ptr % 4 || stride % 4 || stride < w * 4 || ptr + stride * h > Module.HEAPU8.length) throw 'invalid';
    const original = Module.HEAPU8.slice(ptr, ptr + stride * h);

    // Reconstruct the visible characters with default graphics state and
    // compare the pixels. PDFium's object API exposes transparency and blend
    // modes but not PDF transfer functions, which can make extracted text
    // invisible. A mismatch fails closed instead of importing hidden text.
    scratch = Module._malloc(128);
    if (!scratch) throw 'limit';
    // The effective bounding box resolves inherited and absent CropBox values.
    if (!Module._FPDF_GetPageBoundingBox(page, scratch)) throw 'unsupportedPage';
    const box = Array.from(Module.HEAPF32.subarray(scratch >> 2, (scratch >> 2) + 4));
    const media = [box[0], box[3], box[2], box[1]];
    const glyphs = [];
    const rotation = Module._FPDFPage_GetRotation(page);
    if (!media.every(Number.isFinite) || ![0,1,2,3].includes(rotation)) throw 'unsupportedPage';
    reference = Module._FPDFPage_New(doc, count, media[2] - media[0], media[3] - media[1]);
    if (!reference) throw 'limit';
    Module._FPDFPage_SetMediaBox(reference, ...media);
    Module._FPDFPage_SetCropBox(reference, ...media);
    Module._FPDFPage_SetRotation(reference, rotation);
    for (let i = 0; i < chars; i++) {
      const code = Module._FPDFText_GetUnicode(textPage, i);
      if (Module._FPDFText_IsGenerated(textPage, i) === 1) continue;
      // Do not import non-whitespace glyphs clipped by the page boundary:
      // they could otherwise be in the extracted text but absent in preview.
      if (!/\s/u.test(String.fromCodePoint(code))) {
        if (!Module._FPDFText_GetCharBox(textPage, i, scratch + 64, scratch + 72, scratch + 80, scratch + 88)) throw 'unsupportedPage';
        const [left, right, bottom, top] = [64, 72, 80, 88].map(offset => Module.HEAPF64[(scratch + offset) >> 3]);
        if (![left, right, bottom, top].every(Number.isFinite) || left >= right || bottom >= top ||
            Math.min(right - left, top - bottom) * pixelsPerPoint < 1 ||
            Math.max(right - left, top - bottom) * pixelsPerPoint < 2 ||
            left < media[0] - 0.01 || right > media[2] + 0.01 || bottom < media[1] - 0.01 || top > media[3] + 0.01) throw 'unsupportedPage';
        glyphs.push({left, right, bottom, top});
      }
      const object = Module._FPDFText_GetTextObject(textPage, i);
      if (!object || !Module._FPDFTextObj_GetFontSize(object, scratch) ||
          !Module._FPDFPageObj_GetMatrix(object, scratch + 4) ||
          !Module._FPDFText_GetCharOrigin(textPage, i, scratch + 48, scratch + 56)) throw 'unsupportedPage';
      const size = Module.HEAPF32[scratch >> 2];
      // Raster zoom cannot recover an instruction rendered into a few pixels.
      // Use the smaller singular value of the text matrix so rotation, shear
      // and anisotropic scaling cannot disguise a sub-resolution font.
      const [a, b, c, d] = [4, 8, 12, 16].map(offset => Module.HEAPF32[(scratch + offset) >> 2]);
      const largest = (Math.hypot(a + d, b - c) + Math.hypot(a - d, b + c)) / 2;
      const emPixels = size * pixelsPerPoint * Math.abs(a * d - b * c) / largest;
      if (!/\s/u.test(String.fromCodePoint(code)) && (!Number.isFinite(emPixels) || emPixels < 12)) throw 'unsupportedPage';
      Module.HEAPF32[(scratch + 20) >> 2] = Module.HEAPF64[(scratch + 48) >> 3];
      Module.HEAPF32[(scratch + 24) >> 2] = Module.HEAPF64[(scratch + 56) >> 3];
      const char = String.fromCodePoint(code);
      const textBuffer = Module._malloc((char.length + 1) * 2);
      if (!textBuffer) throw 'limit';
      for (let j = 0; j < char.length; j++) Module.HEAPU16[(textBuffer >> 1) + j] = char.charCodeAt(j);
      Module.HEAPU16[(textBuffer >> 1) + char.length] = 0;
      const copy = Module._FPDFPageObj_CreateTextObj(doc, Module._FPDFTextObj_GetFont(object), size);
      const set = copy && Module._FPDFText_SetText(copy, textBuffer) && Module._FPDFPageObj_SetMatrix(copy, scratch + 4);
      Module._free(textBuffer);
      if (!set) { if (copy) Module._FPDFPageObj_Destroy(copy); throw 'unsupportedPage'; }
      if (!Module._FPDFPageObj_GetFillColor(object, scratch+28, scratch+32, scratch+36, scratch+40)) {
        Module._FPDFPageObj_Destroy(copy); throw 'unsupportedPage';
      }
      const rgba = [28,32,36,40].map(offset => Module.HEAPU32[(scratch + offset) >> 2]);
      if (!Module._FPDFPageObj_SetFillColor(copy, ...rgba)) { Module._FPDFPageObj_Destroy(copy); throw 'unsupportedPage'; }
      Module._FPDFPage_InsertObject(reference, copy);
    }
    // Reconstructing the same paint order would also reproduce occlusion.
    // Reject intersecting ink bounds, including overlaps within one text run.
    glyphs.sort((a, b) => a.left - b.left);
    for (let i = 0; i < glyphs.length; i++) {
      const a = glyphs[i];
      for (let j = i + 1; j < glyphs.length && glyphs[j].left < a.right; j++) {
        const b = glyphs[j];
        if (a.bottom < b.top && b.bottom < a.top) throw 'unsupportedPage';
      }
    }
    Module._FPDFBitmap_FillRect(bitmap, 0, 0, w, h, 0xffffffff);
    Module._FPDF_RenderPageBitmap(bitmap, reference, 0, 0, w, h, 0, 0);
    const expected = new Uint32Array(original.buffer);
    const rendered = new Uint32Array(Module.HEAPU8.buffer, ptr, expected.length);
    for (let i = 0; i < expected.length; i++) {
      if (expected[i] !== rendered[i]) throw 'unsupportedPage';
    }
    if (stride !== w * 4) {
      for (let y = 1; y < h; y++) original.copyWithin(y * w * 4, y * stride, y * stride + w * 4);
    }
    const bgra = original.subarray(0, w * h * 4);
    postMessage({ count, text, width: w, height: h, bgra }, [bgra.buffer]);
  } catch (error) {
    postMessage({ error: ['invalid', 'limit', 'unsupportedPage'].includes(error) ? error : 'invalid' });
  } finally {
    if (colors) Module._free(colors);
    if (scratch) Module._free(scratch);
    if (bitmap) Module._FPDFBitmap_Destroy(bitmap);
    if (textPage) Module._FPDFText_ClosePage(textPage);
    if (reference) Module._FPDF_ClosePage(reference);
    if (page) Module._FPDF_ClosePage(page);
    if (doc) Module._FPDF_CloseDocument(doc);
    if (source) Module._free(source);
  }
};
