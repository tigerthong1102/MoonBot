// Modified for StartupBot.
import { isNativeTableRef, NativeTableMissing, type NativeDataRequest, type NativeDataResult } from "../data/native-table-preview.ts";
import { ownerOrAdmin, type RequestAuth } from "../request-auth.ts";
import type { Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface NativeDataTablesDeps {
  localAvailable: boolean;
  store: Pick<Store, "bot">;
  available(botId: string): boolean;
  visibleBot(auth: RequestAuth, botId: string): boolean;
  read(botId: string, input: NativeDataRequest, signal: AbortSignal): Promise<NativeDataResult>;
}
export function createNativeDataTablesRoutes(deps: NativeDataTablesDeps): RouteHandler {
  return async ({ req, res, path, method, url, auth, readBody, json }) => {
    const match = /^\/api\/bots\/([\w-]+)\/data-(summary|preview)$/.exec(path);
    if (!match) return PASS;
    res.setHeader("cache-control", "private, no-store");
    if (method !== (match[2] === "summary" ? "GET" : "POST")) return json(res, 405, { error: "Read only" });
    if (!deps.localAvailable || auth.kind !== "loopback" || !auth.companionDevice || !auth.scopes.includes("admin") || !ownerOrAdmin(auth)) return json(res, 403, { error: "Data tables require a paired desktop" });
    if (url.search !== "") return json(res, 400, { error: "Invalid data request" });
    const botId = match[1]!;
    const visible = () => { const bot = deps.store.bot(botId); return !!bot && !bot.hidden && !bot.home && !bot.movedTo && deps.visibleBot(auth, botId); };
    if (!visible()) return json(res, 404, { error: "no such bot" });
    if (!deps.available(botId)) return json(res, 503, { error: "Data tables are temporarily unavailable" });
    let input: NativeDataRequest = { kind: "summary" };
    if (match[2] === "preview") {
      let raw: unknown;
      try { raw = await readBody(req, 512); } catch { return json(res, 400, { error: "Invalid data request" }); }
      if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== 1 || !isNativeTableRef((raw as { ref?: unknown }).ref)) return json(res, 400, { error: "Choose one table" });
      input = { kind: "preview", ref: (raw as { ref: string }).ref };
    }
    if (!visible()) return json(res, 404, { error: "no such bot" });
    if (!deps.available(botId)) return json(res, 503, { error: "Data tables are temporarily unavailable" });
    if (res.destroyed || req.aborted) return;
    const cancel = new AbortController();
    const onClose = () => { if (!res.writableEnded) cancel.abort(); };
    res.once("close", onClose);
    try {
      const result = await deps.read(botId, input, cancel.signal);
      if (cancel.signal.aborted) return;
      if (!visible()) return json(res, 404, { error: "no such bot" });
      if (!deps.available(botId)) return json(res, 503, { error: "Data tables are temporarily unavailable" });
      return json(res, 200, result);
    } catch (error) {
      if (cancel.signal.aborted) return;
      if (error instanceof NativeTableMissing) return json(res, 404, { error: "Refresh the table list" });
      return json(res, 503, { error: "Data tables are temporarily unavailable" });
    } finally { res.off("close", onClose); }
  };
}
