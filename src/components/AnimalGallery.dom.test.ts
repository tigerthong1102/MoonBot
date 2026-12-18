// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AnimalGallery } from "./AnimalGallery";
import * as i18n from "../lib/i18n";
import registry from "../../shared/localization/registry.json" with { type: "json" };
import dictionary from "../../shared/animal-library/words.json" with { type: "json" };
import { BotAvatar } from "./Avatar";

it("filters the actual grid, selects a pose and rolls within that species", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onSelect = vi.fn();
  try {
    flushSync(() => root.render(createElement(AnimalGallery, { selected: "animal-snake-2", disabled: false, onSelect })));
    expect(host.querySelectorAll("img")).toHaveLength(300);
    const quick = host.querySelectorAll<HTMLButtonElement>("[data-animal-variants] button");
    expect(quick).toHaveLength(3);
    quick[2]!.click();
    expect(onSelect).toHaveBeenLastCalledWith("animal-snake-3");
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
    const random = host.querySelector<HTMLButtonElement>("[data-animal-shuffle]")!;
    random.click();
    expect(["animal-snake", "animal-snake-3"]).toContain(onSelect.mock.calls.at(-1)?.[0]);
    update("none-matches");
    expect(random.disabled).toBe(true);
    expect(host.querySelector('[role="status"]')).toBeTruthy();
    update("");
    expect(host.querySelectorAll("img")).toHaveLength(300);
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

// Independent user queries. Don't derive expected spellings or target images from the production lookup table.
const snakeQueries: Record<string, string> = {
  en: "snake", de: "Schlange", es: "serpiente", fr: "serpent", hi: "साँप", ja: "へび", "pt-br": "cobra",
  zh: "蛇", "zh-tw": "蛇", uk: "змія", vi: "RAN", tr: "YILAN", pl: "wąż", ru: "змея", it: "serpente",
  ko: "뱀", id: "ular", th: "งู", fa: "مار", ar: "ثعبان", ms: "ular", fil: "ahas", bn: "সাপ",
  ur: "سانپ", nl: "slang", he: "נחש", ro: "șarpe", cs: "had", sv: "orm", km: "ពស់", lo: "ງູ",
  my: "မြွေ", ta: "பாம்பு", te: "పాము", mr: "साप", gu: "સાપ", pa: "ਸੱਪ", ne: "साँप", si: "සර්පයා",
  da: "slange", nb: "slange", fi: "käärme", el: "φίδι", hu: "kígyó", bg: "змия", hr: "zmija", sr: "змија",
  sk: "had", sl: "kača", sw: "nyoka", ha: "maciji", yo: "ejò", ig: "agwọ", am: "እባብ", zu: "inyoka",
  af: "slang", so: "mas", rw: "inzoka", om: "bofa", kk: "жылан", uz: "ilon", az: "ilan", ka: "გველი",
  hy: "օձ", mn: "могой", kn: "ಹಾವು", ml: "പാമ്പ്", ca: "serp", ps: "مار",
};

it("updates a mounted gallery in 69 simulated locales and lets the user pick all three results", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const locale = vi.spyOn(i18n, "activeLocale");
  const onSelect = vi.fn();
  try {
    expect(Object.keys(snakeQueries).sort()).toEqual(registry.map(row => row.id).sort());
    for (const { id, tag } of registry) {
      locale.mockReturnValue(tag);
      flushSync(() => root.render(createElement(AnimalGallery, { selected: "animal-cat", disabled: false, onSelect })));
      const copy = dictionary.ui[id as keyof typeof dictionary.ui];
      const input = host.querySelector("input")!;
      const search = (value: string) => flushSync(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(input.placeholder).toBe(copy.search);
      expect(host.querySelector("section")?.getAttribute("aria-label")).toBe(copy.title);
      const shuffle = host.querySelector<HTMLButtonElement>("[data-animal-shuffle]")!;
      expect(shuffle.title).toBe(copy.random);
      search("no-such-animal-1234");
      expect(shuffle.disabled).toBe(true);
      expect(host.querySelector('[role="status"]')?.textContent).toBe(copy.empty);
      search(snakeQueries[id]!);
      const images = Array.from(host.querySelectorAll("img"));
      expect(images.map(image => image.getAttribute("src")), id).toEqual([
        "/animals/animal-snake.png", "/animals/animal-snake-2.png", "/animals/animal-snake-3.png",
      ]);
      onSelect.mockClear();
      images.forEach(image => image.closest("button")!.click());
      expect(onSelect.mock.calls.flat()).toEqual(["animal-snake", "animal-snake-2", "animal-snake-3"]);
    }
  } finally {
    flushSync(() => root.unmount());
    locale.mockRestore();
    host.remove();
  }
});
