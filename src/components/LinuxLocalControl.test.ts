import { readFileSync } from "node:fs";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import registry from "../../shared/localization/registry.json";
import { CERTIFIED_LINUX_DRIVER } from "../../shared/cua-driver";
import { loadLocale, setLocale, t } from "../lib/i18n";
import { locales, type LocalePack } from "../locales";

const fixture = vi.hoisted(() => ({
  localComputer: { available: false } as DesktopCapabilities["localComputer"],
  session: "wayland" as DesktopCapabilities["host"]["session"],
}));
vi.stubGlobal("window", { ogb: { platform: "linux", localControl: { enable: vi.fn(), disable: vi.fn(), retry: vi.fn() } } });
vi.mock("./DesktopCapabilities", () => ({
  useDesktopCapabilities: () => ({
    capabilities: { host: { platform: "linux", session: fixture.session, packaged: true }, localComputer: fixture.localComputer },
    ready: true,
  }),
}));

const { LinuxLocalControl } = await import("./LinuxLocalControl");
afterAll(() => vi.unstubAllGlobals());

it("renders the local control panel in each shipped and staged language", async () => {
  for (const { id, shipping } of registry) {
    try {
      if (shipping) {
        expect(await loadLocale(id)).toBe(id);
      } else {
        const draft = readFileSync(`localization/staging/cua/${id}.json`, "utf8");
        locales[id] = JSON.parse(draft).desktop as LocalePack;
        expect(setLocale(id)).toBe(id);
      }
      const text = t("computer.linux.meta", { session: "Wayland", version: "9.1.37" });
      expect(text, id).toContain("9.1.37");
      expect(text, id).toContain("Wayland");
      expect(text, id).not.toMatch(/[{}]/);
      fixture.localComputer = { available: false, status: "checking" } as DesktopCapabilities["localComputer"];
      const markup = renderToStaticMarkup(createElement(LinuxLocalControl));
      const title = locales[id]?.["computer.linux.title"];
      expect(title, id).toBeTruthy();
      expect(markup, id).toContain(renderToStaticMarkup(createElement(Fragment, null, title)));
      expect(markup, id).toContain(CERTIFIED_LINUX_DRIVER);
      expect(markup, id).not.toMatch(/\{(?:session|version)\}/);
    } finally {
      setLocale("en");
      if (!shipping) delete locales[id];
    }
  }
});

describe("Linux local control on Omarchy", () => {
  it("says in one sentence how to turn Cua's Hyprland plugin on, links Cua's guide, and offers Try again", () => {
    fixture.localComputer = {
      available: false,
      support: "unsupported",
      enabled: false,
      status: "unavailable",
      reasonCode: "linux-hyprland-plugin-required",
      compositor: "hyprland",
    } as DesktopCapabilities["localComputer"];
    const markup = renderToStaticMarkup(createElement(LinuxLocalControl));
    expect(markup).toContain("data-linux-hyprland-plugin-required");
    expect(markup).toContain("install and turn on Cua&#x27;s Hyprland plugin (cua-hyprland-plugin), reload Hyprland, then try again.");
    expect(markup).toContain("Cua&#x27;s Omarchy guide");
    expect(markup).toContain("Plugin needed");
    expect(markup).toContain("Try again");
    expect(markup).toContain("Experimental · Omarchy (Hyprland)");
    expect(markup).not.toContain("Enable local control (Beta)");
    expect(markup).not.toContain("Unavailable on Wayland");
  });

  it("describes Omarchy's own seat once ready, without the GNOME foreground prompt", () => {
    fixture.localComputer = {
      available: true,
      support: "limited",
      enabled: true,
      status: "ready",
      compositor: "hyprland",
      driverPath: "/usr/bin/cua-driver",
      driverSource: "system-package",
      driverVersion: "0.84.0",
    } as DesktopCapabilities["localComputer"];
    const markup = renderToStaticMarkup(createElement(LinuxLocalControl));
    expect(markup).toContain("own seat inside Hyprland");
    expect(markup).toContain("/usr/bin/cua-driver · 0.84.0");
    expect(markup).not.toContain("GNOME may also ask");
  });

  it("shows nothing on a page served by another server, whose bots can't use this desktop", () => {
    fixture.localComputer = {
      available: false,
      support: "unsupported",
      enabled: false,
      status: "unavailable",
      reasonCode: "remote-server",
    } as DesktopCapabilities["localComputer"];
    expect(renderToStaticMarkup(createElement(LinuxLocalControl))).toBe("");
  });

  it("keeps the Wayland safety block on other desktops", () => {
    fixture.localComputer = {
      available: false,
      support: "unsupported",
      enabled: false,
      status: "unavailable",
      reasonCode: "linux-wayland-seat-safety-blocked",
    } as DesktopCapabilities["localComputer"];
    const markup = renderToStaticMarkup(createElement(LinuxLocalControl));
    expect(markup).toContain("Unavailable on Wayland");
    expect(markup).toContain("Ubuntu on Xorg");
    expect(markup).not.toContain("cua-hyprland-plugin");
    expect(markup).not.toContain("Try again");
  });

  it("points Fedora and other non-Ubuntu Wayland desktops to an Xorg session or a cloud desktop", () => {
    fixture.localComputer = {
      available: false,
      support: "unsupported",
      enabled: false,
      status: "unavailable",
      reasonCode: "linux-wayland-seat-safety-blocked",
      ubuntuDesktop: false,
    } as DesktopCapabilities["localComputer"];
    const markup = renderToStaticMarkup(createElement(LinuxLocalControl));
    expect(markup).toContain("Unavailable on Wayland");
    expect(markup).toContain("such as Fedora");
    expect(markup).toContain("Cloud desktop");
    expect(markup).not.toContain("Ubuntu on Xorg");
    expect(markup).not.toContain("Try again");
  });
});
