import assert from "node:assert/strict";
import test from "node:test";
import { clearForgottenEnvironment, endSshSession } from "./remote-sessions.mjs";
import { createServerInstall } from "./server-install.mjs";

const environmentId = "remote-environment";
const name = "omb_session_8799_remoteenviro";
const entry = { id: "saved", origin: "http://127.0.0.1:47555", ssh: { target: "box", localPort: 47555, remotePort: 8799, environmentId } };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
function fixture() {
  const data = new Map([[name, "our-session"], ["omb_session_8799_other", "another-session"]]);
  const calls = [];
  const events = [];
  let signedIn = true;
  const cookieStore = {
    async get({ url, name }) {
      assert.equal(url, entry.origin);
      return [...data].filter(([key]) => !name || name === key).map(([name, value]) => ({ name, value }));
    },
    async remove(origin, key) { assert.equal(origin, entry.origin); assert.equal(key, name); data.delete(key); },
  };
  const options = {
    tunnels: { ready: async (id, timeout) => id === entry.id && timeout === 5000 },
    cookies: () => cookieStore, ownEnvironmentId: async () => "this-computer",
    async fetch(url, init) {
      assert.equal(new URL(url).origin, entry.origin);
      assert.equal(init.redirect, "error");
      assert.ok(init.signal instanceof AbortSignal);
      const path = new URL(url).pathname;
      calls.push(path);
      events.push(`http:${path}`);
      if (path === "/.well-known/openmausbot/environment") {
        assert.equal(init.headers, undefined);
        return json(200, { environmentId });
      }
      assert.equal(init.headers.cookie, name + "=our-session");
      if (path === "/api/auth/session") return signedIn ? json(200, { kind: "session", environmentId }) : json(401, {});
      assert.equal(path, "/api/auth/logout");
      assert.equal(init.method, "POST");
      signedIn = false;
      return json(200, { ok: true });
    },
  };
  return { options, data, calls, events };
}
const manifest = Buffer.from(JSON.stringify({
  name: "startupbot", version: "1.0.0", bin: { startupbot: "cli.js" },
  repository: { url: "https://github.com/tigerthong1102/MoonBot.git" },
})).toString("hex");
function verifiedClient(events, remove = async () => ({ code: 0 })) {
  return {
    async run(target, script, { onLine } = {}) {
      if (script.includes('fact user "$U"; fact version')) {
        events.push("ssh:ownership");
        for (const [key, value] of Object.entries({ user: "maus", version: "1.0.0", install_id: "", environment_id: environmentId, manifest })) {
          onLine?.(`@@fact ${key}=${value}`);
        }
        return { code: 0, stderr: "" };
      }
      events.push("ssh:remove");
      return remove(target, script);
    },
  };
}
test("revokes only the SSH environment's session, verifies the old credential, and clears only its cookie", async () => {
  const { options, data, calls } = fixture();
  assert.equal(await endSshSession(entry, options), true);
  assert.deepEqual(calls.slice(1), ["/api/auth/session", "/api/auth/logout", "/api/auth/session"]);
  assert.deepEqual([...data], [["omb_session_8799_other", "another-session"]]);
});
test("a signed-out target can be uninstalled while offline without touching another saved server", async () => {
  const { options, calls, data, events } = fixture();
  data.delete(name);
  options.tunnels = { ready: () => assert.fail("no target session to revoke"), stop() {} };
  const install = createServerInstall({ ...options, client: verifiedClient(events), environments: () => [entry] });
  assert.deepEqual(await install.uninstall(entry.id), { ok: true });
  assert.deepEqual(calls, []);
  assert.deepEqual(events, ["ssh:ownership", "ssh:remove"]);
  assert.equal(data.get("omb_session_8799_other"), "another-session");
});
test("an older saved SSH entry identifies its cookie through its own authenticated tunnel", async () => {
  const { options, data } = fixture();
  const legacy = { ...entry, ssh: { ...entry.ssh } };
  delete legacy.ssh.environmentId;
  assert.equal(await endSshSession(legacy, options), true);
  assert.equal(data.get("omb_session_8799_other"), "another-session");
});
test("a lost logout acknowledgement is reconciled by reading the same session on a single retry", async () => {
  const { options, calls, data } = fixture();
  const fetch = options.fetch;
  options.fetch = async (url, init) => {
    const response = await fetch(url, init);
    if (url.endsWith("/logout")) throw new Error("lost acknowledgement");
    return response;
  };
  assert.equal(await endSshSession(entry, options), true);
  assert.equal(calls.filter(path => path.endsWith("/logout")).length, 1);
  assert.equal(calls.filter(path => path.endsWith("/session")).length, 2);
  assert.equal(data.has(name), false);
});
test("a changed destination or replacement session stays intact", async () => {
  const { options, data, calls } = fixture();
  data.set("omb_session_8799_different", "other-target");
  await assert.rejects(endSshSession({ ...entry, ssh: { ...entry.ssh, environmentId: "different" } }, options));
  assert.equal(calls.length, 1);
  await assert.rejects(endSshSession({ ...entry, origin: "https://example.test" }, options));
  assert.equal(calls.length, 1);
  const fetch = options.fetch;
  options.fetch = async (url, init) => {
    if (url.endsWith("/logout")) data.set(name, "replacement");
    return fetch(url, init);
  };
  await assert.rejects(endSshSession(entry, options), /session changed/);
  assert.equal(data.get(name), "replacement");
});
test("an unverified sign-out blocks SSH shutdown after two attempts", async () => {
  const { options, data, events } = fixture();
  const fetch = options.fetch;
  let attempts = 0;
  options.fetch = (url, init) => {
    if (url.endsWith("/logout")) { attempts++; return json(503, {}); }
    return fetch(url, init);
  };
  const install = createServerInstall({ ...options, environments: () => [entry], client: verifiedClient(events, () => assert.fail("destructive SSH ran before logout was verified")) });
  assert.deepEqual(await install.uninstall(entry.id), { ok: false, problem: "sign-out" });
  assert.equal(attempts, 2);
  assert.equal(events[0], "ssh:ownership");
  assert.equal(events.includes("ssh:remove"), false);
  assert.equal(data.get(name), "our-session");
});
test("a failed SSH removal keeps the saved entry signed out and permits an explicit uninstall retry", async () => {
  const { options, data, calls, events } = fixture();
  let runs = 0, stopped = 0;
  options.tunnels.stop = () => { stopped++; };
  const client = verifiedClient(events, async () => { assert.equal(data.has(name), false); return { code: ++runs === 1 ? 255 : 0, stderr: "" }; });
  const install = createServerInstall({ ...options, client, environments: () => [entry] });
  assert.equal((await install.uninstall(entry.id)).signedOut, true);
  assert.equal(stopped, 0);
  assert.ok(events.indexOf("ssh:ownership") < events.indexOf("http:/api/auth/logout"));
  assert.ok(events.indexOf("http:/api/auth/logout") < events.indexOf("ssh:remove"));
  assert.deepEqual(await install.uninstall(entry.id), { ok: true });
  assert.equal(stopped, 1);
  assert.equal(calls.filter(path => path.endsWith("/logout")).length, 1);
  assert.equal(data.get("omb_session_8799_other"), "another-session");
});

