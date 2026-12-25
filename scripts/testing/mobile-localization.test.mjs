// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, expect, it } from "vitest";
import { mobileCatalog, preferredMobileLanguage, renderMobilePage, sharedKeys } from "../../apps/ai-pilot/mobile-catalog.mjs";
import html from "../../apps/ai-pilot/mobile.html?raw";
import inbox from "../../cloudflare/control-plane/inbox/public/index.html?raw";
import { catalogDirection, catalogLanguage, localizeCodeField } from "../../cloudflare/control-plane/inbox/public/catalog-i18n.js";
import registry from "../../shared/localization/registry.json" with { type: "json" };

afterEach(() => { document.body.replaceChildren(); });

function parseOffline(template) {
  return new DOMParser().parseFromString(template.replace(/<link\b[^>]*>|<script\b[^>]*>[\s\S]*?<\/script>/gi, ""), "text/html");
}

it("resolves every enabled language and alias consistently in Inbox and mobile sign-in", () => {
  const enabled = registry.filter(row => row.shipping);
  const packs = Object.fromEntries(enabled.map(row => [row.id, row.native]));
  for (const row of enabled) {
    for (const tag of [row.id, row.tag, ...row.aliases]) {
      expect(catalogLanguage(tag, packs), tag).toBe(row.id);
      expect(mobileCatalog(tag).locale, tag).toBe(row.id);
    }
  }
  expect(mobileCatalog(preferredMobileLanguage("in-ID,fr;q=0.8")).locale).toBe("id");
  expect(catalogLanguage("in_ID", packs)).toBe("id");
  expect(catalogLanguage("in", { en: "English" })).toBe("en");
});

it("uses the registered reading direction on initial render", () => {
  for (const row of registry) {
    expect(catalogDirection(row.tag), row.tag).toBe(row.dir);
    if (!row.shipping) continue;
    const page = renderMobilePage(html, mobileCatalog(row.tag));
    const doc = parseOffline(page);
    expect(doc.documentElement.dir || "ltr", row.tag).toBe(row.dir);
    for (const key of ["email", "deviceCode", "otp", "deletionOtp"]) {
      expect(doc.getElementById(key).dir, row.tag + " " + key).toBe("ltr");
    }
    expect(doc.getElementById("prompt").dir).toBe("auto");
  }
});

it.each([
  ["inbox", inbox, 'input[name="otp"]'],
  ["sign-in", html, "#otp"],
  ["deletion", html, "#deletionOtp"],
])("normalizes decimal keyboards only in the intended field (%s)", (_, template, selector) => {
  const doc = parseOffline(template);
  const input = doc.querySelector(selector);
  document.body.append(input);
  localizeCodeField(input);
  function enter(value, isComposing = false) {
    input.value = value;
    input.dispatchEvent(new InputEvent("input", { isComposing }));
    return input.value;
  }
  expect(enter("۱۲۳٤٥६７８")).toBe("12345678");
  expect(enter("๐๑๒๓๔๕๖๗")).toBe("01234567");
  expect(enter("𝟘𝟙𝟚𝟛𝟜𝟝𝟞𝟟")).toBe("01234567");
  expect(enter("۱۲۳", true)).toBe("۱۲۳");
  input.dispatchEvent(new Event("compositionend"));
  expect(input.value).toBe("123");
  expect(enter("۱۲—۳۴۵۶۷۸")).toBe("12—345678");
  expect(enter("۱۲۳۴۵۶۷۸۹")).toBe("123456789");
  expect(input.pattern).toBe("[0-9]{8}");
  expect(input.dir).toBe("ltr");
});

