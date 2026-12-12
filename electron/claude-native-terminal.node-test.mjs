import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { linuxClaudeTerminalPath, openClaudeTerminal } from "./claude-native-terminal.mjs";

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
