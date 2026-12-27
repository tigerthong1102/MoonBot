// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import ZaloConnectDialog from "./ZaloConnectDialog";

const { probe, discovery } = vi.hoisted(() => ({ probe: vi.fn(), discovery: vi.fn() }));
vi.mock("@/lib/setup-import", () => ({ localSetupImport: () => true }));
vi.mock("@/hooks/use-modal-dialog", () => ({ useModalDialog: () => {} }));
vi.mock("@/state/api", () => ({ api: probe }));
vi.mock("./ZaloOwnerDiscovery", () => ({ ZaloOwnerDiscovery: (props: { autoQr?: boolean }) => {
  discovery(props);
  return "Bot Manager API";
} }));
vi.mock("./ZaloOaPilot", () => ({ ZaloOaPilot: () => "OA OpenAPI settings" }));
vi.mock("./ZaloSandbox", () => ({ ZaloSandbox: () => "Sandbox only" }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); setLocale("en"); });

it.each([true, false])("offers official connectors only on the local desktop and never starts QR automatically (desktop %s)", async desktop => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("vi");
  vi.stubGlobal("location", new URL("http://127.0.0.1:9999"));
  probe.mockResolvedValue({ enabled: true, ownerDiscoveryPilot: true });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(ZaloConnectDialog, { desktop, close: vi.fn() })));
    const dialog = document.querySelector("[role=dialog]")!;
    if (desktop) {
      expect(dialog.textContent).toContain("Khuyến nghị dùng API chính thức");
      expect(dialog.textContent).toContain("Bot Manager API");
      expect(dialog.textContent).toContain("OA OpenAPI settings");
      expect(dialog.textContent).toContain("trách nhiệm bắt buộc");
      expect(dialog.textContent).not.toContain("Sandbox only");
      expect(discovery).toHaveBeenCalled();
      for (const [props] of discovery.mock.calls) expect(props.autoQr).not.toBe(true);
    } else {
      expect(probe).not.toHaveBeenCalled();
      expect(dialog.textContent).toContain("Sandbox only");
      expect(dialog.textContent).not.toContain("OA OpenAPI settings");
    }
  } finally {
    await act(async () => root.unmount());
  }
});
