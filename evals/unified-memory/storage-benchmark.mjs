import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const name = index => `CT${String(index).padStart(6, "0")}`;
const question = index => `Chứng từ mẫu ${name(index)} có số tiền bao nhiêu?`;
const key = text => text.normalize("NFC").toLowerCase().trim().replace(/[?.!？。！]+$/u, "").trim().replace(/\s+/gu, " ");
const percentile = (values, fraction) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * fraction) - 1] ?? null;

export function runStorageBenchmark(sizes = [80, 500, 1_000, 5_000, 10_000]) {
  if (!sizes.length || new Set(sizes).size !== sizes.length || sizes.some(size => !Number.isInteger(size) || size < 1 || size > 10_000)) throw new Error("invalid size");
  const directory = mkdtempSync(join(tmpdir(), "twin-storage-bench-"));
  const results = [];
  try {
    for (const size of sizes) {
      const file = join(directory, `fixture-${size}.sqlite`);
      const before = process.memoryUsage().rss;
      const database = new DatabaseSync(file);
      let fts = true;
      try {
        database.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE lessons(owner TEXT NOT NULL, id INTEGER NOT NULL, question TEXT NOT NULL, question_key TEXT NOT NULL, answer TEXT NOT NULL, PRIMARY KEY(owner,id)); CREATE UNIQUE INDEX lesson_exact ON lessons(owner,question_key);");
        try { database.exec("CREATE VIRTUAL TABLE lesson_fts USING fts5(question, content='lessons', content_rowid='rowid', tokenize='unicode61 remove_diacritics 0')"); }
        catch (error) { if (!/no such module: fts5/i.test(String(error))) throw error; fts = false; }
        const insert = database.prepare("INSERT INTO lessons(owner,id,question,question_key,answer) VALUES(?,?,?,?,?)");
        const index = fts ? database.prepare("INSERT INTO lesson_fts(rowid,question) VALUES(?,?)") : null;
        const started = performance.now();
        database.exec("BEGIN IMMEDIATE");
        for (let i = 0; i < size; i++) {
          const value = question(i), result = insert.run("fixture-owner", i, value, key(value), `Đáp án giả lập ${i}.`);
          index?.run(result.lastInsertRowid, value);
        }
        const other = insert.run("other-owner", 0, question(0), key(question(0)), "Bản ghi tài khoản khác.");
        index?.run(other.lastInsertRowid, question(0));
        database.exec("COMMIT");
        const insertMs = performance.now() - started;
        const exact = database.prepare("SELECT owner,id FROM lessons WHERE owner=? AND question_key=?");
        const search = fts ? database.prepare("SELECT l.owner,l.id FROM lesson_fts JOIN lessons l ON l.rowid=lesson_fts.rowid WHERE lesson_fts MATCH ? AND l.owner=? ORDER BY bm25(lesson_fts) LIMIT 10") : null;
        const exactMs = [], ftsMs = [];
        let exactCorrect = 0, ftsRetained = 0, ftsOwnerMismatch = false;
        const samples = Math.min(size, 100);
        for (let i = 0; i < samples; i++) {
          const wanted = Math.floor(i * size / samples);
          let start = performance.now();
          const found = exact.get("fixture-owner", key(question(wanted)));
          exactMs.push(performance.now() - start);
          if (found?.id === wanted) exactCorrect++;
          if (search) {
            start = performance.now();
            const hits = search.all(`"${name(wanted)}"`, "fixture-owner");
            ftsMs.push(performance.now() - start);
            if (hits.some(hit => hit.owner !== "fixture-owner")) ftsOwnerMismatch = true;
            if (hits.some(hit => hit.id === wanted)) ftsRetained++;
          }
        }
        const isolation = !ftsOwnerMismatch && exact.get("fixture-owner", key(question(0)))?.owner === "fixture-owner" &&
          exact.get("other-owner", key(question(0)))?.owner === "other-owner" && exact.get("missing-owner", key(question(0))) === undefined;
        const removed = database.prepare("SELECT rowid FROM lessons WHERE owner=? AND id=?").get("fixture-owner", 0);
        database.exec("BEGIN IMMEDIATE");
        if (fts) database.prepare("INSERT INTO lesson_fts(lesson_fts,rowid,question) VALUES('delete',?,?)").run(removed.rowid, question(0));
        database.prepare("DELETE FROM lessons WHERE owner=? AND id=?").run("fixture-owner", 0);
        database.exec("COMMIT");
        const deletedIndexRows = () => fts ? database.prepare("SELECT rowid FROM lesson_fts WHERE lesson_fts MATCH ?").all(`"${name(0)}"`).some(row => row.rowid === removed.rowid) : false;
        const indexedAfterDelete = deletedIndexRows();
        if (fts) database.exec("INSERT INTO lesson_fts(lesson_fts) VALUES('rebuild')");
        const noResurrection = !exact.get("fixture-owner", key(question(0))) && !indexedAfterDelete && !deletedIndexRows() &&
          exact.get("other-owner", key(question(0)))?.owner === "other-owner";
        const rssAfter = process.memoryUsage().rss;
        database.close();
        results.push({ size, samples, exactCorrect, ftsRetained: fts ? ftsRetained : null, ftsAvailable: fts, isolation, noResurrection,
          insertMs, exactMs: { p50: percentile(exactMs, 0.5), p95: percentile(exactMs, 0.95) },
          ftsMs: { p50: percentile(ftsMs, 0.5), p95: percentile(ftsMs, 0.95) },
          databaseBytes: statSync(file).size, rssBeforeBytes: before, rssAfterBytes: rssAfter });
      } catch (error) { try { database.close(); } catch {} throw error; }
    }
    return { provenance: "SYNTHETIC_LOCAL_SQLITE_LAB", node: process.version, results,
      limitations: "Single process and local disk; repeated synthetic templates; no application integration, authorization proof, migration, production load, network latency, peak RAM or cloud cost." };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(runStorageBenchmark(), null, 2));
}
