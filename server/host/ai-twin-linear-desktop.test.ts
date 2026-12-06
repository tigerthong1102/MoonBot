import { expect, it, vi } from "vitest";
import type { Message } from "../store.ts";
import { createDesktopLinearHistory } from "./ai-twin-linear-desktop.ts";
import { twinEvidenceBatch } from "./ai-twin-evidence-checkpoints.ts";

function fixture(count = 2_205) {
  const messages: Message[] = Array.from({ length: count }, (_, index) => ({
    id: "m" + index, at: index, kind: "text", role: "bot", parentId: index ? "m" + (index - 1) : null, text: "Recorded.",
  }));
  const first = messages[0]!, last = messages.at(-1)!;
  first.role = last.role = "user";
  last.replyToId = first.id;
  const receipts = new Set([first.id, last.id]);
  const positions: number[] = [];
  const read = (cursor: { position: number }, limit: number) => {
    const end = cursor.position + limit;
    positions.push(cursor.position);
    return {
      messages: messages.slice(cursor.position, end),
      next: end < messages.length ? { source: "sqlite" as const, position: end } : undefined,
    };
  };
  let scan = createDesktopLinearHistory();
  const policy = { epoch: "epoch", version: "version", redaction: "policy", valid: true };
  const hydrate = vi.fn((leaf: string, ids: ReadonlySet<string>) => leaf === last.id ? messages.filter(row => ids.has(row.id)) : null);
  const prove = vi.fn((rows: readonly { id: string }[]) => rows.every(row => receipts.has(row.id)));
  function step(size = 160, batch = { ...twinEvidenceBatch(), remainingMessages: size }, saved = false) {
    const version = policy.version;
    const result = scan.check("thread", policy.epoch, version, policy.redaction, read, hydrate,
      prove, () => policy.valid && version === policy.version, batch, saved);
    expect(batch.remainingMessages).toBeGreaterThanOrEqual(0);
    return result;
  }
  function finish() {
    let result = step();
    for (let i = 0; i < 32 && result.status === "scanning"; i++) result = step();
    return result;
  }
  function restart() {
    scan.clear();
    scan = createDesktopLinearHistory();
  }
  return { messages, receipts, positions, policy, hydrate, prove, step, finish, restart };
}

it("checks every page within the supplied budget before hydrating a cross-page reply", () => {
  const f = fixture();
  f.messages[1]!.kind = "activity";
  expect(f.step()).toEqual({ status: "scanning" });
  expect(f.hydrate).not.toHaveBeenCalled();
  const result = f.finish();
  if (result.status !== "ready") throw new Error("Missing completed source");
  expect(result.path.map(line => line.id)).toEqual(["m0", "m2204"]);
  expect(result.fingerprints.map(row => row.id)).toEqual(["m0", "m2204"]);
  expect(f.positions.length).toBeGreaterThan(16);
  f.receipts.delete("m0");
  expect(f.step()).toEqual({ status: "denied" });
});

it.each(["epoch", "version", "redaction", "restart", "revocation"] as const)("discards partial proof after %s", field => {
  const f = fixture();
  expect(f.step().status).toBe("scanning");
  f.receipts.delete("m0");
  if (field === "restart") f.restart();
  else if (field === "revocation") {
    f.policy.valid = false;
    expect(f.step().status).toBe("scanning");
    f.policy.valid = true;
  } else f.policy[field] += "-changed";
  expect(f.finish().status).toBe("denied");
  expect(f.positions.filter(position => position === 0)).toHaveLength(2);
  expect(f.hydrate).not.toHaveBeenCalled();
});

it.each(["fork", "receipt", "oversize"] as const)("withholds output for a late %s", scenario => {
  const f = fixture();
  if (scenario === "fork") f.messages[2_000]!.parentId = "m0";
  else if (scenario === "receipt") f.messages[2_000]!.role = "user";
  else {
    for (const row of f.messages) { row.role = "user"; f.receipts.add(row.id); }
  }
  expect(f.finish().status).toBe(scenario === "receipt" ? "denied" : "too_large");
  expect(f.hydrate).not.toHaveBeenCalled();
});

it("withholds hydrated content when an external write invalidates the scan", () => {
  const f = fixture(32);
  f.hydrate.mockImplementationOnce(() => {
    f.policy.version += "-changed";
    return f.messages;
  });
  expect(f.step()).toEqual({ status: "scanning" });
  f.receipts.delete("m0");
  expect(f.finish().status).toBe("denied");
});

it("retains proof before a fresh start and hydrates only the new segment", () => {
  const f = fixture();
  f.messages[1_000] = { ...f.messages[1_000]!, kind: "compaction", role: "bot",
    compaction: { summary: "", firstKeptId: "", foldedThroughId: "m999", tokensBefore: 0, by: "person", fresh: true } };
  f.messages.at(-1)!.replyToId = f.messages[2_000]!.id;
  const result = f.finish();
  if (result.status !== "ready") throw new Error("Missing completed source");
  expect(result.fingerprints.map(row => row.id)).toEqual(["m0", "m2204"]);
  expect(result.path.map(row => row.id)).toEqual(["m2000", "m2204"]);
  expect(f.hydrate.mock.calls[0]?.[0]).toBe("m2204");
});

it.each(["activity", "options", "digest"] as const)("ignores private bot %s payloads and rejects marked or referenced payloads", kind => {
  const f = fixture();
  const marker = f.messages[128]!;
  marker.kind = kind;
  marker.text = "PRIVATE_MARKER_CONTENT";
  expect(JSON.stringify(f.finish())).not.toContain(marker.text);
  expect(f.step().status).toBe("ready");
  f.restart();
  marker.fromApp = { messageId: "external", title: "Other app" };
  expect(f.finish().status).toBe("too_large");
  delete marker.fromApp;
  f.restart();
  f.messages.at(-1)!.replyToId = marker.id;
  expect(f.finish().status).toBe("too_large");
});

it("pauses after two workspace writes interrupt progress and resumes only with a fresh proof", () => {
  const f = fixture();
  expect(f.step().status).toBe("scanning");
  f.policy.version += "-write1";
  expect(f.step().status).toBe("scanning");
  f.policy.version += "-write2";
  expect(f.step()).toEqual({ status: "workspace_changed" });
  expect(f.hydrate).not.toHaveBeenCalled();
  expect(f.finish().status).toBe("ready");
  expect(f.positions.filter(position => position === 0)).toHaveLength(3);
});

it("caps the combined receipt and hydration work of ready saved sources on one request", () => {
  const sources = Array.from({ length: 3 }, () => fixture(2_205));
  for (const source of sources) {
    for (const row of source.messages.slice(1, 1_000)) { row.role = "user"; source.receipts.add(row.id); }
    let result = source.step(4_000);
    for (let i = 0; i < 32 && result.status === "scanning"; i++) result = source.step(4_000);
    expect(result.status).toBe("ready");
    source.prove.mockClear();
    source.hydrate.mockClear();
  }
  const batch = twinEvidenceBatch();
  expect(sources.map(source => source.step(4_000, batch, true).status)).toEqual(["ready", "scanning", "scanning"]);
  expect(batch.remainingMessages).toBe(4_000 - 2 * 1_001);
  expect(sources.map(source => source.prove.mock.calls.length)).toEqual([1, 0, 0]);
  expect(sources.map(source => source.hydrate.mock.calls.length)).toEqual([1, 0, 0]);
});
