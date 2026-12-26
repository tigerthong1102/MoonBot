import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localFork, readRollout, searchRollouts } from "./local-codex-history.ts";

it("indexes only local metadata and forks the selected StartupBot cursor under the matching account and CWD", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omb-history-")));
  try {
    const sessions = join(root, "sessions");
    const year = join(sessions, "2026");
    mkdirSync(year, { recursive: true });
    const id = "12345678-1234-1234-1234-123456789abc";
    const file = join(year, "rollout-fixture.jsonl");
    const cwd = process.cwd();
    writeFileSync(file, JSON.stringify({ type: "session_meta", payload: { thread_id: id, cwd, git: { branch: "ledger" } } }) + '\n{"text":"private prompt"}\n');
    writeFileSync(join(year, "rollout-broken.jsonl"), "bad json");
    writeFileSync(join(root, "bots.json"), JSON.stringify([{ threadId: "old", tasks: [{ threadId: "current", resumeCursors: { localCodex: id } }] }]));
    expect(searchRollouts(sessions, "LEDGER")).toEqual({ results: [{ id, file, cwd, branch: "ledger" }], truncated: false });
    writeFileSync(join(year, "rollout-2000.jsonl"), JSON.stringify({ type: "session_meta", payload: { id, cwd, git: { branch: "old-copy" } } }));
    expect(searchRollouts(sessions).results.map(row => row.file)).toEqual([file]);
    expect(searchRollouts(sessions, "old-copy").results).toEqual([]);
    expect(searchRollouts(sessions, "private prompt").results).toEqual([]);
    expect(localFork(file, root, root, "current", "localCodex").id).toBe(id);
    expect(() => localFork(file, root, root, "current", "someoneElse")).toThrow(/do not own/);
    expect(() => localFork(file, root, root, "old", "localCodex")).toThrow(/do not own/);
    const other = join(root, "rollout-outside.jsonl");
    writeFileSync(other, "{}");
    expect(() => localFork(other, root, root)).toThrow(/current Codex account/);
    writeFileSync(file, JSON.stringify({ type: "session_meta", id, payload: { cwd: root } }));
    expect(() => localFork(file, root, root)).toThrow(/original working directory/);
    expect(readRollout(join(year, "rollout-broken.jsonl"))).toBe(null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("keeps user threads and recognises Codex background work in both metadata formats", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "startupbot-origins-")));
  const sessions = join(home, "sessions");
  mkdirSync(sessions);
  const id = "a2345678-1234-1234-1234-123456789abc";
  const file = join(sessions, "rollout-user.jsonl");
  const cwd = process.cwd();
  const write = (fields: object) => writeFileSync(file, JSON.stringify({
    type: "session_meta", payload: { id, cwd, git: { current_branch: " project " }, ...fields },
  }) + '\n{"type":"session_meta","payload":{"source":"internal"}}\n');
  try {
    for (const fields of [
      { source: "internal" }, { source: { subagent: { thread_spawn: {} } } },
      { source: { internal: "task" } }, { threadSource: " subAGENT " },
      { thread_source: "GUARDIAN_REVIEW" }, { thread_source: "memory_consolidation" },
    ]) {
      write(fields);
      expect(searchRollouts(sessions).results, JSON.stringify(fields)).toEqual([]);
      expect(() => localFork(file, home, home)).toThrow();
    }
    for (const fields of [
      {}, { thread_source: "automation" }, { source: "cli" }, { source: { subagent: {}, unknown: "" } },
      { source: "internal", threadSource: " User " }, { thread_source: "user", source: "subagent" },
    ]) {
      write(fields);
      expect(searchRollouts(sessions, "PROJECT").results).toEqual([{ id, cwd, branch: "project", file }]);
      expect(localFork(file, home, home).id).toBe(id);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