it("ships complete sign-in, onboarding, permissions, paired-device, Cloud plan, chat and Inbox catalogs in every enabled language", () => {
  const readPack = id => JSON.parse(readFileSync(new URL("../../src/locales/" + id + ".json", import.meta.url), "utf8"));
  const english = readPack("en");
  const keys = Object.keys(english).filter(key => /^(common|accounts|permissions|approvalMode|onboarding|signIn|cloudAdd|cloudBuy|cloudAccount|cloudTrial|cloudCancel|cloudCredit|cloudIntro|cloudOffer|cloudPopup|cloudHowTo|pro|whatsNew|cloudNotice|cloudPhone|cloudPower|cloudWork|cloudSignIn|cloudIntent|cloudSetup|cloudWelcome|cloudHome|usageMeter|devicesPage|connectionDetail|devices\.share|remote\.serverPairing|pairing|phone\.code|mobileChat|personalInbox|remote\.devices|native\.accountChat|native\.lendTray|native\.screen|native\.dialog\.share)\./.test(key));
  keys.push(...Object.keys(english).filter(key => /^(engines\.trialCredit|teamMove\.blocked)/.test(key)),
    "computer.windows.start", "computer.windows.blocked", "settings.plan.cloudReadyLine", "mcp.turnOn");
  keys.push("native.menu.addCloud", "native.switcher.addCloudSub", "native.cloud.ready.body", "files.title",
    "routines.scheduleNote.addCloud", "routines.scheduleNote.openCloud", "routines.scheduleNote.cloud",
    "botSettings.simple.routines", "routines.title", "sidebar.nav.routines", "devicesPage.add.server", "rail.add", "settings.title", "settings.page.devices", "devicesPage.add");
  keys.push("devicesPage.addFlow.chooseLede", "devicesPage.addFlow.phoneLede", "devicesPage.addFlow.computerLede",
    "devicesPage.addFlow.serverLede", "devicesPage.addFlow.cloudLede", "devicesPage.addFlow.backToChoose",
    "devicesPage.addFlow.backToList", "devicesPage.addFlow.seePlans", "devicesPage.addFlow.cloudLine",
    "devicesPage.addFlow.cloudLeaves", "rail.localRemoveFailed", "update.banner.finishInTerminal");
  keys.push("devices.computers.address", "devices.computers.pairButton", "devices.computers.pairLine", "devices.computers.pairTitle",
    "devices.computers.typeCodeOther", ...Object.keys(english).filter(key => /^connect\.(?!tailscale|found\.tailscale)/.test(key)));
  keys.push("rail.connect", "rail.connectTitle", "native.menu.connectOther", "native.dialog.connectFailed.detailOther", "settings.search", "chat.find.noResults", ...Object.keys(english).filter(key =>
    key.startsWith("settings.language.") || key.startsWith("settings.simple.language.")));
  keys.push(
    "lend.addLine", "lend.addTitle", "lend.browser", "lend.connecting", "lend.off", "lend.on",
    "lend.paused", "lend.screen.blocked", "lend.screen.notRunning", "lend.screen.off",
    "lend.screen.permissions", "lend.screen.starting", "lend.screen.unsupported", "lend.title",
    "lend.why.cloud", "lend.why.notOwner", "lend.why.off", "lend.why.old", "lend.why.settings",
    "lend.why.shared", "lend.why.team", "lend.why.unreachable", "rail.makeHome", "rail.makeHomeDataStays",
    "rail.makeHomeFailed", "rail.makeHomeSub", "servers.behind", "servers.behind.copy",
    "servers.behind.hide", "servers.computerAccess", "servers.computerAccessFor", "servers.copied",
    "servers.copyAddress", "servers.copyAddressFor", "servers.current", "servers.desktopOnly",
    "servers.editAddress", "servers.homeTag", "servers.intro", "servers.loadFailed", "servers.localHint",
    "servers.makeHomeAfter", "servers.makeHomeConfirm", "servers.makeHomeSharing", "servers.pairAgain",
    "servers.pairAgainOther", "servers.pairAgainTitle", "servers.removeName", "servers.share.choose",
    "servers.share.for", "servers.share.off", "servers.share.on", "servers.share.paused",
    "servers.share.title", "servers.state.cantReach", "servers.state.checking", "servers.state.insecure",
    "servers.state.reconnecting", "servers.state.signedOut", "servers.switch", "servers.switchTo",
    "servers.transport.https", "servers.transport.loopback", "servers.transport.privateHttp",
    "servers.tryNow", "servers.yours.loadFailed", "servers.yours.loading", "servers.yours.subtitle",
    "servers.yours.title",
  );
  const aliases = Object.values(sharedKeys);
  expect(aliases).toContain("native.accountChat.deviceLogin");
  for (const row of registry.filter(item => item.shipping)) {
    const current = readPack(row.id);
    expect(current["native.menu.connectOther"], row.id).toBe(current["connect.otherTitle"] + "…");
    expect(current["native.dialog.connectFailed.detailOther"], row.id).toContain(current["connect.otherTitle"]);
    const missing = [...keys, ...aliases].filter(key => !current[key]?.trim());
    expect(missing, row.id).toEqual([]);
    expect(mobileCatalog(row.tag).messages.nextTime, row.id).toBe(current["mobileChat.nextTime"]);
    for (const [message, control] of [
      ["connect.otherComputerDevices", "devicesPage.addFlow.computerShare"],
      ["native.screen.allowMac", "mcp.turnOn"],
      ["cloudAccount.onCloudSignIn", "cloudAccount.signInAgain"],
      ["cloudAccount.storageFailed", "settings.account.signOutShort"],
      ["cloudAccount.storageFailed", "cloudAccount.resetSaved"],
      ["cloudAccount.codeExpired", "settings.account.signIn"],
      ["cloudTrial.active", "cloudTrial.manage"],
      ["cloudTrial.activeNoPrice", "cloudTrial.manage"],
    ]) {
      expect(current[control], row.id + " " + control).toBeTruthy();
      expect(current[message], row.id + " " + message).toContain(current[control]);
    }
    expect(current["cloudCancel.resume"], row.id).not.toBe(current["cloudCancel.keep"]);
    expect(current["native.accountChat.sign"], row.id).toBe(current["personalInbox.signIn"]);
  }
});
