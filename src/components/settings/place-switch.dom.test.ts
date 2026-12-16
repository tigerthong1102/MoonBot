// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { MakeHomeLine } from "../MakeHomeLine";
import { PlaceSwitch } from "./SettingsNav";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  setLocale("en");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  flushSync(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("offers main's menu of places beside the place Settings shows, naming the page to open there", async () => {
  const settingsMenu = vi.fn(async () => {});
  vi.stubGlobal("ogb", { workspaces: { settingsPlaces: async () => 3, settingsMenu, onChanged: () => () => {} } });
  flushSync(() => root.render(createElement(PlaceSwitch, { page: "ai" })));
  await vi.waitFor(() => expect(host.querySelector("[data-settings-place-switch]")).not.toBeNull());
  const button = host.querySelector<HTMLButtonElement>("[data-settings-place-switch]")!;
  expect(button.getAttribute("aria-label")).toBe("Switch place");
  expect(button.getAttribute("aria-haspopup")).toBe("menu");
  button.click();
  expect(settingsMenu).toHaveBeenCalledWith("ai");
});

it("offers no switch with one place, in a browser, or on a paired desktop", async () => {
  vi.stubGlobal("ogb", { workspaces: { settingsPlaces: async () => 1, settingsMenu: vi.fn(), onChanged: () => () => {} } });
  flushSync(() => root.render(createElement(PlaceSwitch, { page: "ai" })));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(host.querySelector("[data-settings-place-switch]")).toBeNull();
  vi.stubGlobal("ogb", { remoteClient: { active: true }, workspaces: { settingsPlaces: async () => 3, settingsMenu: vi.fn() } });
  flushSync(() => root.render(createElement(PlaceSwitch, { page: "devices" })));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(host.querySelector("[data-settings-place-switch]")).toBeNull();
});

it("asks before Make … my home, saying what it does and how to go back, and starts the move only on yes", async () => {
  const makeHome = vi.fn(async () => ({ started: true }));
  vi.stubGlobal("ogb", { workspaces: { makeHome, places: async () => ({ places: [] }) } });
  flushSync(() => root.render(createElement(MakeHomeLine, { id: "croissant", name: "croissant.home.arpa" })));
  expect(host.textContent).toContain("All bots on this computer will move to croissant.home.arpa with their chats, memory, and routines. They’ll stop running here.");
  host.querySelector<HTMLButtonElement>("[data-make-home-start]")!.click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Remove the saved connection to croissant.home.arpa from the sidebar to reopen the local copy as it was before the move"));
  const warning = document.querySelector("[role=alertdialog] #confirm-dialog-body");
  expect([...document.querySelectorAll("[role=alertdialog] bdi")].map(node => node.textContent)).toEqual(Array(4).fill("croissant.home.arpa"));
  expect(warning?.textContent).toContain("Sharing turns on automatically after verification unless paused.");
  expect(warning?.textContent).toContain("read and edit files in your home folder and their project folders");
  expect(warning?.textContent).toContain("With system permission, they can see your screen and control apps.");
  expect(warning?.textContent).toContain("Tables your bots loaded in Data will stay on this computer. Bots on croissant.home.arpa won’t be able to open them.");
  expect(warning?.textContent).toContain("Later changes won’t sync back to that copy.");
  expect(makeHome).not.toHaveBeenCalled();
  const confirm = [...document.body.querySelectorAll("button")].find((button) => button.textContent === "Move my bots")!;
  confirm.click();
  await vi.waitFor(() => expect(makeHome).toHaveBeenCalledWith("croissant"));
});
