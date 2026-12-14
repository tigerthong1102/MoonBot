import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { waitForFixtureServer } from "./fixture-health.ts";

async function probe(handler: RequestListener, budget: number) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    await waitForFixtureServer({ pid: 123, exitCode: null, signalCode: null }, base, budget, () => "fixture diagnostics");
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

it("waits through a foreign healthy listener and a non-ready child", async () => {
  let calls = 0;
  await probe((_req, res) => {
    calls++;
    res.statusCode = calls === 2 ? 503 : 200;
    res.end(JSON.stringify({ pid: calls === 1 ? 999 : 123 }));
  }, 3000);
  expect(calls).toBe(3);
});

it("bounds a stalled health response by the startup budget", async () => {
  await expect(probe((_req, res) => res.write("{"), 250)).rejects.toThrow(/not ready.*fixture diagnostics/);
});

it("reports a signalled child immediately", async () => {
  await expect(waitForFixtureServer({ pid: 123, exitCode: null, signalCode: "SIGKILL" },
    "http://127.0.0.1:1", 20000, () => "")).rejects.toThrow("SIGKILL");
});
