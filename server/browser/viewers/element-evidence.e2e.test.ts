import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CdpPage } from "../cdp/page.ts";
import { FixtureServer } from "../cdp/testing/fixtures.ts";
import { CHROME, startChrome, type RunningChrome } from "../cdp/testing/real-chrome.ts";
import { hostTimeout } from "../../testing/host-timeout.ts";
import { elementEvidence, elementOutline } from "./element-evidence.ts";

describe.skipIf(!CHROME)("element evidence in Chrome", () => {
  let run: RunningChrome;
  let fx: FixtureServer;
  let page: CdpPage;
  beforeAll(async () => {
    fx = await FixtureServer.start();
    run = await startChrome("element-evidence");
    page = await run.browser.waitForPage();
    const url = fx.page("/element", `<style>*{margin:0}button,input{display:block;width:120px;height:40px}</style>
      <button id="save" onclick="this.remove()">Save</button><input value="private-value">
      <div contenteditable>private-value</div>`);
    await page.navigate(url + "?auth_token=never-include#secret");
  }, hostTimeout(120_000));
  afterAll(async () => { await run?.close(); await fx?.close(); });
  it("captures a bounded PNG and a selector without clicking or including the URL query", async () => {
    const result = await elementEvidence(page, 15, 16);
    expect(result?.text).toContain("button#save");
    expect(result?.text).toContain("Save");
    expect(result?.pick.element?.style).toContain("font-size:");
    expect(result?.pick.element?.html).toBe("");
    expect(JSON.stringify(result?.pick)).not.toMatch(/auth_token|private-value|#secret/);
    expect(result?.text).not.toMatch(/auth_token|private-value|#secret/);
    const png = Buffer.from(result!.image!, "base64");
    expect(png.toString("ascii", 1, 4)).toBe("PNG");
    expect(png.readUInt32BE(16)).toBeLessThanOrEqual(120);
    expect(png.readUInt32BE(20)).toBeLessThanOrEqual(40);
  });
  it("labels copies of the same element with each actual viewport", async () => {
    try {
      for (const width of [390, 1024]) {
        await page.emulateSize({ width, height: 800 });
        const result = await elementEvidence(page, 15, 16);
        expect(result?.text).toContain("Viewport: " + width + " × 800 CSS px");
        expect(result?.text).toContain("button#save");
      }
    } finally { await page.emulateSize(null); }
  });
  it("tracks a moved leaf without clicking and refuses duplicates, wrong screens and navigation", async () => {
    const first = await elementEvidence(page, 15, 16);
    const anchor = first!.anchor!;
    expect(anchor).toBeTruthy();
    expect(await elementEvidence(page, 15, 16, "made-up")).toBeNull();
    try {
      await page.evaluate("document.querySelector('button').style.marginLeft='150px'; document.querySelector('button').textContent='Next'");
      const next = await elementEvidence(page, 0, 0, anchor);
      expect(next?.text).toContain("Next");
      expect(next?.anchor).toBe(anchor);
      expect(next?.image).not.toEqual(first?.image);
      await page.emulateSize({ width: 390, height: 800 });
      expect(await elementEvidence(page, 0, 0, anchor)).toBeNull();
      await page.emulateSize(null);
      await page.evaluate("document.body.append(document.querySelector('button').cloneNode(true))");
      expect(await elementEvidence(page, 0, 0, anchor)).toBeNull();
      await page.evaluate("document.body.lastElementChild.remove()");
      expect((await elementEvidence(page, 0, 0, anchor))?.anchor).toBe(anchor);
      await page.reload();
      expect(await elementEvidence(page, 0, 0, anchor)).toBeNull();
    } finally { await page.emulateSize(null); }
  });
  it("reports only a box on hover and bounds developer source hints", async () => {
    const button = "document.querySelector('button')";
    await page.evaluate(button + ".dataset.source='webpack:///./src/Checkout.tsx:19:3?auth_token=never-include';" +
      button + ".dataset.component='Checkout';");
    const box = await elementOutline(page, 15,16);
    expect(Object.keys(box!).sort()).toEqual(["rect", "viewport"]);
    expect(await elementOutline(page, 15,58)).toBeNull();
    const evidence = await elementEvidence(page, 15,16);
    expect(evidence?.pick.element).toMatchObject({ source:"src/Checkout.tsx:19:3", component:"Checkout" });
    expect(evidence?.text).not.toMatch(/never-include|auth_token/);
    await page.evaluate(button + ".dataset.source='/Users/private/Account.tsx:1';" + button + ".dataset.component='PasswordEditor'");
    const hidden = await elementEvidence(page,15,16);
    expect(hidden?.pick.element?.source).toBeUndefined();
    expect(hidden?.pick.element?.component).toBeUndefined();
  });
  it("refuses editable controls and invalid coordinates", async () => {
    for (const y of [58, 86, -1, NaN]) expect(await elementEvidence(page, 15, y)).toBeNull();
  });
});
