import { once } from "node:events";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { makeClient, waitUntil } from "./api.ts";

it("does not reuse an idle fixture connection between dispatch and busy reads", async () => {
  const requests: string[] = [];
  const sockets = new Set();
  const server = createServer((req, res) => {
    sockets.add(req.socket);
    requests.push([req.method, req.headers.connection, req.headers["content-type"]].filter(Boolean).join(" "));
    req.resume();
    res.end(JSON.stringify({ busy: true }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const api = await makeClient("http://127.0.0.1:" + address.port);
    await api.post("/dispatch", { bot: "auto" });
    await api.get("/state");
    expect((await api.get("/state")).body).toEqual({ busy: true });
    expect(requests).toEqual(["POST close application/json", "GET close", "GET close"]);
    expect(sockets.size).toBe(3);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

// The loop is state-based, but its deadline must also bound each read: a
// request that connects and never completes has to fail the wait, not
// park it forever with the deadline check unreachable.
describe("waitUntil", () => {
  it("rejects when a read never completes before the deadline", async () => {
    const stalled = new Promise<string>(() => {});
    await expect(waitUntil("stalled read", () => stalled, () => true, 50))
      .rejects.toThrow("stalled read timed out: a read never completed");
  });

  it("keeps polling a false read and returns the first accepted value", async () => {
    let reads = 0;
    const value = await waitUntil("counter", async () => ++reads, (count) => count >= 3, 5_000);
    expect(value).toBe(3);
  });
});
