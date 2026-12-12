import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { linuxClaudeTerminalPath, openClaudeTerminal, readClaudeTerminalAccount } from "./claude-native-terminal.mjs";

test("opens a fixed Claude command without passing app credentials to the terminal launcher", async () => {
  const calls = [];
  const start = (exe, args, options) => {
    calls.push({ exe, args, options });
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("exit", 0));
    return child;
  };
  const env = { HOME: "/home/example", ANTHROPIC_API_KEY: "fixture", GITHUB_TOKEN: "fixture" };
  for (const [action, command] of [["open", "claude"], ["status", "claude auth status --text"], ["login", "claude auth login"], ["logout", "claude auth logout"]]) {
    assert.equal(await openClaudeTerminal(action, "darwin", start, env), true);
    const { exe, args, options } = calls.at(-1);
    assert.equal(exe, "/usr/bin/osascript");
    assert.ok(args[1].includes(JSON.stringify("cd ~ && " + command)));
    assert.equal(options.stdio, "ignore");
    assert.equal(options.env.GITHUB_TOKEN, undefined);
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
  }
  assert.equal(await openClaudeTerminal("login now", "darwin", start, env), false);
  assert.equal(calls.length, 4);
});


test("the Linux terminal can run Claude from nvm or a custom npm prefix without inheriting relative search paths", { skip: process.platform === "win32" }, t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "startupbot-claude-path-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const nvm = join(home, ".nvm/versions/node/v22/bin");
  const custom = join(home, "custom prefix/bin");
  for (const bin of [nvm, custom]) {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "startupbot-claude-test"), "#!/bin/sh\nprintf '%s' \"$1\"", { mode: 0o755 });
  }
  const config = join(home, ".npmrc");
  const cli = "startupbot-claude-test";
  const discover = () => execFileSync("/bin/sh", ["-c", "command -v " + cli], {
    env: { HOME: home, PATH: linuxClaudeTerminalPath(home) }, encoding: "utf8",
  }).trim();
  assert.equal(discover(), join(nvm, cli));
  rmSync(join(nvm, cli));
  writeFileSync(config, "prefix=\"${HOME}/custom prefix\"\n", { mode: 0o600 });
  assert.equal(discover(), join(custom, cli));
  chmodSync(custom, 0o777);
  assert.ok(!linuxClaudeTerminalPath(home).split(":").includes(custom));
  writeFileSync(config, "prefix=/tmp/arbitrary\n");
  assert.ok(!linuxClaudeTerminalPath(home).split(":").includes("/tmp/arbitrary/bin"));
});

test("local Claude status exposes only confirmed account details and never forwards app billing", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "startupbot-account-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  const cli = join(bin, process.platform === "win32" ? "claude.exe" : "claude");
  writeFileSync(cli, "");
  const check = (value, error = null) => readClaudeTerminalAccount((exe, args, options, done) => {
    assert.equal(exe, cli);
    assert.deepEqual(args, ["auth", "status", "--json"]);
    assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
    assert.equal(options.env.CLAUDE_CONFIG_DIR, undefined);
    done(error, JSON.stringify(value));
  }, process.platform === "win32" ? "win32" : "darwin", home, { HOME: home, ANTHROPIC_API_KEY: "fixture", CLAUDE_CONFIG_DIR: "fixture" });
  const user = { loggedIn: true, email: "test@example.org", subscriptionType: "max", extra: "ignored" };
  assert.deepEqual(await check(user), { authenticated: true, email: user.email, plan: "max" });
  assert.deepEqual(await check({ ...user, authMethod: "api_key" }), { authenticated: true, method: "api-key" });
  assert.deepEqual(await check({ ...user, loggedIn: false }, { code: 1 }), { authenticated: false });
  assert.deepEqual(await check({ ...user, subscriptionType: "unknown", email: "invalid" }), { authenticated: true });
  assert.equal(await check(user, { killed: true }), null);
  assert.equal(await check({}), null);
});
