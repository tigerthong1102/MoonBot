import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createDesktopTwinProvenance } from "./desktop-twin-provenance.ts";

it("invalidates cached evidence when either connection writes or the database reopens", () => {
  const dir = mkdtempSync(join(tmpdir(), "twin-witness-"));
  const path = join(dir, "fixture.sqlite");
  let db = new DatabaseSync(path);
  const other = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE rows(value TEXT)");
    const proof = createDesktopTwinProvenance(() => db);
    const initial = proof.witness();
    expect(initial).toBeTruthy();
    expect(proof.witness()).toBe(initial);
    db.prepare("INSERT INTO rows VALUES (?)").run("one");
    const sameConnection = proof.witness();
    expect(sameConnection).not.toBe(initial);
    other.prepare("INSERT INTO rows VALUES (?)").run("two");
    const otherConnection = proof.witness();
    expect(otherConnection).not.toBe(sameConnection);
    db.close();
    db = new DatabaseSync(path);
    expect(proof.witness()).not.toBe(otherConnection);
  } finally {
    db.close();
    other.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
