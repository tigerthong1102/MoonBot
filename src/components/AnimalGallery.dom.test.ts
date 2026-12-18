// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AnimalGallery } from "./AnimalGallery";
import { BotAvatar } from "./Avatar";

it("filters the actual grid, selects a pose and rolls within that species", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onSelect = vi.fn();
  try {
    flushSync(() => root.render(createElement(AnimalGallery, { selected: "animal-snake-2", disabled: false, onSelect })));
    expect(host.querySelectorAll("img")).toHaveLength(132);
    const input = host.querySelector("input")!;
    const update = (value: string) => flushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    update("RAN");
    expect(host.querySelectorAll("img")).toHaveLength(3);
    const image = host.querySelector('img[src="/animals/animal-snake-2.png"]')!;
    const button = image.closest("button")!;
    expect(button.getAttribute("aria-pressed")).toBe("true");
    button.click();
    expect(onSelect).toHaveBeenLastCalledWith("animal-snake-2");
    const random = host.querySelector<HTMLButtonElement>("section > div:first-child button")!;
    random.click();
    expect(["animal-snake", "animal-snake-3"]).toContain(onSelect.mock.calls.at(-1)?.[0]);
    update("none-matches");
    expect(random.disabled).toBe(true);
    expect(host.querySelector('[role="status"]')).toBeTruthy();
    update("");
    expect(host.querySelectorAll("img")).toHaveLength(132);
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
});

it("renders the persisted animal even while a photo is stored", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    flushSync(() => root.render(createElement(BotAvatar, {
      bot: { color: "blue", mascotBody: "animal-rabbit-3", avatarCrop: "mascot", avatarUrl: "/api/attachments/photo.png" },
      size: 44, animated: false,
    })));
    expect(host.querySelector("img")?.getAttribute("width")).toBe("44");
    expect(host.querySelector("img")?.getAttribute("height")).toBe("44");
    expect(host.querySelector("img")?.getAttribute("src")).toBe("/animals/animal-rabbit-3.png");
  } finally {
    flushSync(() => root.unmount());
  }
});
