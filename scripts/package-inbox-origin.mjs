import { personalInboxOrigin } from "../electron/startupbot-identity.mjs";

export function packageInboxOrigin() {
  const value = process.env.STARTUPBOT_INBOX_ORIGIN || "";
  if (value && !personalInboxOrigin(value)) throw new Error("STARTUPBOT_INBOX_ORIGIN must be a canonical HTTPS origin");
  return value;
}

export default function beforePack({ packager }) {
  const origin = packageInboxOrigin();
  if (origin) packager.config.extraMetadata = { ...packager.config.extraMetadata, startupbotInboxOrigin: origin };
}
