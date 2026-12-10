import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { AI_TWIN_LESSON_PAGE_PATH } from "../../shared/ai-twin.ts";
import { bindTwinProfileGuard, createTwinProfileTombstones } from "../ai-twin-profile-tombstones.ts";
import { createTwinSqliteMemory } from "../ai-twin-sqlite.ts";
import { createTwinLessonPageRoute } from "./ai-twin-lesson-page.ts";
import { createAiTwinRoutes } from "./ai-twin.ts";
import type { RouteContext } from "./table.ts";

function context(query: string, method = "GET") {
  const headers = new Map<string, string>();
  const ctx = {
    path: AI_TWIN_LESSON_PAGE_PATH, method, url: new URL(`http://localhost${AI_TWIN_LESSON_PAGE_PATH}${query}`),
    auth: {}, res: { setHeader: (key: string, value: string) => headers.set(key, value) },
    json: (_res: unknown, status: number, body: unknown) => ({ status, body }),
  } as unknown as RouteContext;
  return { ctx, headers };
}

it("requires a live owner and avoids exposing source locators", async () => {
  const twinId = randomUUID(), lessonId = randomUUID();
  const pages = vi.fn(() => ({ page: { items: [{ id: lessonId, question: "When?", answer: "Friday.", source: "owner" as const,
    origin: { thread: "private-thread", message: "private-message", digest: "a".repeat(64) }, updatedAt: 1 }], verificationPending: true as const }, current: () => true }));
  let owner = false;
  const route = createTwinLessonPageRoute({ owner: () => owner, blocked: () => false, pages });
  const { ctx, headers } = context(`?twinId=${twinId}&limit=10`);
  expect(await route(ctx)).toMatchObject({ status: 404 });
  expect(pages).not.toHaveBeenCalled();
  owner = true;
  const response = await route(ctx);
  expect(response).toMatchObject({ status: 200, body: { verificationPending: true, items: [{ id: lessonId, origin: "conversation" }] } });
  expect(JSON.stringify(response)).not.toContain("private-thread");
  expect(JSON.stringify(response)).not.toContain("private-message");
  expect(headers.get("cache-control")).toBe("private, no-store");
});

it("rejects stale authorization, ambiguous input and busy workspace", async () => {
  const twinId = randomUUID(), pages = vi.fn(() => ({ page: { items: [] }, current: () => false }));
  let blocked = false;
  const route = createTwinLessonPageRoute({ owner: () => true, blocked: () => blocked, pages });
  expect(await route(context(`?twinId=${twinId}`).ctx)).toMatchObject({ status: 409, body: { error: "twin_changed" } });
  expect(await route(context(`?twinId=${twinId}&limit=10&limit=20`).ctx)).toMatchObject({ status: 400 });
  expect(await route(context(`?twinId=${twinId}&limit=101`).ctx)).toMatchObject({ status: 400 });
  blocked = true;
  expect(await route(context(`?twinId=${twinId}`).ctx)).toMatchObject({ status: 409, body: { error: "twin_workspace_busy" } });
});

it("does not return a page when owner access is revoked during the final source check", async () => {
  let owner = true;
  const pages = () => ({ page: { items: [] }, current: () => { owner = false; return true; } });
  const route = createTwinLessonPageRoute({ owner: () => owner, blocked: () => false, pages });
  expect(await route(context(`?twinId=${randomUUID()}`).ctx)).toMatchObject({ status: 404 });
});

it("rejects a tampered cursor without reporting a server failure", async () => {
  const route = createTwinLessonPageRoute({ owner: () => true, blocked: () => false, pages: () => { throw new Error("Invalid Twin cursor"); } });
  expect(await route(context(`?twinId=${randomUUID()}&cursor=tampered`).ctx)).toMatchObject({ status: 400, body: { error: "invalid_twin_page" } });
});

it("never enables local memory pages on a non-desktop host", async () => {
  const pages = vi.fn(() => ({ page: { items: [] }, current: () => true }));
  const deps = { desktop: false, owner: () => true, blocked: () => false, lessonPages: pages, preview: {}, store: {} } as unknown as Parameters<typeof createAiTwinRoutes>[0];
  const { ctx, headers } = context(`?twinId=${randomUUID()}`);
  expect(await createAiTwinRoutes(deps)(ctx)).toMatchObject({ status: 404 });
  expect(headers.get("cache-control")).toBe("private, no-store");
  expect(pages).not.toHaveBeenCalled();
});

it("checks the source after constructing the response", async () => {
  let current = true;
  const item = { id: randomUUID(), get question() { current = false; return "When?"; }, answer: "Friday.", source: "owner" as const, updatedAt: 1 };
  const route = createTwinLessonPageRoute({ owner: () => true, blocked: () => false, pages: () => ({ page: { items: [item] }, current: () => current }) });
  expect(await route(context(`?twinId=${randomUUID()}`).ctx)).toMatchObject({ status: 409, body: { error: "twin_changed" } });
});

it("returns a bounded owner page over HTTP using the SQLite memory", async () => {
  const ledgerDb = new DatabaseSync(":memory:"), memoryDb = new DatabaseSync(":memory:");
  const ledger = createTwinProfileTombstones(ledgerDb, { expectedStoreId: randomUUID(), initialize: true, current: () => true });
  const memory = createTwinSqliteMemory(memoryDb, bindTwinProfileGuard(ledger, "fixture")), twinId = randomUUID();
  const twin = { id: twinId, revision: 1, name: "Twin", style: "", paused: false, creationId: randomUUID(), createdAt: 1, updatedAt: 1 };
  memory.initialize("fixture", twinId, 1, { schemaVersion: 3, owner: "desktop-owner", workspace: "fixture", creationEpoch: "initial", twin }, [
    { id: randomUUID(), question: "When?", answer: "Friday.", source: "owner", origin: "manual", updatedAt: 1 },
  ]);
  let owner = true;
  const route = createTwinLessonPageRoute({ owner: () => owner, blocked: () => false,
    pages: (_auth, input) => ({ page: memory.page("fixture", input.twinId, input.limit, () => owner, input.cursor), current: () => owner }) });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const ctx = { req, res, url, path: url.pathname, method: req.method ?? "GET", auth: {},
      json: (_res: unknown, status: number, body: unknown) => { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); } } as unknown as RouteContext;
    void route(ctx);
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test listener");
    const url = `http://127.0.0.1:${address.port}${AI_TWIN_LESSON_PAGE_PATH}?twinId=${twinId}&limit=1`;
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ items: [{ question: "When?", answer: "Friday.", origin: "manual" }] });
    owner = false;
    expect((await fetch(url)).status).toBe(404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    memoryDb.close(); ledgerDb.close();
  }
});
