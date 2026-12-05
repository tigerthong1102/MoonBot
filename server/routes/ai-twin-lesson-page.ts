import { z } from "zod";
import { AI_TWIN_LESSON_PAGE_PATH } from "../../shared/ai-twin.ts";
import { TwinMemoryRevisionConflict, TwinMemoryRevoked, TwinMemoryVerificationPending, type createTwinSqliteMemory } from "../ai-twin-sqlite.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

type Page = ReturnType<ReturnType<typeof createTwinSqliteMemory>["page"]>;
export type TwinLessonPages = (auth: RequestAuth, input: { twinId: string; limit: number; cursor?: string }) => {
  page: Page;
  // Must revalidate the actual live owner, source snapshot and relevant grants.
  current: () => boolean;
};

export function createTwinLessonPageRoute(deps: { owner: (auth: RequestAuth) => boolean; blocked: () => boolean; pages: TwinLessonPages }): RouteHandler {
  return async ctx => {
    if (ctx.path !== AI_TWIN_LESSON_PAGE_PATH) return PASS;
    ctx.res.setHeader("cache-control", "private, no-store");
    if (!deps.owner(ctx.auth)) return ctx.json(ctx.res, 404, { error: "not_found" });
    if (ctx.method !== "GET") { ctx.res.setHeader("allow", "GET"); return ctx.json(ctx.res, 405, { error: "method_not_allowed" }); }
    if (deps.blocked()) return ctx.json(ctx.res, 409, { error: "twin_workspace_busy" });
    const params = ctx.url.searchParams;
    if ([...params.keys()].some(key => !["twinId", "limit", "cursor"].includes(key)) ||
        ["twinId", "limit", "cursor"].some(key => params.getAll(key).length > 1)) return ctx.json(ctx.res, 400, { error: "invalid_twin_page" });
    const twinId = z.uuid().safeParse(params.get("twinId"));
    const rawLimit = params.get("limit") ?? "50", cursor = params.get("cursor") ?? undefined;
    if (!twinId.success || !/^[1-9]\d{0,2}$/u.test(rawLimit) || Number(rawLimit) > 100 || (cursor !== undefined && (cursor.length < 1 || cursor.length > 1024))) {
      return ctx.json(ctx.res, 400, { error: "invalid_twin_page" });
    }
    try {
      const { page, current } = deps.pages(ctx.auth, { twinId: twinId.data, limit: Number(rawLimit), ...(cursor ? { cursor } : {}) });
      if (!deps.owner(ctx.auth)) return ctx.json(ctx.res, 404, { error: "not_found" });
      const result = {
        items: page.items.map(({ id, question, answer, aliases, source, origin, allowProvider, updatedAt }) => ({
          id, question, answer, source, updatedAt, ...(aliases ? { aliases } : {}),
          ...(origin ? { origin: typeof origin === "object" ? "conversation" : origin } : {}), ...(allowProvider ? { allowProvider } : {}),
        })),
        ...(page.next ? { next: page.next } : {}), ...(page.verificationPending ? { verificationPending: true } : {}),
      };
      if (typeof current !== "function" || current() !== true || deps.blocked()) return ctx.json(ctx.res, 409, { error: "twin_changed" });
      if (!deps.owner(ctx.auth)) return ctx.json(ctx.res, 404, { error: "not_found" });
      return ctx.json(ctx.res, 200, result);
    } catch (error) {
      if (error instanceof TwinMemoryRevoked) return ctx.json(ctx.res, 404, { error: "not_found" });
      if (error instanceof TwinMemoryRevisionConflict) return ctx.json(ctx.res, 409, { error: "twin_changed" });
      if (error instanceof TwinMemoryVerificationPending) return ctx.json(ctx.res, 409, { error: "twin_verification_pending" });
      if (error instanceof Error && error.message === "Invalid Twin cursor") return ctx.json(ctx.res, 400, { error: "invalid_twin_page" });
      return ctx.json(ctx.res, 503, { error: "twin_page_unavailable" });
    }
  };
}
