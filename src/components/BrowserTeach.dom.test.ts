// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { loadLocale, t } from "@/lib/i18n";
import { api, ApiError } from "@/state/api";
import { BUILT_IN_SLASH_COMMANDS } from "../../shared/skill-command";
import { BrowserTeach } from "./BrowserTeach";

vi.mock("@/state/api", async (load) => ({ ...await load<object>(), api: vi.fn() }));

it.each(["fr", "de", "vi"])("uses the selected language for review, conflicts and activation in %s", async locale => {
  const root = createRoot(document.createElement("div"));
  const save = () => document.querySelector<HTMLButtonElement>("[data-skill-save]")!;
  const fill = (selector: string, value: string) => {
    const input = document.querySelector<HTMLInputElement>(selector)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    expect(await loadLocale(locale)).toBe(locale);
    await act(async () => root.render(createElement(BrowserTeach, {
      initial: "Check the text", messages: [{ role: "user", kind: "text", text: "Example" }],
      bot: { id: "ken", name: "Ken" }, close: vi.fn(),
    })));
    const dialog = document.querySelector("dialog")!;
    expect(dialog.textContent).toContain(t("skills.teach.review"));
    expect(dialog.textContent).not.toContain("Remove private details");
    expect(dialog.querySelector("summary")?.textContent).toBe(t("skills.teach.excerpt"));
    for (const name of [...BUILT_IN_SLASH_COMMANDS, "stop", "/search", "archive", "delete", "context"]) {
      await act(async () => fill("[data-skill-command]", name));
      expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(t("skills.teach.invalid"));
      expect(save().disabled).toBe(true);
    }
    await act(async () => {
      fill("[data-skill-command]", "check-copy");
      fill("[data-skill-description]", "Review");
    });
    vi.mocked(api).mockRejectedValueOnce(new ApiError("conflict", 409));
    await act(async () => save().click());
    expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(t("skills.teach.conflict"));
    vi.mocked(api).mockResolvedValueOnce({}).mockResolvedValueOnce({ skill: { enabled: true } });
    await act(async () => save().click());
    expect(dialog.textContent).toContain(t("skills.teach.saved"));
    expect(save().textContent).toBe(t("skills.teach.enable", { bot: "Ken" }));
    await act(async () => save().click());
    expect(dialog.textContent).toContain(t("skills.write.saved", { name: "check-copy" }));
    expect(save()).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.mocked(api).mockReset();
    await loadLocale("en");
  }
});
