import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  const home = mkdtempSync(join(tmpdir(), "startupbot-claude-path-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const nvm = join(home, ".nvm/versions/node/v22/bin");
  const custom = join(home, "custom prefix/bin");
  for (const bin of [nvm, custom]) {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "startupbot-claude-test"), "#!/bin/sh\nprintf '%s' \"$1\"", { mode: 0o755 });
  }
  for (const prefix of ["", custom]) {
    const PATH = linuxClaudeTerminalPath(home, [prefix, ".", "bin", "/workspace/node_modules/.bin"].join(":"));
    const parts = PATH.split(":");
    assert.ok(parts.includes(nvm));
    assert.ok(!parts.includes("/workspace/node_modules/.bin") && parts.every(p => p.startsWith("/")));
    assert.equal(execFileSync("/bin/sh", ["-c", "command -v startupbot-claude-test"], { env: { HOME: home, PATH }, encoding: "utf8" }).trim(), join(prefix || nvm, "startupbot-claude-test"));
  }
});
