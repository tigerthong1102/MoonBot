import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
if (!process.versions.electron) {
  const binary = process.env.INBOX_FIXTURE_ELECTRON || require("electron");
  const profile = mkdtempSync(join(tmpdir(), "sb-inbox-resume-"));
  try {
    for (const phase of ["prepare", "resume"]) {
      const result = spawnSync(binary, ["--user-data-dir=" + profile, fileURLToPath(import.meta.url), phase], {
        stdio: "inherit", timeout: 45_000,
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, phase);
    }
  } finally {
    rmSync(profile, { recursive:true, force:true });
  }
} else {
  const { app, BrowserWindow, session } = require("electron");
  const { resumeInboxTransfers } = await import("../electron/inbox-transfer-recovery.mjs");
  app.dock?.hide();
  app.on("window-all-closed", () => {});
  app.whenReady().then(verify).then(() => app.exit(0), error => { console.error(error); app.exit(1); });

  async function verify() {
    const partition = "persist:test-inbox", base = "https://inbox.example.test";
    const store = session.fromPartition(partition);
    const marker = () => store.cookies.get({ url:base, name:"__Host-inbox-pending" });
    const calls = [], sent = [];
    store.protocol.handle("https", async request => {
      const { origin, pathname, search } = new URL(request.url);
      assert.equal(origin, base);
      calls.push(pathname + search);
      if (pathname === "/") return new Response(search ? '<script type="module" src="/inbox-resume.js"></script>' : "<body></body>",
        { headers:{"content-type":"text/html"} });
      if (/^\/inbox-[a-z]+\.js$/.test(pathname)) {
        const source = new URL("../cloudflare/control-plane/inbox/public" + pathname, import.meta.url);
        return new Response(readFileSync(source), { headers:{"content-type":"text/javascript"} });
      }
      if (pathname === "/api/me") return Response.json({id:"sender", filePartBytes:750000, fileRawBatchParts:4, fileAutoPublish:true});
      assert.equal(request.headers.get("x-inbox-sender"), "sender");
      if (pathname === "/api/rooms") return Response.json({ rooms:[{id:"team", state:"active", afterSeq:7}] });
      if (pathname.endsWith("/start")) {
        const manifest = await request.json();
        assert.equal(manifest.size, 3000004);
        assert.equal(manifest.hashes.length, 5);
        return Response.json({ received:[0,1,2,3] });
      }
      if (pathname.endsWith("/4")) {
        sent.push(await request.text());
        return Response.json({ok:true}, {headers:{"x-inbox-published":"1"}});
      }
      if (pathname.endsWith("/posts")) {
        sent.push((await request.json()).body);
        return Response.json({ok:true});
      }
      throw Error("Unexpected request " + pathname);
    });
    const win = new BrowserWindow({show:false, webPreferences:{partition, sandbox:true}});
    if (process.argv.at(-1) === "prepare") {
      await resumeInboxTransfers(win, base, partition);
      assert.deepEqual(calls, []);
      await win.loadURL(base + "/");
      const saved = await win.webContents.executeJavaScript(`(async () => {
        const {transferStore} = await import('/inbox-transfers.js');
        const store = transferStore({account:() => 'sender', warn:() => {}});
        const file = new File([new Uint8Array(3000000), 'tail'], 'report.pdf');
        const items = store.stage({id:'team', afterSeq:7}, [
          {nonce:crypto.randomUUID(), file}, {nonce:crypto.randomUUID(), body:'caption'},
        ]);
        if (!await items[0].saved) return false;
        const seen = [];
        async function recover() {
          await store.restore(() => [{id:"team", state:"active", afterSeq:7}], {
            entries: () => [],
            enqueue: (_room, _afterSeq, records) => seen.push(records.map(r => r.nonce)),
          }, () => null);
        }
        await recover();
        await recover();
        store.pause();
        await recover();
        return seen.length === 2 && seen.every(batch => batch.length === items.length &&
          items.every((item, i) => batch[i] === item.nonce));
      })()`);
      assert(saved, "An expired session must allow recovery on the next sign-in without requeuing on every refresh");
      await store.cookies.flushStore();
      assert.equal((await marker()).length, 1);
    } else {
      assert.equal((await marker()).length, 1);
      await resumeInboxTransfers(win, base, partition);
      for (let i = 0; i < 150 && (await marker()).length; i++) await wait(100);
      assert.deepEqual(sent, ["tail", "caption"]);
      assert.equal((await marker()).length, 0);
      assert.equal(win.isVisible(), false);
      assert(!calls.some(path => path.endsWith("/complete")));
      console.log("PASS · Electron restored the file and caption after restart and sent only the missing bytes.");
    }
    win.destroy();
  }
}
