// Modified for StartupBot.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { UpdaterState } from "@/lib/updater";

const fixture = vi.hoisted(() => ({ state: null as UpdaterState | null }));
vi.mock("@/lib/updater", () => ({ useUpdaterState: () => fixture.state }));
import { UpdatesRow } from "./AppSettingsRows";

afterEach(() => vi.unstubAllGlobals());
function render(state: UpdaterState | null) {
  fixture.state = state;
  vi.stubGlobal("window", { ogb: { updater: { check: vi.fn(), install: vi.fn(), onState: vi.fn() } } });
  return renderToStaticMarkup(createElement(UpdatesRow));
}

it("says nothing about updates on a page the desktop app doesn't answer, such as another server's", () => {
  expect(render(null)).toBe("");
});

it("shows this app's update where the desktop app answers, with no Download step", () => {
  expect(render({ status: "idle" })).toContain("Check for updates");
  const downloading = render({ status: "downloading", version: "0.2.0", percent: 40 });
  expect(downloading).toContain("Downloading 40%");
  expect(downloading).toContain("disabled");
  const ready = render({ status: "downloaded", version: "0.2.0" });
  expect(ready).toContain("StartupBot 0.2.0 is ready. Restart the app to apply it.");
  expect(ready).toContain("Restart and install");
  expect(render({ status: "downloaded", version: "0.2.0", installMode: "handoff" })).toContain("StartupBot 0.2.0 is ready. Install it in a terminal.");
});

it("shows a disabled updater without offering a check", () => {
  const html = render({ status: "idle", disabled: true });
  expect(html).toContain("updater unavailable");
  expect(html).not.toContain("Check for updates");
});

it("avoids claiming the installed app is current without confirmation", async () => {
  const { useAppSubLine } = await import("./settings/SettingsNav");
  const Nav = () => useAppSubLine(true);
  vi.stubGlobal("window", { ogb: { app: { version: "1.1.8" } } });
  for (const state of [null, { status: "idle", disabled: true }, { status: "checking" }, { status: "error" }, { status: "downloading" }] as const) {
    fixture.state = state;
    expect(renderToStaticMarkup(createElement(Nav))).toBe("1.1.8");
  }
  fixture.state = { status: "downloaded" };
  expect(renderToStaticMarkup(createElement(Nav))).toContain("Update ready");
});
