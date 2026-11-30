const { app, BrowserWindow, session, ipcMain, dialog } = require("electron");
const { readFileSync } = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const cfg = JSON.parse(readFileSync(process.argv.at(-1), "utf8"));
assert.equal(new URL(cfg.origin).hostname, "127.0.0.1");
assert.equal(new URL(cfg.local).hostname, "127.0.0.1");
assert.equal(new URL(cfg.desktopOrigin).hostname, "127.0.0.1");
process.env.STARTUPBOT_INBOX_ORIGIN = cfg.origin;
app.setPath("userData", path.join(cfg.scratch, "ui-profile"));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const pairingStatus = (key) =>
  `import("/inbox-i18n.js").then(({t}) => document.getElementById("twin-pair-status").textContent === t(${JSON.stringify(key)}))`;
async function until(win, js) {
  for (let i = 0; i < 120; i++) {
    const found = await win.webContents.executeJavaScript(js);
    if (found) return found;
    await delay(80);
  }
  const diagnose = await win.webContents.executeJavaScript(
    `JSON.stringify({lang:document.documentElement.lang,status:document.querySelector("#twin-pair-status")?.textContent,active:document.querySelectorAll("#twin-pair-active li").length,open:document.querySelector("#twin-pairing")?.open})`,
  );
  throw Error("UI timed out: " + js + " " + diagnose);
}
app
  .whenReady()
  .then(async () => {
    const { createPersonalInbox } = await import(path.join(cfg.root, "electron/personal-inbox-view.mjs"));
    const local = require(path.join(cfg.root, "electron/local-origin.cjs"));
    local.setLocalOrigin(cfg.desktopOrigin);
    const d = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(cfg.root, "electron/preload.cjs"),
        contextIsolation: true,
        sandbox: true,
        additionalArguments: ["--startupbot-personal-inbox", "--omb-local-origin=" + cfg.desktopOrigin],
      },
    });
    const b = new BrowserWindow({
      show: false,
      webPreferences: { partition: "temporary-review", contextIsolation: true, sandbox: true },
    });
    const mobile = new BrowserWindow({
      show: false,
      webPreferences: { partition: "temporary-revoke", contextIsolation: true, sandbox: true },
    });
    for (const [i, s] of [
      session.fromPartition("persist:startupbot-personal-inbox"),
      b.webContents.session,
      mobile.webContents.session,
    ].entries()) {
      await s.cookies.set({ url: cfg.origin, ...cfg.cookies[i], path: "/", secure: true, httpOnly: true });
    }
    const runtime = {};

    let dialogs = 0;
    dialog.showMessageBox = async () => {
      dialogs++;
      throw Error("Fingerprint confirmation must stay in desktop Settings");
    };
    for (const name of [
      "update:offered",
      "home:page",
      "home:updating",
      "desktop-analytics:read",
      "desktop-language:read",
    ])
      ipcMain.on(name, (e) => {
        e.returnValue = null;
      });
    createPersonalInbox({
      window: () => d,
      locale: () => "en",
      languageKey: () => "en",
      isLocal: () => local.isLocalSender({ sender: d.webContents }),
      localRuntime: () => runtime,
      localRequest: (p, init) =>
        fetch(cfg.local + p, { ...init, headers: { "x-openmausbot-desktop-owner": cfg.ownerToken } }),
    }).install(ipcMain, local.localOnly, (e) => {
      assert.equal(e.sender, d.webContents);
      assert.equal(e.senderFrame, e.sender.mainFrame);
    });
    await Promise.all([d.loadURL(cfg.desktopOrigin), b.loadURL(cfg.origin), mobile.loadURL(cfg.origin)]);
    await until(d, 'document.querySelector("summary")?.textContent');
    await until(b, 'document.getElementById("inbox")?.hidden === false');
    await until(mobile, 'document.getElementById("inbox")?.hidden === false');
    await d.webContents.executeJavaScript(
      'document.querySelector("summary").click();document.querySelector("details button").click()',
    );
    const staleCode = await until(d, 'document.querySelector("details label code")?.textContent');
    await d.webContents.executeJavaScript('document.querySelector("details button").click()');
    const code = await until(
      d,
      'document.querySelector("details label code")?.textContent !== ' +
        JSON.stringify(staleCode) + ' && document.querySelector("details label code")?.textContent',
    );
    const expectedFingerprint = await d.webContents.executeJavaScript(
      'document.querySelectorAll("details label code")[1].textContent',
    );
    assert.equal(
      await d.webContents.executeJavaScript(
        'document.querySelector("details").textContent.includes("Compare the full fingerprint")',
      ),
      true,
    );
    await b.webContents.executeJavaScript('document.querySelector("#twin-pairing summary").click()');
    await until(b, 'document.getElementById("twin-pairing").open');
    await b.webContents.executeJavaScript(
      'document.querySelector("#twin-pair-form input").value=' +
        JSON.stringify(code) +
        ';document.querySelector("#twin-pair-form").requestSubmit()',
    );
    assert.equal(
      await until(b, 'document.getElementById("twin-pair-fingerprint").textContent'),
      expectedFingerprint,
    );
    const blockedConfirmations = await d.webContents.executeJavaScript(
      '(async()=> (await Promise.allSettled([' +
        'window.ogb.personalInbox.confirmTwinPairing(), ' +
        'window.ogb.personalInbox.confirmTwinPairing(' + JSON.stringify(staleCode) + ', ' +
        JSON.stringify(expectedFingerprint) + '), ' +
        'window.ogb.personalInbox.confirmTwinPairing(' + JSON.stringify(code) + ', "mismatch")' +
        '])).map(result=>result.status))()',
    );
    assert.deepEqual(blockedConfirmations, ["rejected", "rejected", "rejected"]);
    await b.webContents.executeJavaScript('document.getElementById("twin-pair-confirm").click()');
    await until(b, pairingStatus("personalInbox.pairError"));
    await d.webContents.executeJavaScript('document.querySelectorAll("details button")[1].click()');
    if (cfg.dropSignResponse) {
      await until(d, 'document.querySelector("[role=status]").textContent.includes("Pairing unavailable")');
      await d.webContents.executeJavaScript('document.querySelectorAll("details button")[1].click()');
    }
    await until(d, 'document.querySelector("[role=status]").textContent.includes("Desktop confirmed")');
    assert.equal(dialogs, 0);
    await b.webContents.executeJavaScript('document.getElementById("twin-pair-confirm").click()');
    await until(b, 'document.querySelector("#twin-pair-active li")?.textContent');
    await mobile.webContents.executeJavaScript('document.querySelector("#twin-pairing summary").click()');
    await until(mobile, 'document.querySelector("#twin-pair-active button")?.textContent');
    await mobile.webContents.executeJavaScript(
      'document.querySelector("#twin-pair-form input").value=crypto.randomUUID();' +
        'document.querySelector("#twin-pair-form").requestSubmit()',
    );
    await until(mobile, pairingStatus("personalInbox.pairError"));
    await mobile.webContents.executeJavaScript('document.querySelector("#twin-pair-active button").click()');
    await until(mobile, pairingStatus("personalInbox.pairRevoked"));
    console.log(
      "Revoke receipt",
      await mobile.webContents.executeJavaScript(
        'JSON.stringify({lang:document.documentElement.lang,status:document.getElementById("twin-pair-status").textContent,remaining:document.querySelectorAll("#twin-pair-active li").length})',
      ),
    );
    await until(mobile, 'document.querySelector("#twin-pair-active li") === null');
    await b.webContents.executeJavaScript('window.dispatchEvent(new Event("focus"))');
    await until(b, 'document.querySelector("#twin-pair-active li") === null');
    const final = await b.webContents.executeJavaScript(
      '(async()=>({pairs:(await(await fetch("/api/twin-pairing")).json()).pairings.length,gate:(await fetch("/api/twin-auto-reply")).status}))()',
    );
    assert.deepEqual(final, { pairs: 0, gate: 404 });
    d.destroy();
    b.destroy();
    mobile.destroy();
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
