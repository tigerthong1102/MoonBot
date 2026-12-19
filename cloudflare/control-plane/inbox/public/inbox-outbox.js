export function createOutbox({ deliver, changed, refresh, release, visible = () => true }) {
  const queues = new Map();
  const entries = room => queues.get(room)?.items ?? [];

  function forget(queue, item) {
    const index = queue.items.indexOf(item);
    if (index < 0) return;
    queue.items.splice(index, 1);
    if (item.state === "sending") item.controller.abort();
    release(item);
  }

  async function drain(room, queue, lane, scroll = false) {
    if (queue.running.has(lane)) return;
    queue.running.add(lane);
    const live = () => queues.get(room) === queue;
    try {
      while (live()) {
        const item = queue.items.find(entry => entry.lane === lane && entry.state === "waiting");
        if (!item) return;
        item.state = "sending";
        item.controller = new AbortController();
        changed(room, scroll);
        scroll = false;
        try {
          await deliver(room, item, item.controller.signal);
          if (!live()) return;
          if (!queue.items.includes(item)) continue;
          item.state = "sent";
          if (!visible(room)) forget(queue, item);
        } catch (error) {
          if (!live()) return;
          if (!queue.items.includes(item)) continue;
          item.state = "failed";
          item.error = error;
          for (const later of queue.items) {
            if (later.batch === item.batch && later.state === "waiting") later.state = "held";
          }
        }
        changed(room);
        refresh(room);
      }
    } finally {
      queue.running.delete(lane);
      if (live() && !queue.running.size && !queue.items.length) queues.delete(room);
    }
  }

  function enqueue(room, afterSeq, items) {
    if (!items.length) return;
    const queue = queues.get(room) ?? { afterSeq, running: new Set(), items: [] };
    queues.set(room, queue);
    const batch = items[0].nonce;
    // All attachments and their caption stay ordered. Independent texts can pass a slow upload.
    const lane = items.some(item => item.file || item.transfer) ? "upload" : "text";
    for (const item of items) queue.items.push({ ...item, lane, batch, state: "waiting" });
    if (queue.running.has(lane)) changed(room, true);
    else void drain(room, queue, lane, true);
  }

  function resolve(room, failed, retry) {
    const queue = queues.get(room);
    if (!queue?.items.includes(failed) || failed.state !== "failed") return;
    for (const item of queue.items.slice()) {
      if (item.batch !== failed.batch || !["held", "failed"].includes(item.state)) continue;
      if (retry) item.state = "waiting";
      else forget(queue, item);
    }
    changed(room);
    void drain(room, queue, failed.lane);
  }

  function reconcile(room, posts, sentBeforeFetch) {
    const queue = queues.get(room);
    if (!queue) return;
    const echoed = new Set(posts.map(post => post.clientNonce));
    for (const item of queue.items.slice()) {
      if (echoed.has(item.nonce) || sentBeforeFetch.has(item.nonce)) {
        forget(queue, item);
        if (item.state === "failed") {
          for (const held of queue.items) {
            if (held.batch === item.batch && held.state === "held") held.state = "waiting";
          }
        }
      }
    }
    for (const lane of new Set(queue.items.filter(item => item.state === "waiting").map(item => item.lane))) {
      void drain(room, queue, lane);
    }
    if (!queue.running.size && !queue.items.length) queues.delete(room);
  }

  function retain(rooms, dispose = release) {
    for (const [id, queue] of queues) {
      if (rooms.some(r => r.id === id && r.state === "active" && r.afterSeq === queue.afterSeq)) continue;
      queues.delete(id);
      for (const item of queue.items) {
        item.controller?.abort();
        dispose(item);
      }
    }
  }

  function resume() {
    for (const [room, queue] of queues) {
      for (const item of queue.items) {
        if (item.transfer && item.state === "failed" && item.error instanceof TypeError) resolve(room, item, true);
      }
    }
  }

  return {
    enqueue, entries, resolve, reconcile, retain, resume,
    confirmed: room => new Set(entries(room).filter(item => item.state === "sent").map(item => item.nonce)),
  };
}
