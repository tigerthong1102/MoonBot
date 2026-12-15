import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export async function buildCompanyStyles(ui) {
  const html = await readFile(join(ui,"index.html"),"utf8").catch(error=>{
    if (error.code!=="ENOENT") throw error;
  });
  if (html === undefined) return;
  const entry = html.match(/<link[^>]+rel="stylesheet"[^>]+href="\/assets\/([\w.-]+\.css)"/);
  if (!entry) throw new Error("Missing desktop styles");
  const dir=join(ui,"assets");
  const css=await readFile(join(dir,entry[1]),"utf8");
  // Vite's root-relative font URLs resolve outside the app on file: pages.
  const offline=css.replace(/url\((["']?)\/assets\/([\w.-]+\.woff2?)\1\)/gu,"url($1./$2$1)");
  await writeFile(join(dir,"opc-offline.css"),offline);
}

export async function buildCompanyRenderer() {
  await buildCompanyStyles(fileURLToPath(new URL("../dist/", import.meta.url)));
  const { build } = await import("esbuild");
  await build({
    absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
    entryPoints: ["electron/opc-renderer.js"],
    outfile: "dist-electron/opc-renderer.js",
    alias: { "@": "./src" },
    define: { "process.env.NODE_ENV": '"production"' },
    platform: "browser", format: "esm", jsx: "automatic", bundle: true, minify: true,
  });
}
