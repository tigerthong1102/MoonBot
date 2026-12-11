import { describe, expect, it } from "vitest";
import { authorizedRelayHost, upstreamServiceHost } from "./service-hosts.mjs";

describe("outbound relay authority", () => {
  it("requires an exact provisioned DNS name and refuses upstream service domains even when listed", () => {
    const own = "relay1.startupbot.test";
    expect(authorizedRelayHost(own, "")).toBe(false);
    expect(authorizedRelayHost(own, own)).toBe(true);
    for (const host of ["relay1.openmausbot.com", "box.mausbot.si", "mcp.mausbot.com", "openmausbot-composio.milindsoni201.workers.dev", "omb-cloud-staging.fly.dev", "127.0.0.1", "*.startupbot.test", "user@" + own, own + ":443"]) {
      expect(authorizedRelayHost(host, host)).toBe(false);
    }
    expect(upstreamServiceHost("ACCOUNT.OPENMAUSBOT.COM.")).toBe(true);
    expect(upstreamServiceHost("openmausbot.com.example.test")).toBe(false);
  });
});
