import type { ExecResult } from "./runner.ts";

type WaitForApproval = (request: () => Promise<ExecResult>) => Promise<ExecResult>;

// Each step has a fresh signal. Only the local shell registers a bounded
// process-tree stop. Remote executors can ignore abort and must not stall a run.
const shellStops = new WeakMap<AbortSignal, Promise<boolean>>();

export function trackShellStop(signal: AbortSignal, stop: Promise<boolean>): Promise<boolean> {
  const confirmed = stop.catch(() => false);
  shellStops.set(signal, confirmed);
  return confirmed;
}

export async function timed(ms: number, outer: AbortSignal | undefined,
  run: (signal: AbortSignal, waitForApproval: WaitForApproval) => Promise<ExecResult>): Promise<ExecResult | "timeout"> {
  const stopped = { ok: false as const, error: "The owning turn was stopped." };
  if (outer?.aborted) return stopped;
  const controller = new AbortController();
  let interrupt!: (result: ExecResult | "timeout") => void;
  const interrupted = new Promise<ExecResult | "timeout">(done => { interrupt = done; });
  const expire = () => { interrupt("timeout"); controller.abort(); };
  const stop = () => { interrupt(stopped); controller.abort(); };
  let remaining = ms;
  let activeSince = 0;
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    activeSince = performance.now();
    timer = setTimeout(expire, remaining);
  };
  const waitForApproval: WaitForApproval = async request => {
    clearTimeout(timer);
    remaining -= Math.max(0, performance.now() - activeSince);
    if (remaining <= 0) { expire(); return stopped; }
    try { return await request(); }
    finally { if (!controller.signal.aborted) arm(); }
  };
  outer?.addEventListener("abort", stop, { once: true });
  arm();
  try {
    const result = await Promise.race([interrupted, run(controller.signal, waitForApproval)]);
    // Abort listeners start cleanup synchronously, but the pipes can close
    // before the children exit. Never report a confirmed stop in that gap.
    if (controller.signal.aborted) {
      const cleanup = shellStops.get(controller.signal);
      if (cleanup && !await cleanup && result === "timeout") {
        return { ok: false, error: "The step timed out and could not confirm that the command and its children stopped" };
      }
    }
    return result;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    shellStops.delete(controller.signal);
    clearTimeout(timer!);
    outer?.removeEventListener("abort", stop);
  }
}
