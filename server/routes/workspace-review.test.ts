import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { emptyReview, REVIEW_PATH, validReview } from "../../shared/workspace-review.ts";
import { denyReason } from "../../companion/src/routes.ts";
import { reviewRoutes } from "./workspace-review.ts";
import type { RouteContext } from "./pass.ts";

it("shares only a personal owner's explicit selections with an authenticated companion", async () => {
  const dir = mkdtempSync(join(tmpdir(), "workspace-review-"));
  let personal = true;
  const route = reviewRoutes(dir, () => personal);
  const admin = { kind: "loopback", desktopViewer: true, scopes: ["admin"] };
  const paired = { kind: "loopback", companionDevice: "paired", scopes: ["admin"] };
  async function call(auth: unknown, data?: unknown) {
    const headers = new Map();
    let result = { status: 0, body: emptyReview() };
    await route({
      path: REVIEW_PATH, method: data ? "POST" : "GET", auth,
      readBody: async () => data,
      res: { setHeader: (key: string, value: string) => headers.set(key, value) },
      json: (_: unknown, status: number, body: typeof result.body) => { result = { status, body }; },
    } as unknown as RouteContext);
    expect(headers.get("Cache-Control")).toContain("no-store");
    return result;
  }
  try {
    for (const auth of [{ ...admin, desktopViewer: false }, { ...admin, scopes: ["client"] },
      { kind: "session", via: "ticket", scopes: ["admin"], session: {} },
      { kind: "session", via: "cookie", scopes: ["admin"], session: { installation: {} } }]) {
      expect((await call(auth)).status).toBe(403);
    }
    for (const method of ["GET", "POST"]) {
      expect(denyReason({ path: REVIEW_PATH, method, authenticated: false })?.status).toBe(401);
      expect(denyReason({ path: REVIEW_PATH, method, authenticated: true })).toBeNull();
    }
    const initial = await call(admin);
    expect(initial.status).toBe(200);
    const persisted = statSync(join(dir, "workspace-review.json"));
    expect(persisted.isFile()).toBe(true);
    // Windows stat mirrors the writable attribute into every class. It does not expose NTFS ACLs.
    expect(persisted.mode & 0o777).toBe(process.platform === "win32" ? 0o666 : 0o600);
    const next = { ...initial.body, pins: [{ key: "group:g", label: "Group" }] };
    const results = await Promise.all([call(admin, next), call(paired, next)]);
    expect(results.map(x => x.status).sort()).toEqual([200, 409]);
    expect((await call(paired)).body.pins).toEqual(next.pins);
    personal = false;
    expect((await call(admin)).status).toBe(403);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("rejects unbounded or ambiguous data and capability fields", () => {
  const state = emptyReview();
  const note = { id: crypto.randomUUID(), text: "plain text", done: false };
  const pin = { key: "bot:b", label: "Bot" };
  expect(validReview({ ...state, pins: [pin], notes: [note] })).toBe(true);
  for (const change of [
    { owner: "other" }, { revision: "-".repeat(36) }, { notes: [note, note] }, { pins: [pin, pin] },
    { notes: [{ ...note, text: "x".repeat(2049) }] }, { notes: [{ ...note, text: "\ud800" }] },
    { notes: [{ ...note, approval: "allow" }] }, { pins: [{ ...pin, label: "a\u202eb" }] },
    { pins: [{ ...pin, key: "file:local" }] }, { pins: [{ ...pin, key: "bot:a\nb" }] },
    { notes: Array.from({ length: 24 }, () => ({ ...note, id: crypto.randomUUID(), text: "文".repeat(2048) })) },
  ]) expect(validReview({ ...state, ...change })).toBe(false);
});
