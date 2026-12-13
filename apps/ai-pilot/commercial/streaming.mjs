import { consumeMobileStream } from "../mobile-stream.mjs";
import { requireState as check } from "./periods.mjs";
import { canonical, models } from "./model-routes.mjs";
import { Fault } from "../ledger.mjs";

export async function receiveChat(response, model, onDelta, remember) {
  let received = false;
  const result = await consumeMobileStream(response, { delta: onDelta }, undefined, {
    parse(data) {
      const event = JSON.parse(data);
      if (!received) {
        check(
          typeof event?.id === "string" && /^gen-[A-Za-z0-9_-]{1,200}$/.test(event.id),
          "pending_reconciliation",
        );
        remember(event.id);
        received = true;
      }
      check(
        models.includes(model) &&
          [model, canonical(model)].includes(event.model) &&
          event.usage?.is_byok !== true,
        "pending_reconciliation",
      );
      return event;
    },
  });
  return { ...result, model };
}

export async function streamWork(res, run) {
  const frame = (value) => {
    if (res.destroyed) return;
    if (!res.headersSent)
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "X-Accel-Buffering": "no" });
    res.write(JSON.stringify(value) + "\n");
  };
  try {
    const result = await run((text) => frame({ text }));
    frame({ result });
  } catch (error) {
    if (!res.headersSent) throw error;
    frame({ error: error instanceof Fault ? error.message : "pending_reconciliation" });
  }
  res.end();
}
