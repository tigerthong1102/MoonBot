import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { createTwinSourceGenerations } from "./desktop-twin-revocations.ts";
import { applyPendingWorkspaceRestore, commitPendingWorkspaceRestore, createWorkspaceBackup, stageWorkspaceBackup } from "./workspace-backup.ts";

const PASSWORD = "local test backup password";
it("keeps a cleared Twin source withdrawn after the original messages are restored", async () => {
  const root = mkdtempSync(join(tmpdir(), "twin-restore-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "config.json"), "{}");
  writeFileSync(join(root, "bots.json"), "[]");
  const db = new DatabaseSync(join(root, "messages.db"));
  db.exec("CREATE TABLE messages(thread_id TEXT,id TEXT,text TEXT,json TEXT); CREATE TABLE thread_state(thread_id TEXT PRIMARY KEY,active_leaf_id TEXT)");
  db.prepare("INSERT INTO messages VALUES(?,?,?,?)").run("thread", "row", "old answer", JSON.stringify({ id: "row", text: "old answer" }));
  const generations = createTwinSourceGenerations(join(root, "ai-twin"), () => undefined);
  const schema = "CREATE TABLE desktop_twin_sends(thread TEXT, pending TEXT); CREATE TABLE desktop_twin_threads(thread TEXT)";
  db.exec(schema);
  generations.install(db);
  expect(generations.current(db, "thread")).toBe(true);
  db.close();
  const backup = await createWorkspaceBackup(root, { password: PASSWORD });
  const live = new DatabaseSync(join(root, "messages.db"));
  generations.install(live);
  live.exec("DELETE FROM messages WHERE thread_id='thread'");
  live.close(); generations.close();
  const staged = await stageWorkspaceBackup(root, backup.path, { password: PASSWORD });
  commitPendingWorkspaceRestore(root, staged.id);
  expect(applyPendingWorkspaceRestore(root).restored).toBe(true);
  const restored = new DatabaseSync(join(root, "messages.db"));
  try {
    expect(restored.prepare("SELECT count(*) AS n FROM messages WHERE thread_id='thread'").get()?.n).toBe(1);
    restored.exec(schema);
    generations.install(restored);
    expect(generations.current(restored, "thread")).toBe(false);
  } finally { restored.close(); generations.close(); }
}, 60_000);

