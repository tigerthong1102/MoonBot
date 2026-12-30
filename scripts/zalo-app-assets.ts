import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { transformSync } from "esbuild";
import type { Plugin } from "vite";

const resolve = createRequire(import.meta.url).resolve;
const sheetReader = { name: "sheet-reader.js", path: resolve("xlsx/dist/xlsx.full.min.js") };

// Package the same store UI and local export workers as the mobile companion.
// No remote JavaScript, extra page, or additional sign-in is loaded.
export function shopAssets() {
  const root = new URL("../apps/ai-pilot/", import.meta.url);
  const read = (name: string) => readFileSync(new URL(name, root), "utf8");
  const files = new Map<string, string | Uint8Array>();
  for (const [, name, source] of read("mobile.mjs").matchAll(/\["\/mobile\/((?:zalo-|report-|pdf-)[a-z2.-]+)",\s*\["([^"]+)"/g)) {
    files.set(name, readFileSync(source.startsWith(".") ? new URL(source, root) : resolve(source)));
  }
  files.set("clipboard-write.js", transformSync(read("../../src/lib/clipboard-write.ts"), { loader:"ts", format:"esm" }).code);
  files.set(sheetReader.name, readFileSync(sheetReader.path));
  const styles = read("mobile.html").match(/<style>(.*?)<\/style>/s)?.[1];
  if (!styles || !files.has("zalo-shop-ui.js")) throw Error("Missing Zalo panel");
  files.set("panel.css", [styles,read("zalo-app.css"),read("zalo-ui.css")].join("\n"));
  return files;
}

export function zaloAssets(): Plugin {
  return {
    name: "startupbot-zalo-assets",
    generateBundle() {
      for (const [name, source] of shopAssets()) {
        const originalFileName = name === sheetReader.name ? sheetReader.path : undefined;
        this.emitFile({ type:"asset", fileName:"zalo/"+name, source, originalFileName });
      }
    },
    configureServer(server) {
      server.middlewares.use("/zalo", (req,res,next) => {
        const file = req.url?.slice(1).split("?", 1)[0] ?? "";
        if (req.method !== "GET" || !/^[a-z2.-]+$/.test(file)) return next();
        const source = shopAssets().get(file);
        if (!source) return next();
        res.setHeader("Content-Type",file.endsWith(".woff2")?"font/woff2":file.endsWith(".css")?"text/css":file.endsWith(".txt")?"text/plain":"application/javascript");
        res.end(source);
      });
    },
  };
}
