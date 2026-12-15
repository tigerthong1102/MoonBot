import { requireState as check } from "./periods.mjs";

export async function listenLive(endpoints) {
  const pending = new Set();
  const streams = new Set();
  let accepting = false;
  const shutdown = async () => {
    accepting = false;
    const sockets = endpoints.filter(({ server }) => server.listening).map(({ server }) =>
      new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
    for (const stream of streams) stream.destroy();
    await Promise.all(sockets);
    // A disconnected client can leave an async settlement running after the socket has closed.
    await Promise.all(pending);
  };
  try {
    for (const { server, port } of endpoints) {
      const handlers = server.listeners("request");
      check(handlers.length === 1, "live_listener");
      const [handle] = handlers;
      server.off("request", handle);
      server.on("request", (req, res) => {
        if (!accepting) {
          res.writeHead(503, { connection: "close" });
          res.end();
          return;
        }
        if (req.url.split("?")[0] === "/api/events") {
          streams.add(res);
          res.once("close", () => streams.delete(res));
        }
        const job = Promise.resolve().then(() => handle.call(server, req, res))
          .catch(() => res.destroy()).finally(() => pending.delete(job));
        pending.add(job);
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
    }
    accepting = true;
    let closing;
    return () => closing ??= shutdown();
  } catch (error) {
    await shutdown();
    throw error;
  }
}
