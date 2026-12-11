import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { openClaudeTerminal } from "./claude-native-terminal.mjs";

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
