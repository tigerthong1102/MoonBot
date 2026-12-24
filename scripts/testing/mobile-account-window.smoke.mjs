// Standalone chat smoke for Electron. Uses isolated accounts, a local gateway,
// simulated HTTPS transport and a fixture provider. No external connections.
import { mkdtempSync, rmSync,readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, dialog } from "electron";
import nativeText from "../../electron/native-text.cjs";
import { createMobileAccountChatWindow } from "../../electron/mobile-account-chat-window.mjs";
import { startMobileFixture } from "./mobile-chat-fixture.mjs";

const outsideInvitation = process.argv.includes("--outside-invitation");
const browserRequired = outsideInvitation || process.argv.includes("--browser-required");
const deviceMode = browserRequired || process.argv.includes("--device");
const reportOnly = process.argv.includes("--plan-only");
const nativeMode = reportOnly || deviceMode || process.argv.includes("--email");
const language = process.argv.find(arg => arg.startsWith("--lang="))?.slice(7) ?? "vi";
const text = nativeText.createNativeText({ saved: language });
const origin = "https://mobile.example.test";
const profile = mkdtempSync(join(tmpdir(), "startupbot-account-smoke-"));
app.setPath("userData", profile);
app.on("quit", () => rmSync(profile, { recursive: true, force: true }));
async function smoke() {
  const fixture = await startMobileFixture({ mobileOrigin: origin, mobileReminderEditing:true });
  fixture.behavior.firstText = "Hello";
  fixture.behavior.lastText = ".";
  try {
    fixture.settings.mobileAccountChat = true;
    const historyPhoto = readFileSync(new URL("../../server/testing/fixtures/banner-metadata.jpg",import.meta.url)).toString("base64");
    const webThread = randomUUID();
    fixture.settings.browserTranscripts = {read(owner,query) {
      assert.equal(owner,"alice");
      if (query.photo==="00000000-0000-4000-8000-000000000001.jpg") return {jpeg:historyPhoto};
      if (query.thread===webThread) return {messages:[{id:"sample",role:"user",text:"Browser photo",photos:["00000000-0000-4000-8000-000000000001.jpg"]}]};
      return {threads:[{id:webThread,title:"Browser chat"}]};
    }};
    if (nativeMode && !reportOnly) {
      fixture.config.mobileModels = [{model:"fixture/alternate",maxOutput:37,maxPromptUsdPerMillion:0.5,maxOutputUsdPerMillion:2}];
      fixture.save();
    }
    fixture.grant("alice");
    const email = "alice@example.test";
    await fixture.call("/code", null, { email });
    const { token } = await (
      await fixture.call("/login", null, { email, otp: "12345678", client: "companion", desktopDrafts: "deny" })
    ).json();
    const request = async (path, body) => {
      const response = await fetch(fixture.url + "/api/" + path, {
        method: body ? "POST" : "GET",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: body && JSON.stringify(body),
      });
      assert.equal(response.status, 200, path);
      return response.json();
    };
    if (reportOnly) {
      fixture.settings.commercialOnly = true;
      fixture.settings.commercial = {
        accountReport(owner) {
          assert.equal(owner, "alice");
          const totals = {cost:300, input:60, output:9, tokens:69};
          return {
            commercial:{name:"Test plan",active:true,spendable:2700,pending:0,used:300},
            breakdown:[{source:"plan",...totals,models:[{model:fixture.config.model,...totals}]}],
          };
        },
      };
    }
    const [bot] = (await request("bots")).bots;
    const send = (text) =>
      request("bots/" + bot.id + "/messages", { threadId: bot.threadId, sendId: randomUUID(), text });
    if (reportOnly) assert.equal(bot, undefined);
    else await send("Phone before opening Mac");
    let failed = false;
    const code = "12AB34CD56";
    let approved = false;
    let attempts = 0, starts = 0;
    if (deviceMode) {
      const secret = "b".repeat(64);
      const grant = randomUUID();
      fixture.behavior.device = (path, body) => {
        if (path.endsWith("/start")) {
          starts++;
          assert.deepEqual(body, { email });
          return Response.json({ code, secret });
        }
        assert.ok(path.endsWith("/poll"));
        assert.deepEqual(body, { code, secret });
        if (!approved) return Response.json({}, { status: 202 });
        fixture.tokens.set(grant, { id: "alice", email, emailVerified: true });
        return Response.json({}, { headers: { "set-auth-token": grant } });
      };
    }
    const chat = createMobileAccountChatWindow(
      {
        STARTUPBOT_ACCOUNT_CHAT_ORIGIN: origin,
        ...(nativeMode ? { STARTUPBOT_ACCOUNT_CHAT_SIGN_IN: "email" } : { OMB_CONTROL_PLANE_URL: origin }),
      },
      () => {
        failed = true;
      },
      undefined,
      fixture.settings.accountOrigin,
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (String(url).startsWith(origin + "/")) {
        if (nativeMode) {
          assert.equal(init.redirect, "error");
          assert.equal(init.headers["x-startupbot-client"], "companion");
          assert.ok(!init.headers.authorization || init.headers.authorization.startsWith("Bearer sb_mobile_"));
        }
        if (browserRequired && url === origin + "/mobile/code") {
          attempts++;
          return Promise.resolve(Response.json({ error: outsideInvitation ? "not_invited" : "browser_required" }, { status: 403 }));
        }
        return originalFetch(fixture.url + url.slice(origin.length), init);
      }
      assert.ok(String(url).startsWith(fixture.url + "/"));
      return originalFetch(url, init);
    };
    if (!nativeMode)
      app.once("browser-window-created", (_event, window) => {
        // On macOS, Electron can report an occluded window as hidden even when isVisible() is true.
        if (process.argv.includes("--foreground")) window.webContents.setBackgroundThrottling(false);
        const partition = window.webContents.session;
        partition.protocol.handle("https", async (req) => {
          const url = new URL(req.url);
          if (url.origin !== origin) return Response.error();
          const headers = new Headers(req.headers);
          const cookies = await partition.cookies.get({ url: req.url });
          headers.set("cookie", cookies.map((c) => c.name + "=" + c.value).join("; "));
          if (req.method === "POST") headers.set("origin", origin);
          const response = await originalFetch(fixture.url + url.pathname + url.search, {
            method: req.method,
            headers,
            body: req.method === "POST" ? await req.text() : undefined,
            redirect: "error",
          });
          const cookie = response.headers.get("set-cookie");
          if (cookie) {
            const [name, value] = cookie.split(";")[0].split("=");
            assert.equal(name, "__Host-startupbot-mobile");
            await partition.cookies.set({
              url: origin,
              name,
              value,
              secure: true,
              httpOnly: true,
              path: "/",
              sameSite: "strict",
            });
          }
          return response;
        });
      });
    if (nativeMode) chat.applySkin("daylight");
    chat.open(
      {
        companionAccountToken: [...fixture.tokens.keys()][0],
        companionAccountUserId: "alice",
        companionAccountEmail: email,
      },
      language,
    );
    const [w] = BrowserWindow.getAllWindows();
    assert.equal(BrowserWindow.getAllWindows().length, 1);
    const js = (code) => w.webContents.executeJavaScript(code);
    async function check(name, test) {
      for (let i = 0; i < 70 && !failed; i++) {
        await delay(200);
        if (await test()) {
          console.log(name, "PASS");
          return;
        }
      }
      throw Error(name);
    }
    if (nativeMode) {
      await check("Standalone sign-in", () => js("document.querySelector('#login')?.hidden===false"));
      assert.equal(await js("document.documentElement.lang"), text.intlTag());
      assert.equal(await js("document.documentElement.dir"), text.language() === "fa" ? "rtl" : "ltr");
      for (const key of ["heading", "intro", "emailLabel", "terms", "send"]) {
        const label = await js(`document.getElementById("${key}").textContent`);
        assert.equal(label, text.t("native.accountChat." + key));
      }
      assert.equal(await js("document.querySelector('#saving').textContent"), text.t("native.accountChat.saving"));
      assert.equal(await js("document.querySelector('#save') === null && !document.querySelector('#consent').checked"), true);
      const layout = await js(`(() => {
        const form = document.getElementById("login");
        const items = ["heading", "intro", "emailLabel", "email", "loginButton"].map(id => document.getElementById(id));
        return {
          fonts: items.map(node => parseFloat(getComputedStyle(node).fontSize)),
          controls: items.slice(-2).map(node => node.getBoundingClientRect().height),
          fits: form.scrollWidth <= form.clientWidth + 1,
        };
      })()`);
      assert.deepEqual(layout.fonts, [17, 13, 15, 15, 15]);
      assert.equal(layout.fits, true);
      assert.ok(layout.controls.every(height => height >= 55));
      console.log("Account layout", layout.fonts.join("/"), "PASS");
      console.log("Account language " + text.language(), "PASS");
      await js("document.querySelector('#email').value='alice@example.test'");
      if (deviceMode) {
        await js(browserRequired ? "document.querySelector('#legacyCode').click()" : "document.querySelector('#loginButton').click()");
        await check("Device code shown", () => js(
          `!document.querySelector('#verify').hidden && !document.querySelector('#device').hidden &&
           document.querySelector('#deviceCode').textContent === "${code}" &&
           document.querySelector('#otp').hidden && !document.querySelector('#loginButton').disabled`,
        ));
        await js("document.querySelector('#loginButton').click()");
        await check("Waiting for approval", async () =>
          await js("document.querySelector('#status').textContent") === text.t("native.accountChat.devicePending") &&
          await js("document.querySelector('main').hidden && !document.querySelector('#loginButton').disabled"),
        );
        assert.equal(attempts, browserRequired ? 1 : 0);
        assert.equal(starts, 1);
        approved = true;
        await js("document.querySelector('#loginButton').click()");
      } else {
        await js("document.querySelector('#legacyCode').click()");
        await check("Code requested", () => js(
          "!document.querySelector('#verify').hidden && !document.querySelector('#otp').hidden && document.querySelector('#loginButton').disabled",
        ));
        await check("Sign in reacts to complete email codes and deletion", () => js(`
          (() => {
            const code = document.querySelector('#otp'), submit = document.querySelector('#loginButton');
            return ['1234567', '1234567x', '123456789', '01234567', '0123456', '12345678'].every(value => {
              code.value = value;
              code.dispatchEvent(new Event('input'));
              const complete = value === '01234567' || value === '12345678';
              return submit.disabled === !complete && (!complete || getComputedStyle(submit).fontWeight === '700');
            });
          })()
        `));
        await js("document.querySelector('#loginButton').click()");
      }
    }
    const visible = () => js("document.visibilityState === 'visible'");
    await check(nativeMode ? "Visible desktop account" : "Visible SSO page", visible);
    if (reportOnly) {
      const ready = () => js("document.querySelector('main').hidden && document.querySelector('#report[open] #reportBody summary') !== null");
      await check("Plan without a chat roster", ready);
      await js("document.querySelector('#reportBody summary').click()");
      const detail = await js("document.querySelector('#reportBody').innerText");
      assert.ok(detail.includes("Test plan") && detail.includes(fixture.config.model) && detail.includes("69"));
      await js("document.querySelector('#closeReport').click()");
      await check("Account toolbar without threads", () => js("!document.querySelector('#reportTitle').disabled && document.querySelector('#send').disabled"));
      await js("document.querySelector('#reportTitle').click()");
      await check("Reopened standalone balance", ready);
      assert.equal(fixture.generations.length, 0);
      chat.sync({});
      assert.ok(w.isDestroyed());
      console.log("Closed plan report on account change PASS");
      return;
    }
    await check("History on open", () =>
      js("document.querySelector('#transcript')?.innerText.includes('Phone before opening Mac')"),
    );
    if (nativeMode) {
      assert.ok(await js("document.querySelector('#sharing').hidden && document.querySelector('#preferences').getAttribute('aria-expanded') === 'false'"));
    }
    await js(
      "document.querySelector('#prompt').value = 'Draft on Mac';document.querySelector('#prompt').dispatchEvent(new Event('input'))",
    );
    if (deviceMode) {
      w.hide();
      await check("Background account", () => js("document.hidden"));
    }
    await send("Phone while Mac active");
    if (deviceMode) {
      w.show();
      w.focus();
      await check("Account restored", visible);
    }
    // Exercise real hide/restore first. Only then keep the foreground
    // fixture visible when macOS covers it during the planner checks.
    if (nativeMode && process.argv.includes("--foreground")) w.webContents.setBackgroundThrottling(false);
    await check("Live sync", () =>
      js("document.querySelector('#transcript').innerText.includes('Phone while Mac active')"),
    );
    assert.equal(await js("document.querySelector('#prompt').value"), "Draft on Mac");
    if (nativeMode) {
      assert.equal(await js("document.documentElement.dataset.skin"), "daylight");
      const background = () => js("getComputedStyle(document.body).backgroundColor");
      const day = await background();
      chat.applySkin("midnight");
      await check("Live desktop skin", async () =>
        await js("document.documentElement.dataset.skin === 'midnight'") && await background() !== day,
      );
      assert.equal(await js("document.querySelector('#prompt').value"), "Draft on Mac");
      assert.ok(await js("document.querySelector('#send').disabled && document.querySelector('#sharing').hidden && document.querySelector('#preferences .locked').checkVisibility()"));
      await js("document.querySelector('#preferences').click()");
      assert.ok(await js("document.querySelector('#send').disabled && !document.querySelector('#sharing').hidden && document.activeElement.id === 'consent'"));
      await js("document.querySelector('#preferences').click()");
      assert.ok(await js("document.querySelector('#sharing').hidden && !document.querySelector('#consent').checked && document.querySelector('#prompt').value === 'Draft on Mac'"));
      await js("document.querySelector('#preferences').click()");
      assert.equal(await js("document.querySelector('#preferences').title"), text.t("native.menu.settings"));
      await js("document.querySelector('#consent').click()");
      assert.ok(await js("document.querySelector('#sharing').hidden && !document.querySelector('#send').disabled && !document.querySelector('#preferences .locked').checkVisibility()"));
      await js("document.querySelector('#preferences').click(); document.querySelector('#consent').click()");
      assert.ok(await js("document.querySelector('#send').disabled"));
      await js("document.querySelector('#consent').click()");
      console.log("Sharing can be withdrawn before sending PASS");
      const editPrompt = (value) => js(
        `document.querySelector('#prompt').value = ${JSON.stringify(value)};document.querySelector('#prompt').dispatchEvent(new Event('input'))`,
      );
      const oversized = "é".repeat(4097);
      await editPrompt(oversized);
      await js("document.querySelector('#send').click()");
      await check("Message size notice", async () =>
        (await js("document.querySelector('#status').innerText")) === text.t("native.accountChat.tooLong"),
      );
      assert.equal(await js("document.querySelector('#prompt').value"), oversized);
      assert.equal(fixture.generations.length, 2);
      await editPrompt("Draft on Mac");
    }
    await js("document.querySelector('#send').click()");
    await check("Mac to phone", async () =>
      (await request("threads/" + bot.threadId + "/messages")).messages.some((m) => m.text === "Draft on Mac"),
    );
    assert.equal(fixture.generations.length, 3);
    fixture.ledger.db.prepare(`INSERT INTO mobile_byok_usage
      (owner,id,created,model,keyHash,reserved,provider,streamEvidence) VALUES (?,?,?,?,?,?,?,?)`)
      .run("alice",randomUUID(),0,"pending-fixture","private",20122,"openai-direct",
        JSON.stringify({schema:"openai-unverified-v3",usage:{input:105,output:6}}));
    if (nativeMode) {
      await check("Ready for next turn", () => js("!document.querySelector('#refresh').disabled"));
      await js("document.querySelector('#reportTitle').click()");
      await check("Account model breakdown", () =>
        js("document.querySelector('#report[open] #reportBody details summary') !== null"));
      await js("document.querySelector('#reportBody summary').click()");
      const wallet = fixture.ledger.summary("alice");
      assert.equal(wallet.usage.input,60);
      assert.equal(wallet.usage.output,9);
      const report = await js("document.querySelector('#reportBody').innerText");
      assert.ok(report.includes(fixture.config.model));
      assert.ok(report.includes(text.t("native.accountChat.reportTokens")));
      assert.ok(report.includes("69"));
      assert.ok(report.includes("pending-fixture"));
      assert.ok(report.includes("111"));
      await js("document.querySelector('#closeReport').click()");
      await check("Balance closed", () => js("!document.querySelector('#report').open && !document.querySelector('#reportBody').textContent"));
      assert.equal(fixture.generations.length, 3);
      const openTools = async () => {
        await check("Tools ready", () => js("!document.getElementById('toolsTitle').disabled"));
        await js("document.getElementById('toolsTitle').click(); document.getElementById('conversationTools').open=true");
        await check("Conversation actions", () => js("document.getElementById('tools').open && !document.getElementById('chatModel').disabled"));
      };
      await openTools();
      await js("document.getElementById('webHistory').open=true");
      await check("Web conversation visible",()=>js("document.querySelector('#webHistoryRows button')?.textContent==='Browser chat'"));
      await js("document.querySelector('#webHistoryRows button').click()");
      await check("Browser photo decoded on desktop",()=>js("document.querySelector('#webHistoryRows img')?.naturalWidth===12 && document.querySelector('#webHistoryRows p')?.textContent==='Browser photo'"));
      await js("document.getElementById('webHistory').open=false");
      await check("Collapse removes private contents",()=>js("!document.getElementById('webHistoryRows').childElementCount"));
      await js("document.getElementById('query').value='Phone while Mac active'; document.getElementById('findChat').requestSubmit()");
      await check("Search found the phone message", () => js("document.querySelector('#hits li button')!==null"));
      await js("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('denied')}}}); document.getElementById('copyChat').click()");
      await check("Selectable transcript when clipboard access is denied", () => js("!document.getElementById('manualCopy').hidden && document.getElementById('manualCopy').value.includes('Draft on Mac')"));
      await js("document.getElementById('chatTitle').value='Shared notes';document.getElementById('renameChat').requestSubmit()");
      await check("Renamed on the phone session",async () =>
        (await request("bots")).bots.some(row => row.tasks.some(task => task.threadId === bot.threadId && task.title === "Shared notes")));
      await openTools();
      await js("document.getElementById('pin').click()");
      await check("Pinned on the phone session",async () =>
        (await request("bots")).bots.some(row => row.tasks.some(task => task.threadId === bot.threadId && task.pinned)));
      await openTools();
      await js("document.getElementById('conversationTools').open=false; document.getElementById('reminderPanel').open=true");
      await check("Today loaded", () => js("document.querySelector('#todayList li')!==null"));
      await js("document.getElementById('reminderTitle').value='Inventory';document.getElementById('reminderTime').value='08:00';document.getElementById('reminderForm').requestSubmit()");
      await check("Reminder created", () => js("document.querySelector('#reminderList li')?.textContent.includes('Inventory')"));
      const initial = (await request("reminders")).reminders[0];
      assert.equal(initial.title,"Inventory");
      await js("document.querySelector('#reminderList button').click();document.querySelector('#reminderList input').value='Quarterly report';document.querySelector('#reminderList form').requestSubmit()");
      await check("Reminder edited", () => js("document.querySelector('#reminderList li')?.textContent.includes('Quarterly report')"));
      const edited = (await request("reminders")).reminders[0];
      assert.equal(edited.id,initial.id);
      assert.equal(edited.title,"Quarterly report");
      const next = new Date(edited.nextAt).toLocaleString(text.intlTag());
      assert.ok((await js("document.getElementById('reminderList').textContent")).includes(next));
      console.log("Next reminder matches the phone session PASS");
      assert.equal(edited.timeZone,initial.timeZone);
      await js("document.querySelector('#reminderList li button:last-child').click();document.querySelector('#reminderList li button:last-child').click();document.getElementById('aiRoutinePanel').open=true");
      await check("Removal cancelled and schedule editor ready", () => js("!document.querySelector('#reminderList [role=status]').textContent && document.getElementById('aiRoutinePanel').open && !document.getElementById('toolStatus').textContent"));
      await js(`
        document.getElementById('reminderPanel').open=false;
        document.getElementById('aiPrompt').value='Test sales summary';
        document.getElementById('aiTime').value='09:00';
        document.getElementById('aiRuns').value='2';
        window.confirm=message=>{window.reviewed=message;return false};
        document.getElementById('aiRoutineForm').requestSubmit()
      `);
      await check("Review before schedule activation", () => js("Boolean(window.reviewed) && !document.getElementById('tools').hasAttribute('aria-busy')"));
      const schedules = async () => (await request("ai-routines/list",{account:"alice"})).schedules;
      assert.equal((await schedules()).length,0);
      assert.ok((await js("window.reviewed")).includes(fixture.config.model));
      await js("window.confirm=()=>true;document.getElementById('aiRoutineForm').requestSubmit()");
      await check("Schedule visible after confirmation", () => js("document.querySelector('#aiRoutineList li button')!==null"));
      const [schedule]=await schedules();
      assert.equal(schedule.remaining,2);
      assert.equal(schedule.active,1);
      const cap = new Intl.NumberFormat(text.intlTag(),{style:"currency",currency:"USD",maximumFractionDigits:6}).format(schedule.cap/1e6);
      assert.ok((await js("document.getElementById('aiRoutineList').textContent")).includes(cap));
      console.log("Schedule cap matches the phone session PASS");
      await js("delete window.confirm;document.querySelector('#aiRoutineList li button').click()");
      await check("Schedule stopped on the phone session", async () =>
        !(await schedules()).some(row=>row.active) && await js("!document.getElementById('tools').hasAttribute('aria-busy')"));
      assert.equal(fixture.generations.length,3);
      await js("document.getElementById('closeTools').click()");
      await check("Tools closed and form cleared", () => js("!document.getElementById('tools').open && !document.getElementById('reminderList').textContent && !document.getElementById('refresh').disabled"));
      await openTools();
      await js("document.getElementById('chatModel').value='fixture/alternate';document.getElementById('chooseModel').requestSubmit()");
      await check("Changed model without reusing sharing consent",()=>js("!document.getElementById('tools').open && !document.getElementById('consent').checked && !document.getElementById('refresh').disabled"));
      assert.ok((await request("bots")).bots.some(row=>row.tasks.some(task=>task.threadId===bot.threadId && task.modelSelection.model==="fixture/alternate")));
      await js("document.getElementById('preferences').click(); document.getElementById('consent').click()");
      fixture.config.managedLimits.dailyMicros = 1;
      fixture.save();
      await js(
        "document.querySelector('#prompt').value='Keep this draft';document.querySelector('#prompt').dispatchEvent(new Event('input'));document.querySelector('#send').click()",
      );
      const hasBudgetNotice = async () =>
        (await js("document.querySelector('#status').innerText")) === text.t("native.accountChat.budget");
      await check("Shared budget notice", hasBudgetNotice);
      await js("window.dispatchEvent(new Event('focus'))");
      await delay(750);
      assert.ok(await hasBudgetNotice());
      assert.equal(await js("document.querySelector('#prompt').value"), "Keep this draft");
      await js("document.querySelector('#create').click()");
      await check("New conversation isolated", () =>
        js(
          "!document.querySelector('#prompt').value && !document.querySelector('#consent').checked && !document.querySelector('#transcript').innerText",
        ),
      );
      assert.equal(fixture.generations.length, 3);
      fixture.config.managedLimits.dailyMicros = 1000000;
      fixture.save();
      fixture.behavior.delay = 20000;
      await js(`
        document.getElementById('prompt').value='Slow response for cancellation';
        document.getElementById('prompt').dispatchEvent(new Event('input'));
        document.getElementById('preferences').click();
        document.getElementById('consent').click();
        document.getElementById('send').click()
      `);
      await check("Desktop can stop its own pending reply", () => js("!document.getElementById('stopTurn').hidden && !document.getElementById('stopTurn').disabled && document.getElementById('refresh').disabled"));
      await js("document.getElementById('stopTurn').click()");
      await check("The interrupted turn settled in the window", () => js("document.getElementById('stopTurn').hidden && !document.getElementById('refresh').disabled"));
      const stopped = fixture.ledger.db.prepare("SELECT state FROM mobile_turns WHERE owner=? AND prompt=?").get("alice","Slow response for cancellation");
      assert.ok(["stopped","stopping","interrupted"].includes(stopped.state));
      assert.equal(fixture.generations.length,4);
      const previous = (await request("bots")).bots.flatMap(row=>row.tasks.map(t=>t.threadId));
      const ledgerUsage = fixture.ledger.summary("alice").usage;
      const nativeDialog = dialog.showMessageBox;
      let confirmed = false, prompts = 0;
      dialog.showMessageBox = async (parent,options) => {
        assert.equal(parent,w);
        assert.equal(options.defaultId,0);
        assert.equal(options.cancelId,0);
        assert.equal(options.buttons[0],text.t("native.common.cancel"));
        assert.equal(options.detail,text.t("mobileChat.eraseHistoryConfirm"));
        prompts++;
        return {response:confirmed ? 1 : 0};
      };
      try {
        await check("Ready for privacy controls", () => js("!document.getElementById('toolsTitle').disabled"));
        await js("document.getElementById('toolsTitle').click();document.getElementById('historyPrivacy').open=true; document.getElementById('eraseHistory').click()");
        await check("History erasure defaults to cancel", async () => prompts===1 && await js("document.getElementById('tools').open && !document.getElementById('tools').hasAttribute('aria-busy')"));
        assert.deepEqual((await request("bots")).bots.flatMap(row=>row.tasks.map(t=>t.threadId)),previous);
        confirmed=true;
        await js("document.getElementById('eraseHistory').click()");
        await check("Confirmed fixture erasure clears the desktop", async () => prompts===2 && await js("!document.getElementById('tools').open && !document.getElementById('refresh').disabled && !document.getElementById('consent').checked && !document.getElementById('transcript').textContent"));
        assert.ok((await request("bots")).bots.every(row=>row.tasks.every(t=>!previous.includes(t.threadId))));
        assert.equal((await request("reminders")).reminders[0].id,initial.id);
        assert.deepEqual(fixture.ledger.summary("alice").usage,ledgerUsage);
        assert.equal(fixture.generations.length,4);
        console.log("Second account session sees fresh history and keeps the reminder PASS");
      } finally { dialog.showMessageBox = nativeDialog; }
    }
    if (!nativeMode) {
      await js("if (!document.querySelector('#tools').open) document.querySelector('#tools > summary').click()");
      await js("document.querySelector('#usage > summary').click()");
      await check("Web account model breakdown", () => js("document.querySelector('#usageText details summary') !== null"));
      await js("document.querySelector('#usageText summary').click()");
      const content = await js("document.querySelector('#usageText').innerText");
      assert.ok(content.includes(fixture.config.model));
      assert.ok(content.includes("69"));
      assert.ok(content.includes("pending-fixture"));
      assert.ok(content.includes("111"));
      assert.equal(fixture.generations.length, 3);
    }
    chat.sync({});
    assert.ok(w.isDestroyed());
    console.log("Closed on account change PASS");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
    await fixture.close();
    app.exit(process.exitCode || 0);
  }
}
app
  .whenReady()
  .then(smoke)
  .catch((error) => {
    console.error(error.message);
    app.exit(1);
  });