test("ordinary server removal reports an unreachable logout, while completed SSH sign-out avoids a second request", async () => {
  for (const sessionEnded of [false, true]) {
    const calls = [];
    const session = {
      async fetch() { calls.push("logout"); throw new Error("unreachable"); },
      async clearStorageData({ origin, storages }) {
        assert.equal(origin, entry.origin);
        assert.deepEqual(storages, ["localstorage", "indexdb", "serviceworkers", "cachestorage"]);
        calls.push("clear");
      },
    };
    await clearForgottenEnvironment({ origin: entry.origin, session, sessionEnded, log() {}, warn: () => calls.push("warn") });
    assert.deepEqual(calls, sessionEnded ? ["clear"] : ["logout", "warn", "clear"]);
  }
});

test("refuses overlapping uninstall and pairing while the first credential decision is in flight", async () => {
  const { options, events } = fixture();
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const jar = options.cookies();
  let reads = 0;
  options.cookies = () => ({ ...jar, async get(query) { if (++reads === 1) await pending; return jar.get(query); } });
  options.tunnels.stop = () => {};
  const install = createServerInstall({ ...options, client: verifiedClient(events), environments: () => [entry] });
  const first = install.uninstall(entry.id);
  assert.deepEqual(await install.uninstall(entry.id), { ok: false, problem: "busy" });
  assert.equal(install.start({ target: "box" }).failure.code, "busy");
  finish();
  assert.deepEqual(await first, { ok: true });
});
