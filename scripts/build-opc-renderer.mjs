import { fileURLToPath } from "node:url";

export async function buildCompanyRenderer() {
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
