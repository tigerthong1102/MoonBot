import { sharedIssuer } from "../electron/shared-account.mjs";
import { accountOrigin } from "../electron/native-mobile-account.mjs";
import { buildCompanyRenderer } from "./build-opc-renderer.mjs";
import { personalInboxOrigin } from "../electron/startupbot-identity.mjs";

export function packageInboxOrigin() {
  const value = process.env.STARTUPBOT_INBOX_ORIGIN || "";
  if (value && !personalInboxOrigin(value)) throw new Error("STARTUPBOT_INBOX_ORIGIN must be a canonical HTTPS origin");
  return value;
}

export default async function beforePack({ packager }) {
  const origin = packageInboxOrigin();
  const issuer = sharedIssuer(process.env.STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN);
  if (issuer && origin) throw Error("Choose shared account or legacy Inbox authentication");
  if (issuer) packager.config.extraMetadata = { ...packager.config.extraMetadata, startupbotAccountOrigin: issuer };
  const mobile = process.env.STARTUPBOT_PACKAGE_MOBILE_ORIGIN;
  if (mobile) {
    if (!accountOrigin(mobile)) throw Error("Expected a trusted mobile HTTPS origin");
    packager.config.extraMetadata = { ...packager.config.extraMetadata, startupbotMobileOrigin:mobile };
  }
  const { build } = await import("esbuild");
  await build({ entryPoints: ["electron/opc-store.mjs"], outfile: "dist-electron/opc-store.mjs", platform: "node", format: "esm", external: ["./electron/native-text.cjs"], bundle: true });
  await buildCompanyRenderer();
  if (origin) packager.config.extraMetadata = { ...packager.config.extraMetadata, startupbotInboxOrigin: origin };
}
