// Interactive desktop fixture: pnpm exec electron scripts/testing/twin-review-window.cjs
// Opens synthetic windows only. No Inbox account or provider is involved.
const { app, BrowserWindow, screen } = require("electron");
const assert = require("node:assert/strict");
const { mkdtempSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { skinChrome } = require("../../electron/skin-overlay.cjs");
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
app.setPath("userData", mkdtempSync(join(tmpdir(), "twin-review-")));
app.whenReady().then(async () => {
  const { showInboxReview } = await import("../../electron/twin-inbox-review-window.mjs");
  const parent = new BrowserWindow({ title: "Synthetic Twin test" });
  parent.center();
  for (const mode of ["clip", "approve", "abort"]) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 10000);
    const skin = mode === "approve" ? "daylight" : mode === "abort" ? "atelier" : "midnight";
    const answer = showInboxReview(parent, {
      signal: controller.signal, message: "Synthetic Twin review", detail: "שלום fixture <img src=x>\n".repeat(8),
      buttons: ["Cancel", "Approve fixture"],
    }, skin);
    const win = BrowserWindow.getAllWindows().find(w => w !== parent);
    for (let i = 0; i < 60; i++) {
      await wait(60);
      if (await win.webContents.executeJavaScript('document.querySelector("pre")?.textContent.length > 0 && !document.querySelectorAll("button")[1].disabled')) break;
    }
    const read = () => win.webContents.executeJavaScript(`(() => {
      const button = document.querySelectorAll("button")[1], box = button.getBoundingClientRect();
      return { disabled: button.disabled, x: Math.round(box.x + 10), y: Math.round(box.y + 10), images: document.images.length };
    })()`);
    const { color } = skinChrome(skin);
    const rgb = color.slice(1).match(/../g).map(value => parseInt(value, 16)).join(", ");
    assert.equal(await win.webContents.executeJavaScript("getComputedStyle(document.body).backgroundColor"), "rgb(" + rgb + ")");
    const type = await win.webContents.executeJavaScript(`[getComputedStyle(document.body).fontFamily,
      getComputedStyle(document.querySelector("pre")).fontSize, getComputedStyle(document.querySelector("h1")).fontSize]`);
    assert.equal(type[0].split(",")[0].replaceAll('"', ""), skin === "atelier" ? "system-ui" : "Geist Variable");
    if (skin !== "atelier") assert.ok(await win.webContents.executeJavaScript(
      "Array.from(document.fonts).some(face => face.family.includes('Geist Variable') && face.status === 'loaded')"));
    assert.deepEqual(type.slice(1), ["13px", "20px"]);
    const state = await read();
    assert.equal(state.images, 0);
    assert.equal(state.disabled, false);
    if (mode === "clip") {
      win.setSize(350, 180);
      // Some window managers keep modal dialogs at their preferred size.
      // Zoom also exercises clipping at larger text sizes on these desktops.
      win.webContents.setZoomFactor(3);
      for (let i = 0; i < 50 && !(await read()).disabled; i++) await wait(60);
      const clipped = await win.webContents.executeJavaScript(`(() => {
        const button = document.querySelectorAll("button")[1];
        return { width: innerWidth, height: innerHeight, bottom: button.getBoundingClientRect().bottom, disabled: button.disabled };
      })()`);
      assert.ok(clipped.bottom > clipped.height && clipped.disabled, JSON.stringify(clipped));
      win.webContents.setZoomFactor(1);
    }
    if (mode === "approve") {
      app.focus({ steal: true });
      win.focus();
      win.webContents.focus();
      if (process.env.TWIN_REVIEW_X11_SMOKE === "1") {
        const { execFileSync } = require("node:child_process");
        const xid = String(win.getNativeWindowHandle().readUInt32LE());
        execFileSync("xdotool", ["windowactivate", "--sync", xid], { timeout: 3000 });
        execFileSync("xdotool", ["mousemove", "--window", xid, "24", "24", "click", "1"], { timeout: 3000 });
      }
      let focusedSamples = 0;
      for (let i = 0; i < 50; i++) {
        focusedSamples = win.isFocused() && await win.webContents.executeJavaScript("document.hasFocus()") ? focusedSamples + 1 : 0;
        if (focusedSamples >= 3) break;
        await wait(60);
      }
      assert.ok(win.isFocused() && await win.webContents.executeJavaScript("document.hasFocus()"),
        "The synthetic review needs a focused desktop window");
      const box = win.getContentBounds(), area = screen.getDisplayMatching(box).workArea;
      assert.ok(box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width &&
        box.y + box.height <= area.y + area.height, "The review must fit on the display");
      const target = await read();
      assert.equal(target.disabled, false);
      for (const type of ["mouseDown", "mouseUp"])
        win.webContents.sendInputEvent({ type, x: target.x, y: target.y, button: "left", clickCount: 1 });
    } else controller.abort();
    assert.equal((await answer).response, mode === "approve" ? 1 : 0);
    clearTimeout(timer);
    console.log(mode, "passed");
  }
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
