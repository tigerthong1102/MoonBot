// Modified for StartupBot.
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

import { launchVerificationServer, runControlOmb, verificationServerArgs, verificationServerEnvironment } from "../scripts/control-omb.ts";
import { waitForExit } from "./testing/cleanup.ts";
import { waitForFixtureServer } from "./testing/fixture-health.ts";
import { hostTimeout } from "./testing/host-timeout.ts";

it("keeps an ACP partial reply in the transcript across graceful shutdown and restart", async () => {
  const fixture = await launchVerificationServer({}, undefined, undefined, undefined, undefined, undefined, ["cline"]);
  const { dataDir, url, logPath } = fixture.info;
  const port = Number(new URL(url).port);
  let server = fixture.child;
  let stopReceived = false;
  const shutdownTrace = () => readFileSync(logPath, "utf8").split(/\r?\n/).filter(line => line.startsWith("[acp-stop]")).slice(-5).join(", ");
  const start = async () => {
    stopReceived = false;
    // Node can persist thousands of compile-cache entries after emitting "exit" but before Windows reports process exit.
    const env = verificationServerEnvironment({ NODE_COMPILE_CACHE: "" }, dataDir, port);
    const log = openSync(logPath, "a", 0o600);
    // Windows child.kill("SIGTERM") terminates immediately without running Node's signal handlers.
    const bootstrap = `
      import { writeSync } from "node:fs";
      const trace = phase => writeSync(2, "[acp-stop] " + process.pid + " " + phase + "\\n");
      process.once("message", message => {
        if (message !== "stop") return;
        trace("requested");
        process.once("exit", code => trace("exit " + code));
        process.once("disconnect", () => trace("disconnected"));
        process.send("stopping", () => { if (process.connected) process.disconnect(); });
        if (!process.emit("SIGTERM")) throw new Error("Missing SIGTERM handler");
        trace("dispatched");
        setTimeout(() => trace("deadline elapsed"), 9000).unref();
      });
      process.channel?.unref();
      await import(${JSON.stringify(new URL("./index.ts", import.meta.url).href)});`;
    server = spawn(process.execPath, [...verificationServerArgs(env).slice(0, -1), "--input-type=module", "-e", bootstrap], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env, stdio: ["ignore", log, log, "ipc"],
    });
    closeSync(log);
    server.on("message", message => { if (message === "stopping") stopReceived = true; });
    await waitForFixtureServer(server, url, 30_000, () => "ACP restart");
  };
  const stop = async () => {
    if (server.connected) {
      server.send("stop");
      try {
        if (server !== fixture.child) {
          await expect.poll(() => stopReceived || server.exitCode !== null || server.signalCode !== null,
            { timeout: hostTimeout(10_000), interval: 50 }).toBe(true);
        }
      } finally {
        await waitForExit(server, { graceMs: hostTimeout(10_000) });
      }
    } else {
      await waitForExit(server, { signal: "SIGTERM" });
    }
  };
  const cli = (...args: string[]) => runControlOmb([...args, "--url", url]) as Promise<any>;
  try {
    await stop();
    const configPath = join(dataDir, "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    config.instances.cline.environment.FAKE_ACP_MODE = "stall-after-text";
    writeFileSync(configPath, JSON.stringify(config));
    await start();

    const { bot } = await cli("new-bot", "--name", "Shutdown probe");
    await cli("set-model", "--bot", bot.id, "--instance", "cline", "--model", "cline-default");
    await cli("send", "--bot", bot.id, "--task", bot.activeTaskId, "--text", "hello");
    await expect.poll(() => {
      try {
        return readFileSync(join(dataDir, "events", `${bot.activeTaskId}.ndjson`), "utf8")
          .includes('"delta":"half an answer, then silence"');
      } catch { return false; }
    }, { timeout: 15_000 }).toBe(true);

    await stop();
    expect(server.exitCode, `shutdown acknowledged=${stopReceived}, signal=${server.signalCode}, killed=${server.killed}, ${shutdownTrace()}`).toBe(0);
    expect(stopReceived).toBe(true);
    const db = new DatabaseSync(join(dataDir, "messages.db"), { readOnly: true });
    try {
      expect(db.prepare("SELECT text FROM messages WHERE thread_id = ? AND role = 'bot' AND kind = 'text' AND text = ?")
        .all(bot.activeTaskId, "half an answer, then silence")).toEqual([{ text: "half an answer, then silence" }]);
    } finally { db.close(); }

    await start();
    const transcript = await cli("messages", "--bot", bot.id, "--task", bot.activeTaskId, "--limit", "20");
    expect(JSON.stringify(transcript)).toContain("half an answer, then silence");
  } finally {
    try { await stop(); } finally { await fixture.close(); }
  }
}, hostTimeout(90_000));
