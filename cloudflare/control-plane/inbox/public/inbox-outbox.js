export function createOutbox({ deliver, changed, refresh, release, visible = () => true }) {
  const queues = new Map();
  const entries = room => queues.get(room)?.items ?? [];

  function forget(queue, item) {
    const index = queue.items.indexOf(item);
    if (index < 0) return;
    queue.items.splice(index, 1);
    release(item);
  }

  async function drain(room, queue, scroll = false) {
    if (queue.running) return;
    queue.running = true;
    const live = () => queues.get(room) === queue;
    try {
      while (live()) {
        const item = queue.items.find(entry => entry.state === "waiting");
        if (!item) return;
        item.state = "sending";
        changed(room, scroll);
        scroll = false;
        try {
          await deliver(room, item, queue.controller.signal);
          if (!live()) return;
          if (!visible(room)) forget(queue, item);
          else if (queue.items.includes(item)) item.state = "sent";
        } catch (error) {
          if (!live()) return;
          if (queue.items.includes(item)) {
            item.state = "failed";
            item.error = error;
            for (const later of queue.items) {
              if (later.batch === item.batch && later.state === "waiting") later.state = "held";
            }
          }
        }
        changed(room);
        refresh(room);
      }
    } finally {
      queue.running = false;
      if (live() && !queue.items.length) queues.delete(room);
    }
  }

  function enqueue(room, afterSeq, items) {
    if (!items.length) return;
    const queue = queues.get(room) ?? { afterSeq, controller: new AbortController(), items: [] };
    queues.set(room, queue);
    const batch = items[0].nonce;
    for (const item of items) queue.items.push({ ...item, batch, state: "waiting" });
    if (queue.running) changed(room, true);
    else void drain(room, queue, true);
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
    void drain(room, queue);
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
    void drain(room, queue);
  }

  function retain(rooms) {
    for (const [id, queue] of queues) {
      if (rooms.some(r => r.id === id && r.state === "active" && r.afterSeq === queue.afterSeq)) continue;
      queues.delete(id);
      queue.controller.abort();
      queue.items.forEach(release);
    }
  }

  return {
    enqueue, entries, resolve, reconcile, retain,
    confirmed: room => new Set(entries(room).filter(item => item.state === "sent").map(item => item.nonce)),
  };
}
