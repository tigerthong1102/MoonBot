import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { expect, it } from "vitest";
import { openTwinProfileGuard } from "./ai-twin-profile-guard-file.ts";
import { createTwinSqliteMemory } from "./ai-twin-sqlite.ts";

it("opens a private ledger across restarts and fails closed if its marker is replaced", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-guard-file-"));
  const path = join(dir, "memory.db"), folder = join(dir, "private");
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true);
    const db = new DatabaseSync(path), memory = createTwinSqliteMemory(db, opened.guard), twinId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, []);
    expect(memory.profile("fixture")?.twinId).toBe(twinId);
    opened.close(); db.close();
    const reopened = openTwinProfileGuard(folder, "fixture");
    const secondDb = new DatabaseSync(path), second = createTwinSqliteMemory(secondDb, reopened.guard);
    expect(second.profile("fixture")?.twinId).toBe(twinId);
    const marker = join(folder, "profile-revocations.id");
    renameSync(marker, marker + ".old");
    writeFileSync(marker, randomUUID(), { mode: 0o600 });
    expect(() => second.profile("fixture")).toThrow("Twin deletion ledger unavailable");
    reopened.close(); secondDb.close();
    expect(() => openTwinProfileGuard(folder, "fixture")).toThrow("Twin deletion ledger unavailable");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("rejects a symlinked private directory and a missing existing ledger", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-guard-path-"));
  try {
    const real = join(dir, "real");
    const opened = openTwinProfileGuard(real, "fixture", true);
    opened.close();
    const link = join(dir, "link");
    symlinkSync(real, link, "dir");
    expect(() => openTwinProfileGuard(link, "fixture")).toThrow("Twin profile ledger files unavailable");
    rmSync(join(real, "profile-revocations.sqlite"));
    expect(() => openTwinProfileGuard(real, "fixture", true)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("keeps a revoked source blocked after restart even when it had no lessons", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-source-withdrawn-"));
  const folder = join(dir, "private"), path = join(dir, "memory.db"), twinId = randomUUID();
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true), db = new DatabaseSync(path);
    const memory = createTwinSqliteMemory(db, opened.guard);
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, []);
    expect(memory.forgetSource("fixture", twinId, 1, "owned-source", source => source === "owned-source")).toEqual({ revision: 2, removed: 0 });
    db.close(); opened.close();
    const reopened = openTwinProfileGuard(folder, "fixture"), nextDb = new DatabaseSync(path);
    const restored = createTwinSqliteMemory(nextDb, reopened.guard);
    const lesson = { id: randomUUID(), question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: { thread: "owned-source", message: "m", digest: "a".repeat(64) }, updatedAt: 1 };
    expect(() => restored.save("fixture", twinId, 2, lesson)).toThrow("Source access withdrawn");
    expect(restored.forgetSource("fixture", twinId, 2, "owned-source", () => true)).toEqual({ revision: 2, removed: 0 });
    nextDb.close(); reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("reports a stale restored database instead of claiming recovery is complete", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-stale-recovery-"));
  const folder = join(dir, "private"), path = join(dir, "memory.db"), snapshot = join(dir, "snapshot.db");
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true), db = new DatabaseSync(path);
    const memory = createTwinSqliteMemory(db, opened.guard), twinId = randomUUID(), lessonId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
    copyFileSync(path, snapshot);
    memory.forget("fixture", twinId, 1, lessonId);
    db.close(); opened.close();
    copyFileSync(snapshot, path);
    const reopened = openTwinProfileGuard(folder, "fixture"), restoredDb = new DatabaseSync(path);
    const restored = createTwinSqliteMemory(restoredDb, reopened.guard);
    expect(() => restored.exact("fixture", twinId, lesson.question)).toThrow("Twin profile generation mismatch");
    expect(() => restored.recover("fixture", () => true)).toThrow("Twin profile generation mismatch");
    restoredDb.close(); reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each([["before-ledger", "save"], ["after-ledger", "save"], ["before-ledger", "delete"], ["after-ledger", "delete"]])
  ("recovers an interrupted mutation after restart (%s, %s)", (point, operation) => {
  const dir = mkdtempSync(join(tmpdir(), "twin-recover-file-"));
  const folder = join(dir, "private"), path = join(dir, "memory.db");
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true);
    let failing = false;
    let db = new DatabaseSync(path);
    let memory = createTwinSqliteMemory(db, { ...opened.guard, advanceGeneration: (old, next, withdrawals, memoryId, digest) => {
      if (failing && point === "before-ledger") throw new Error("simulated interruption");
      opened.guard.advanceGeneration(old, next, withdrawals, memoryId, digest);
      if (failing && point === "after-ledger") throw new Error("simulated interruption");
    } });
    const twinId = randomUUID(), lessonId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
    failing = true;
    expect(() => operation === "save" ? memory.save("fixture", twinId, 1, { ...lesson, answer: "Monday." }) : memory.forget("fixture", twinId, 1, lessonId)).toThrow("simulated interruption");
    db.close(); opened.close();
    const reopened = openTwinProfileGuard(folder, "fixture");
    db = new DatabaseSync(path); memory = createTwinSqliteMemory(db, reopened.guard);
    expect(() => memory.exact("fixture", twinId, lesson.question)).toThrow("Twin mutation requires recovery");
    expect(memory.recover("fixture", () => true)).toBe(true);
    if (operation === "save") expect(memory.exact("fixture", twinId, lesson.question)?.answer).toBe("Monday.");
    else expect(memory.exact("fixture", twinId, lesson.question)).toBeUndefined();
    expect(memory.recover("fixture", () => true)).toBe(false);
    db.close(); reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each(["before-ledger", "after-ledger"])("recovers an interrupted initial migration after restart (%s)", point => {
  const dir = mkdtempSync(join(tmpdir(), "twin-recover-initial-"));
  const folder = join(dir, "private"), path = join(dir, "memory.db");
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true);
    let db = new DatabaseSync(path);
    let memory = createTwinSqliteMemory(db, { ...opened.guard, advanceGeneration: (old, next, withdrawals, memoryId, digest) => {
      if (point === "after-ledger") opened.guard.advanceGeneration(old, next, withdrawals, memoryId, digest);
      throw new Error("simulated interruption");
    } });
    const twinId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    expect(() => memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [])).toThrow("simulated interruption");
    db.close(); opened.close();
    const reopened = openTwinProfileGuard(folder, "fixture");
    db = new DatabaseSync(path); memory = createTwinSqliteMemory(db, reopened.guard);
    expect(() => memory.profile("fixture")).toThrow("Twin mutation requires recovery");
    expect(memory.recover("fixture", () => true)).toBe(true);
    expect(memory.profile("fixture")?.twinId).toBe(twinId);
    db.close(); reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32").each(["after-reserve", "before-ledger", "after-ledger"])("recovers after a writer is killed (%s)", point => {
  const dir = mkdtempSync(join(tmpdir(), "twin-recover-killed-"));
  const folder = join(dir, "private"), path = join(dir, "memory.db");
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true), db = new DatabaseSync(path);
    const memory = createTwinSqliteMemory(db, opened.guard), twinId = randomUUID(), lessonId = randomUUID();
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    const lesson = { id: lessonId, question: "When is delivery?", answer: "Friday.", source: "owner" as const, origin: "manual" as const, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [lesson]);
    db.close(); opened.close();
    const program = `
      import { DatabaseSync } from 'node:sqlite';
      import { openTwinProfileGuard } from './server/ai-twin-profile-guard-file.ts';
      import { createTwinSqliteMemory } from './server/ai-twin-sqlite.ts';
      const [folder, path, twinId, lessonId, point] = process.argv.slice(1);
      const opened = openTwinProfileGuard(folder, 'fixture');
      const db = new DatabaseSync(path);
      const guard = { ...opened.guard, reserveGeneration: (old, next, memoryId, digest, withdrawals, changeset) => {
        opened.guard.reserveGeneration(old, next, memoryId, digest, withdrawals, changeset);
        if (point === 'after-reserve') process.kill(process.pid, 'SIGKILL');
      }, advanceGeneration: (old, next, withdrawals, memoryId, digest) => {
        if (point === 'before-ledger') process.kill(process.pid, 'SIGKILL');
        opened.guard.advanceGeneration(old, next, withdrawals, memoryId, digest);
        process.kill(process.pid, 'SIGKILL');
      } };
      createTwinSqliteMemory(db, guard).save('fixture', twinId, 1,
        { id: lessonId, question: 'When is delivery?', answer: 'Monday.', source: 'owner', origin: 'manual', updatedAt: 2 });
    `;
    const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", program, folder, path, twinId, lessonId, point], { cwd: process.cwd(), encoding: "utf8", timeout: 15_000 });
    expect(child.signal, child.stderr).toBe("SIGKILL");
    const reopened = openTwinProfileGuard(folder, "fixture"), nextDb = new DatabaseSync(path);
    const restored = createTwinSqliteMemory(nextDb, reopened.guard);
    expect(() => restored.profile("fixture")).toThrow(point === "after-reserve" ? "Twin profile generation mismatch" : "Twin mutation requires recovery");
    expect(restored.recover("fixture", () => true)).toBe(true);
    expect(restored.exact("fixture", twinId, lesson.question)?.answer).toBe("Monday.");
    nextDb.close(); reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each(["memory", "ledger"])("finishes a reserved write across a short %s reader lock", async target => {
  const dir = mkdtempSync(join(tmpdir(), "twin-reader-"));
  const path = join(dir, "memory.db"), folder = join(dir, "private"), twinId = randomUUID();
  const opened = openTwinProfileGuard(folder, "fixture", true), db = new DatabaseSync(path);
  const signal = new Int32Array(new SharedArrayBuffer(4));
  let reader: Worker | undefined;
  try {
    const guard = { ...opened.guard, reserveGeneration(...args: Parameters<typeof opened.guard.reserveGeneration>) {
      Atomics.store(signal, 0, 1);
      Atomics.notify(signal, 0);
      opened.guard.reserveGeneration(...args);
    } };
    const memory = createTwinSqliteMemory(db, guard);
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, []);
    Atomics.store(signal, 0, 0);
    reader = new Worker(`
      const { parentPort, workerData } = require('node:worker_threads');
      const db = new (require('node:sqlite').DatabaseSync)(workerData.path);
      db.exec('BEGIN; SELECT count(*) FROM sqlite_master');
      parentPort.postMessage('locked');
      Atomics.wait(workerData.signal, 0, 0, 5000);
      Atomics.wait(workerData.signal, 0, 1, 100);
      db.close();
    `, { eval: true, workerData: { signal, path: target === "memory" ? path : join(folder, "profile-revocations.sqlite") } });
    await new Promise((resolve, reject) => { reader!.once("message", resolve); reader!.once("error", reject); });
    expect(memory.forgetSource("fixture", twinId, 1, "owned-source", () => true)).toEqual({ revision: 2, removed: 0 });
    expect(memory.profile("fixture")?.revision).toBe(2);
    expect(opened.guard.allowsSource(twinId, "owned-source")).toBe(false);
  } finally {
    if (reader) await reader.terminate();
    db.close(); opened.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("serializes concurrent writers without losing either owner's lesson", async () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-writers-"));
  const folder = join(dir, "private"), path = join(dir, "memory.db"), twinId = randomUUID();
  try {
    const opened = openTwinProfileGuard(folder, "fixture", true), db = new DatabaseSync(path);
    const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
    createTwinSqliteMemory(db, opened.guard).initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, []);
    db.close(); opened.close();
    const program = `
      import { DatabaseSync } from 'node:sqlite';
      import { randomUUID } from 'node:crypto';
      import { openTwinProfileGuard } from './server/ai-twin-profile-guard-file.ts';
      import { createTwinSqliteMemory } from './server/ai-twin-sqlite.ts';
      const [folder,path,twinId,name] = process.argv.slice(1);
      try {
        const opened = openTwinProfileGuard(folder,'fixture'), db = new DatabaseSync(path);
        createTwinSqliteMemory(db,opened.guard).save('fixture',twinId,1,
          { id:randomUUID(), question:'Question '+name+'?', answer:'Fixture answer.', source:'owner', origin:'manual', updatedAt:1 });
        db.close(); opened.close(); process.stdout.write('committed');
      } catch (error) {
        if (/locked|Twin changed|requires recovery|generation mismatch|reservation changed/i.test(String(error))) process.stdout.write('retry');
        else { process.stderr.write(String(error)); process.exitCode=1; }
      }
    `;
    const run = (name: string) => new Promise<{ name: string; result: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", program, folder, path, twinId, name], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"], timeout: 12_000 });
      let output = "", error = "";
      child.stdout.on("data", chunk => { output += String(chunk); });
      child.stderr.on("data", chunk => { error += String(chunk); });
      child.on("error", reject);
      child.on("exit", code => code === 0 ? resolve({ name, result: output }) : reject(new Error(error)));
    });
    const result = await Promise.all([run("A"), run("B")]);
    expect(result.map(item => item.result).sort()).toEqual(["committed", "retry"]);
    const retried = result.find(item => item.result === "retry")!.name;
    const reopened = openTwinProfileGuard(folder, "fixture"), finalDb = new DatabaseSync(path), memory = createTwinSqliteMemory(finalDb, reopened.guard);
    expect(memory.profile("fixture")?.revision).toBe(2);
    expect(memory.save("fixture", twinId, 2, { id: randomUUID(), question: `Question ${retried}?`, answer: "Fixture answer.", source: "owner", origin: "manual", updatedAt: 1 })).toBe(3);
    expect(memory.page("fixture", twinId, 10, () => true).items).toHaveLength(2);
    finalDb.close(); reopened.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 15_000);
