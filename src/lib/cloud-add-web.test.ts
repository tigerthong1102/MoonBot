// Modified for StartupBot.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
import { track } from "@/lib/analytics";
import { CLOUD_SOURCES } from "@/lib/cloud-plan";
import { cloudAccountBridge, cloudWebHop, openCloudOnWeb } from "./cloud-add-web";

const away = { cloudHome: false };

afterEach(() => { vi.unstubAllGlobals(); vi.mocked(track).mockClear(); });

describe("Add a Cloud without the desktop's own sign-in", () => {
  it("leaves unconfigured checkout closed for every source", () => {
    for (const source of CLOUD_SOURCES) expect(cloudWebHop({ source }, away)).toBeNull();
  });

  it("accepts the hosted team's HTTPS admin URL and rejects untrusted or upstream URLs", () => {
    const request = { source: "app_settings", signIn: true } as const;
    for (const teamCloudPage of [undefined, "https://omb-cloud-staging.fly.dev/cloud", "https://cloud.openmausbot.com", "javascript:alert(1)", "http://example.test", "https://a:b@example.test"]) {
      expect(cloudWebHop(request, { cloudHome: true, teamCloudPage })).toBeNull();
    }
    const teamCloudPage = "https://admin.example.test/cloud";
    expect(cloudWebHop(request, { cloudHome: false, teamCloudPage })).toBeNull();
    expect(cloudWebHop(request, { cloudHome: true, teamCloudPage })).toBe(teamCloudPage + "?src=app_settings");
  });

  it("opens and counts only a configured dashboard through the browser or desktop bridge", () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });
    openCloudOnWeb({ source: "app_onboarding" }, away);
    expect(open).not.toHaveBeenCalled();
    expect(track).not.toHaveBeenCalled();
    const place = { cloudHome: true, teamCloudPage: "https://admin.example.test/cloud" };
    openCloudOnWeb({ source: "app_card" }, place);
    expect(open).toHaveBeenCalledExactlyOnceWith(place.teamCloudPage + "?src=app_card", "_blank", "noopener,noreferrer");
    const openExternal = vi.fn(async () => {});
    vi.stubGlobal("window", { open, ogb: { openExternal, remoteClient: { active: true } } });
    openCloudOnWeb({ source: "app_card" }, place);
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(place.teamCloudPage + "?src=app_card");
    expect(track).toHaveBeenLastCalledWith("cloud_checkout_opened", { source: "app_card", via: "cloud_page" });
  });

  it("only the desktop's own page has the sign-in Add a Cloud runs on", () => {
    const cloudAccount = { state: vi.fn() };
    vi.stubGlobal("window", {});
    expect(cloudAccountBridge()).toBeUndefined();
    vi.stubGlobal("window", { ogb: { cloudAccount, remoteClient: { active: true } } });
    expect(cloudAccountBridge()).toBeUndefined();
    vi.stubGlobal("window", { ogb: { cloudAccount, remoteClient: { active: false } } });
    expect(cloudAccountBridge()).toBe(cloudAccount);
  });
});
