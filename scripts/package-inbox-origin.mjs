import { desktopAccountMetadata } from "./desktop-account-metadata.mjs";
import { buildCompanyRenderer } from "./build-opc-renderer.mjs";

export function packageInboxOrigin() {
  return desktopAccountMetadata(process.env).startupbotInboxOrigin ?? "";
}

export default async function beforePack({ packager }) {
  const config = packager.config;
  config.extraMetadata = { ...config.extraMetadata, ...desktopAccountMetadata(process.env, config.extraMetadata) };
  const { build } = await import("esbuild");
  await build({ entryPoints: ["electron/opc-store.mjs"], outfile: "dist-electron/opc-store.mjs", platform: "node", format: "esm", external: ["./electron/native-text.cjs"], bundle: true });
  await buildCompanyRenderer();
}
