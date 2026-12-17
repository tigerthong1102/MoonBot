import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { requireNavigationProvider } from "./cua-win-chat-smoke.mjs";

it("checks the fake navigation engine before creating the bot", async () => {
  const request = vi.fn(async () => ({ instances: [
    { instanceId: "claude", driverKind: "claudeAgent", snapshot: { state: "available" } },
  ] }));
  await requireNavigationProvider(request);
  expect(request).toHaveBeenCalledWith("/api/instances?fresh=1");
});

it("stops on an unavailable fixture and reports only probe stages and status codes", async () => {
  const home = await mkdtemp(join(tmpdir(), "nav-check-"));
  try {
    const probes = join(home, "probes.log");
    await writeFile(probes, "version 123\r\nhelp 124\r\nother 125\r\n");
    const request = async () => ({ instances: [
      { instanceId: "other", driverKind: "claudeAgent", snapshot: { state: "available" } },
      { instanceId: "claude", driverKind: "claudeAgent", snapshot: {
        state: "unavailable", reason: "fixture path", reasonCode: { code: "cli-version-empty" },
      } },
    ] });
    await expect(requireNavigationProvider(request, probes)).rejects.toThrow(
      /not ready \{"driver":"claudeAgent","state":"unavailable","reason":"cli-version-empty","probes":\["version","help"\]\}$/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
