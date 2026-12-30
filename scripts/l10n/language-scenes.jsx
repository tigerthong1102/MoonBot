import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { LanguageRow } from "@/components/AppSettingsRows";
import { SettingsLook, SettingsRows } from "@/components/SettingsPrimitives";
import { loadLocale, t } from "@/lib/i18n";
import { localeChoices } from "@/locales";
import { StoreContext } from "@/state/store";

const root = createRoot(document.getElementById("root"));
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const find = selector => document.querySelector(selector);
window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  const simple = view === "languageSystem";
  const config = { language: simple ? "" : code };
  const data = { state: { config }, dispatch() { throw Error("Unexpected language write"); } };
  flushSync(() => root.render(
    <StoreContext.Provider value={data}>
      <SettingsLook.Provider value={true}>
        <div data-settings-look="simple" className="mx-auto max-w-xl p-4 text-ink">
          <SettingsRows><LanguageRow simple={simple} /></SettingsRows>
        </div>
      </SettingsLook.Provider>
    </StoreContext.Provider>
  ));
  const button = find("[data-select-trigger]");
  if (button?.getAttribute("aria-label") !== t("settings.language.aria")) throw Error("Missing language button " + code);
  const label = simple ? t("settings.simple.language.system") : localeChoices.find(row => row.code === code).label;
  if (button.textContent !== label) throw Error("Wrong language choice " + code);
  await document.fonts.ready;
  if (button.firstElementChild.scrollWidth > button.firstElementChild.clientWidth + 1) throw Error("Clipped choice " + code + " " + view);
  if (code === "en" && !simple && !document.body.innerText.includes(t("settings.language.subtitleComplete"))) throw Error("Missing English subtitle");
  if (code === "en" && document.body.innerText.includes(t("settings.language.subtitle"))) throw Error("Incorrect English fallback warning");
  if (view !== "languageMenu") return;
  flushSync(() => button.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  await frame();
  await frame();
  for (const animation of document.getAnimations()) if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
  const menu = find("[data-select-menu]");
  if (!menu || !menu.querySelector("[role=combobox]") || menu.querySelectorAll("[role=option]").length !== localeChoices.length + 1) throw Error("Missing language menu " + code);
  const controls = menu.querySelectorAll("[role=combobox],[role=option]");
  if (innerWidth < 640 && Array.from(controls).some(item => item.getBoundingClientRect().height < 44)) throw Error("Small language target " + code);
  const box = menu.getBoundingClientRect();
  if (box.top < 0 || box.bottom > innerHeight + 1 || box.left < 0 || box.right > innerWidth + 1 || menu.scrollWidth > menu.clientWidth + 1) throw Error("Clipped language menu " + code);
  const selected = menu.querySelector("[aria-selected=true]");
  if (selected?.getAttribute("data-value") !== code) throw Error("Wrong selection " + code);
  const search = menu.querySelector("[role=combobox]");
  const canvas = document.createElement("canvas").getContext("2d");
  const lightness = color => {
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const channels = canvas.getImageData(0, 0, 1, 1).data.slice(0, 3);
    return Array.from(channels).reduce((sum, byte, i) => {
      const c = byte / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
  };
  const background = lightness(getComputedStyle(search).backgroundColor);
  const hint = getComputedStyle(search, "::placeholder");
  canvas.globalAlpha = Number(hint.opacity);
  const foreground = lightness(hint.color);
  if ((Math.max(background, foreground) + 0.05) / (Math.min(background, foreground) + 0.05) < 4.5) throw Error("Search contrast " + code);
  const row = selected.getBoundingClientRect();
  if (row.top < search.getBoundingClientRect().bottom - 1 || row.bottom > box.bottom + 1) throw Error("Hidden selection " + code + " " + innerWidth);
  if (getComputedStyle(search).direction !== document.documentElement.dir) throw Error("Wrong search direction " + code);
};
