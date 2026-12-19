// Modified for StartupBot.
// PDF.js asks for a character map by name (for Japanese, Chinese and Korean text) and for a standard font by
// file name (for PDFs that use the 14 base fonts without embedding them). Both ship inside pdfjs-dist; the build emits
// each as its own asset, so the viewer reads them from the app and never from the network.
import { serverFetch } from "./relay-server";

const cMaps = import.meta.glob<string>("/node_modules/pdfjs-dist/cmaps/*.bcmap", { eager: true, query: "?url&no-inline", import: "default" });
const standardFonts = import.meta.glob<string>("/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}", { eager: true, query: "?url&no-inline", import: "default" });
const codecs = import.meta.glob<string>("/node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm", { eager: true, query: "?url&no-inline", import: "default" });
// The character maps (Adobe, BSD), Foxit fonts (BSD) and Liberation fonts (OFL) ask that their notices travel with them.
const licenses = import.meta.glob<string>(["/node_modules/pdfjs-dist/cmaps/LICENSE", "/node_modules/pdfjs-dist/standard_fonts/LICENSE_*", "/node_modules/pdfjs-dist/wasm/LICENSE_{JBIG2,OPENJPEG,PDFJS_JBIG2,PDFJS_OPENJPEG}"], { eager: true, query: "?url&no-inline", import: "default" });

function byFileName(files: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(files).map(([path, url]) => [path.slice(path.lastIndexOf("/") + 1), url]));
}

const cMapUrls = byFileName(cMaps);
const standardFontUrls = byFileName(standardFonts);

async function readBundled(urls: Map<string, string>, name: string): Promise<Uint8Array> {
  const url = urls.get(name);
  if (!url) throw new Error(`pdf.js asked for a file the app does not ship: ${name}`);
  const response = await serverFetch(url);
  if (!response.ok) throw new Error(`Could not read ${name}: ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

const filesByKind = { cMapUrl: cMapUrls, standardFontDataUrl: standardFontUrls, wasmUrl: byFileName(codecs) };

export class BundledPdfData {
  fetch = async ({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> => {
    if (!Object.hasOwn(filesByKind, kind)) throw new Error(`Unsupported PDF.js asset kind: ${kind}`);
    return readBundled(filesByKind[kind as keyof typeof filesByKind], filename);
  };
}

export const bundledPdfAssetCounts = { cMaps: cMapUrls.size, standardFonts: standardFontUrls.size, codecs: filesByKind.wasmUrl.size, licenses: Object.keys(licenses).length };
