// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { needsTwinContext, roomAdvisorText } from "./room-advisors";

afterEach(() => vi.unstubAllGlobals());

it("resolves only the current account address and preserves the owner's question", async () => {
  const profile = vi.fn(async () => ({ username: "alice" }));
  vi.stubGlobal("window", { ogb: { personalAccount: { profile } } });
  expect(await roomAdvisorText("Mail @AITwin.Alice")).toBe("Mail @AITwin.Alice");
  expect(profile).not.toHaveBeenCalled();
  expect(await roomAdvisorText("@AITwin.ALICE Terms?")).toBe("@AITwin Terms?");
  const text = "@AICouncil.Alice @AITwin.alice Costs?\nCheck @AITwin.other";
  expect(needsTwinContext(text)).toBe(true);
  expect(await roomAdvisorText(text)).toBe("@AICouncil @AITwin Costs?\nCheck @AITwin.other");
  await expect(roomAdvisorText("@AICouncil.alice @AITwin.other Prices?")).rejects.toThrow();
  profile.mockResolvedValue({ username: "renamed" });
  await expect(roomAdvisorText(text)).rejects.toThrow();
  expect(await roomAdvisorText("@AITwin.renamed Now?")).toBe("@AITwin Now?");
});
