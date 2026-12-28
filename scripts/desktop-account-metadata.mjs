import { accountGateway, accountIssuer } from "../electron/account-sign-in.mjs";
import { sharedIssuer } from "../electron/shared-account.mjs";
import { personalInboxOrigin } from "../electron/startupbot-identity.mjs";

const keys = ["startupbotInboxOrigin", "startupbotMobileOrigin", "startupbotAccountOrigin"];

function configured(value, metadata, key) {
  if (value && metadata[key] && value !== metadata[key]) throw Error("Conflicting " + key);
  return value || metadata[key] || undefined;
}

export function desktopAccountMetadata(env, metadata = {}) {
  const inbox = configured(env.STARTUPBOT_INBOX_ORIGIN, metadata, "startupbotInboxOrigin");
  const mobile = sharedIssuer(configured(env.STARTUPBOT_PACKAGE_MOBILE_ORIGIN, metadata, "startupbotMobileOrigin"));
  const explicit = configured(env.STARTUPBOT_PACKAGE_ACCOUNT_ORIGIN, metadata, "startupbotAccountOrigin");
  if (inbox && !personalInboxOrigin(inbox)) throw Error("STARTUPBOT_INBOX_ORIGIN must be a canonical HTTPS origin");
  if (explicit && inbox) throw Error("Choose shared account or legacy Inbox authentication");
  const issuer = sharedIssuer(explicit) ?? (!inbox && mobile === accountGateway ? accountIssuer : null);
  if (mobile === accountGateway && issuer && issuer !== accountIssuer) throw Error("Unexpected issuer for StartupBot mobile");
  return {
    ...(inbox && { startupbotInboxOrigin: inbox }),
    ...(mobile && { startupbotMobileOrigin: mobile }),
    ...(issuer && { startupbotAccountOrigin: issuer }),
  };
}

export function verifyDesktopAccountMetadata(actual, expected) {
  for (const key of keys) {
    if (actual[key] !== expected[key]) throw Error("Packaged " + key + " differs from configuration");
  }
}
