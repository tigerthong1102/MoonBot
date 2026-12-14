import type { ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export async function waitForFixtureServer(
  child: Pick<ChildProcess, "pid" | "exitCode" | "signalCode">, base: string, budget: number, stderr: () => string,
): Promise<void> {
  const start = performance.now();
  const signal = AbortSignal.timeout(budget);
  let last = "no response";
  while (!signal.aborted && performance.now() - start < budget) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Fixture exited (${child.exitCode ?? child.signalCode}) before readiness. ${stderr()}`);
    }
    try {
      const res = await fetch(base + "/api/health", { signal, headers: { connection: "close" } });
      const body = await res.json() as { pid?: number };
      if (res.ok && body.pid === child.pid && performance.now() - start < budget) return;
      last = `HTTP ${res.status}, pid ${body.pid}`;
    } catch (error) {
      if (signal.aborted) break;
      last = String(error);
    }
    await delay(Math.min(100, Math.max(0, budget - (performance.now() - start))));
  }
  throw new Error(`Fixture pid ${child.pid} not ready after ${Math.round(performance.now() - start)}ms. Last probe ${last}. ${stderr()}`);
}
