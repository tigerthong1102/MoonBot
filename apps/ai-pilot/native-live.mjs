import { randomUUID } from "node:crypto";
import { Fault } from "./ledger.mjs";

export function nativeLive(historyGeneration) {
  const subscribers = new Map();
  const turns = new Map();

  function changed(owner) {
    const group = subscribers.get(owner);
    if (group) group.revision++;
  }
  function startTurn(owner, thread, id, controller, instance, generation, sender, sessionHash) {
    const active = turns.get(owner) ?? new Map();
    const turn = { id, instance, controller, generation, text:"",sender,sessionHash };
    turns.set(owner,active);
    active.set(thread,turn);
    changed(owner);
    return {
      append(text) { if (!controller.signal.aborted && generation === historyGeneration(owner)) turn.text += text; },
      end() {
        if (active.get(thread) !== turn) return;
        active.delete(thread);
        if (!active.size) turns.delete(owner);
        changed(owner);
      },
    };
  }
  async function events(owner, res, authorize, preview, sessionHash) {
    if (res.destroyed) return;
    const group = subscribers.get(owner) ?? {count:0,revision:0};
    if (group.count >= 8) throw new Fault(429,"too_many_connections");
    subscribers.set(owner,group);
    group.count++;
    let closed = false, checking = false, revision = group.revision;
    const offsets = new Map();
    const write = frame => res.write("data: " + JSON.stringify(frame) + "\n\n");
    function hydrate() {
      revision = group.revision;
      offsets.clear();
      write({kind:"hello",cursor:randomUUID(),resumed:false});
    }
    async function flush(close) {
      if (closed || checking || res.destroyed || res.writableNeedDrain) return;
      if (revision !== group.revision) hydrate();
      if (!preview || res.writableNeedDrain) return;
      const active = turns.get(owner);
      if (!active) return;
      const generation = historyGeneration(owner);
      const pending = [...active].filter(([thread,turn]) =>
        (!turn.sender || (sessionHash && turn.sessionHash === sessionHash)) &&
        turn.generation === generation && !turn.controller.signal.aborted && turn.text.length > (offsets.get(thread) ?? 0));
      if (!pending.length) return;

      checking = true;
      try {
        if (!await authorize()) return close();
        if (closed || res.destroyed || revision !== group.revision) return;
        for (const [thread,turn] of pending) {
          if (res.writableNeedDrain) break;
          if (turn.generation !== historyGeneration(owner) || turn.controller.signal.aborted || active.get(thread) !== turn) continue;
          const offset = offsets.get(thread) ?? 0;
          const delta = turn.text.slice(offset);
          write({kind:"runtime",event:{type:"content.delta",threadId:thread,mobileTurnId:turn.id,streamKind:"assistant_text",delta,...(turn.sender?{from:turn.sender}:{})}});
          offsets.set(thread,turn.text.length);
        }
      } catch { close(); }
      finally { checking = false; }
    }
    try {
      res.writeHead(200, {"content-type":"text/event-stream","cache-control":"no-store","x-accel-buffering":"no"});
      hydrate();
      await new Promise(resolve => {
        const close = () => {
          if (closed) return;
          closed = true;
          clearTimeout(renewal);
          clearInterval(heartbeat);
          clearInterval(poll);
          clearTimeout(deadline);
          res.off("close",close);
          res.off("error",close);
          resolve();
        };
        const poll = setInterval(() => { void flush(close).catch(close); },750);
        // Keep the 45-second authorization boundary even when the identity service stalls.
        let deadline = setTimeout(close,45_000);
        let renewal = setTimeout(renew,35_000);
        async function renew() {
          try {
            if (!await authorize()) return close();
            if (closed || res.destroyed) return;
            clearTimeout(deadline);
            deadline = setTimeout(close,45_000);
            renewal = setTimeout(renew,35_000);
          } catch { close(); }
        }
        const heartbeat = setInterval(() => {
          if (closed || res.destroyed || res.writableNeedDrain) return;
          try { res.write(": keepalive\n\n"); } catch { close(); }
        },15_000);
        res.once("close",close);
        res.once("error",close);
        void flush(close).catch(close);
      });
    } finally {
      if (!--group.count) subscribers.delete(owner);
      if (!res.destroyed) res.end();
    }
  }
  function turn(owner,thread) {
    const current = turns.get(owner)?.get(thread);
    return current && current.generation === historyGeneration(owner) ? current : undefined;
  }
  return { changed,startTurn,events,turn };
}
