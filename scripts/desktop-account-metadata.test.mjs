import { expect, it } from "vitest";
import { accountGateway, accountIssuer } from "../electron/account-sign-in.mjs";
import { desktopAccountMetadata, verifyDesktopAccountMetadata } from "./desktop-account-metadata.mjs";

const mobile = { startupbotMobileOrigin: accountGateway };
const paired = { ...mobile, startupbotAccountOrigin: accountIssuer };
const legacy = { startupbotInboxOrigin: "https://inbox.example.test" };

it("pairs the shipped mobile-only configuration with the same pinned sign-in service as native chat", () => {
  expect(desktopAccountMetadata({}, mobile)).toEqual(paired);
  expect(desktopAccountMetadata({ STARTUPBOT_PACKAGE_MOBILE_ORIGIN: accountGateway })).toEqual(paired);
  expect(desktopAccountMetadata({}, paired)).toEqual(paired);
  expect(() => verifyDesktopAccountMetadata(mobile, paired)).toThrow(/startupbotAccountOrigin/);
  expect(() => verifyDesktopAccountMetadata(paired, paired)).not.toThrow();
});

it("keeps explicit Inbox builds and offline packages separate", () => {
  expect(desktopAccountMetadata({}, { ...legacy, ...mobile })).toEqual({ ...legacy, ...mobile });
  expect(desktopAccountMetadata({ STARTUPBOT_INBOX_ORIGIN: legacy.startupbotInboxOrigin })).toEqual(legacy);
  expect(desktopAccountMetadata({})).toEqual({});
  expect(() => desktopAccountMetadata({}, { ...paired, ...legacy })).toThrow();
  expect(() => verifyDesktopAccountMetadata(paired, {})).toThrow();
});

it("never guesses an issuer for a custom gateway and rejects conflicting or malformed origins", () => {
  const custom = { startupbotMobileOrigin: accountGateway + ".example.test" };
  const staging = { ...custom, startupbotAccountOrigin: "https://staging.example.test" };
  expect(desktopAccountMetadata({}, custom)).toEqual(custom);
  expect(desktopAccountMetadata({}, staging)).toEqual(staging);
  expect(() => desktopAccountMetadata({ STARTUPBOT_PACKAGE_MOBILE_ORIGIN: accountGateway }, custom)).toThrow();
  expect(() => desktopAccountMetadata({}, { ...mobile, startupbotAccountOrigin: staging.startupbotAccountOrigin })).toThrow();
  for (const origin of ["http://example.test", accountGateway + "/", accountGateway + "/login", "https://openmausbot.com"]) {
    expect(() => desktopAccountMetadata({}, { startupbotMobileOrigin: origin })).toThrow();
    expect(() => desktopAccountMetadata({}, { startupbotAccountOrigin: origin })).toThrow();
  }
});
