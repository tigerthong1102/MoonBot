// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useZaloConnect } from "./use-zalo-connect";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("@/lib/app-links", async original => ({ ...await original<typeof import("@/lib/app-links")>(), openExternalLink: launch }));
vi.mock("./ZaloShopPanel",()=>({default:({intent}:{intent:string})=>createElement("div",{"data-intent":intent})}));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each([false, true])("opens the embedded panel without an external handoff (web %s)", async web => {
  vi.stubEnv("VITE_STARTUPBOT_BROWSER_APP","1");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("location", new URL("http://127.0.0.1:9001"));
  vi.stubGlobal("ogb", web ? undefined : { remoteClient: { active: false },personalAccount:{zaloShop:vi.fn()} });
  const host=document.createElement("div");
  const root = createRoot(host);
  let run!: ReturnType<typeof useZaloConnect>["command"];
  function App({ eligible }: { eligible: boolean }) {
    const shop=useZaloConnect("account", eligible, false, web);
    run=shop.command;
    return shop.dialog;
  }
  try {
    await act(async () => root.render(createElement(App, { eligible: true })));
    for (const text of ["Hãy cài StartupBot vào Zalo","Mở đơn hàng Zalo","show my Zalo orders",
      "Ken ơi, mở đơn Zalo","Hôm nay Zalo bán được bao nhiêu, còn nợ bao nhiêu?",
      "How much have I sold on Zalo this month?",
      "Gửi phiếu DH001 cho bếp","Show Zalo revenue for 2025-12","Xuất doanh thu Zalo tháng 12/2025 ra Excel","Export Zalo orders as PDF"]) {
      await act(async () => { expect(run(text), text).toBe(true);await import("./ZaloShopPanel"); });
      expect(host.firstElementChild?.getAttribute("data-intent")).toBe(text.startsWith("Hãy cài")?"":text);
      expect(launch).not.toHaveBeenCalled();
    }
    launch.mockClear();
    for (const text of ["Doanh thu hôm nay", "Đừng mở đơn Zalo", "Cài Zalo 17:synthetic-only", "Gửi phiếu DH001 cho 0912345678"]) {
      expect(run(text)).toBe(false);
    }
    await act(async () => root.render(createElement(App, { eligible: false })));
    expect(run("Mở đơn Zalo")).toBe(false);
    expect(launch).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});
