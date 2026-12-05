// Interactive desktop fixture: pnpm exec electron scripts/testing/twin-review-window.cjs
// Opens synthetic windows only. No Inbox account or provider is involved.
const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
app.setPath("userData", mkdtempSync(join(tmpdir(), "twin-review-")));
app.whenReady().then(async () => {
  const { showInboxReview } = await import("../../electron/twin-inbox-review-window.mjs");
  const parent = new BrowserWindow({ title: "Synthetic Twin test" });
  for (const mode of ["clip", "approve", "abort"]) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
    const answer = showInboxReview(parent, {
      signal: controller.signal, message: "Synthetic Twin review", detail: "שלום fixture <img src=x>\n".repeat(8),
      buttons: ["Cancel", "Approve fixture"],
    });
    const win = BrowserWindow.getAllWindows().find(w => w !== parent);
    for (let i = 0; i < 60; i++) {
      await wait(60);
      if (await win.webContents.executeJavaScript('document.querySelector("pre")?.textContent.length > 0')) break;
    }
    const read = () => win.webContents.executeJavaScript(`(() => {
      const button = document.querySelectorAll("button")[1], box = button.getBoundingClientRect();
      return { disabled: button.disabled, x: Math.round(box.x + 10), y: Math.round(box.y + 10), images: document.images.length };
    })()`);
    const state = await read();
    assert.equal(state.images, 0);
    assert.equal(state.disabled, false);
    if (mode === "clip") {
      win.setSize(350, 180);
      await wait(350);
      assert.equal((await read()).disabled, true);
    }
    if (mode === "approve") {
      app.focus({ steal: true });
      win.focus();
      win.webContents.focus();
      await wait(250);
      for (const type of ["mouseDown", "mouseUp"])
        win.webContents.sendInputEvent({ type, x: state.x, y: state.y, button: "left", clickCount: 1 });
    } else controller.abort();
    assert.equal((await answer).response, mode === "approve" ? 1 : 0);
    clearTimeout(timer);
    console.log(mode, "passed");
  }
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
