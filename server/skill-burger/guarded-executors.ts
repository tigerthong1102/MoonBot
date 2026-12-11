import { redactSecretsInText } from "../../shared/redact.ts";
import { stepTools } from "./computer-step.ts";
import type { StepExecutors } from "./runner.ts";

export type WorkflowAction = "shell" | "vm" | "app" | "browser" | "file" | "delegate" | "edit" | "computer";
export interface WorkflowGuard {
  allowed(action: WorkflowAction, name?: string): boolean;
  approve(action: WorkflowAction, summary: string, signal: AbortSignal, input: unknown): Promise<boolean>;
}

export async function authorizeWorkflowAction(guard: WorkflowGuard, action: WorkflowAction, name: string | undefined, input: unknown, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted || !guard.allowed(action, name)) return false;
  const summary = redactSecretsInText(JSON.stringify(input));
  if (summary.length > 4_000) return false;
  return await guard.approve(action, summary, signal, input) && !signal.aborted && guard.allowed(action, name);
}

export function checkedExecutors(exec: StepExecutors, guard: WorkflowGuard): StepExecutors {
  const denied = { ok: false as const, error: "Permission denied, unavailable, or expired; the action was not executed" };
  return {
    ...exec,
    shell: (input) => !input.signal.aborted && guard.allowed(input.where === "vm" ? "vm" : "shell", input.tool) ? exec.shell(input) : Promise.resolve(denied),
    app: (input) => !input.signal.aborted && guard.allowed("app", input.tool) ? exec.app(input) : Promise.resolve(denied),
    browser: (input) => !input.signal.aborted && guard.allowed("browser", "agent_browser_open") ? exec.browser(input) : Promise.resolve(denied),
    file: (input) => !input.signal.aborted && guard.allowed("file") ? exec.file(input) : Promise.resolve(denied),
  };
}

export function guardedExecutors(exec: StepExecutors, guard: WorkflowGuard): StepExecutors {
  const permits = (action: WorkflowAction, name: string | undefined, input: unknown, signal: AbortSignal) => authorizeWorkflowAction(guard, action, name, input, signal);
  const denied = { ok: false as const, error: "Permission denied, unavailable, or expired; the action was not executed" };
  return {
    ...exec,
    ...(exec.computer ? { computer: async (input: Parameters<NonNullable<StepExecutors["computer"]>>[0]) => {
      const tools = stepTools(input.step);
      if (!tools.length || !tools.every(tool => guard.allowed("computer", tool)) ||
          !await permits("computer", tools[0], { label: input.step.label, actions: input.step.actions }, input.signal)) {
        return { ok: false as const, done: 0, reason: denied.error };
      }
      return exec.computer!(input);
    } } : {}),
    ...(exec.job ? { job: {
      start: async (input) => await permits("vm", "vm_exec", { command: input.command, cwd: input.dir, env: input.env }, input.signal) ? exec.job!.start(input) : denied,
      status: (input) => !input.signal.aborted && guard.allowed("vm", "vm_exec") ? exec.job!.status(input) : Promise.resolve({ state: "unreachable" as const, error: denied.error }),
    } } : {}),
    shell: async (input) => await permits(input.where === "vm" ? "vm" : "shell", input.tool, { command: input.command, cwd: input.cwd, env: input.env, stdin: input.stdin }, input.signal) ? exec.shell(input) : denied,
    app: async (input) => await permits("app", input.tool, { app: input.app, tool: input.tool, account: input.account, args: input.args }, input.signal) ? exec.app(input) : denied,
    browser: async (input) => await permits("browser", "agent_browser_open", { url: input.url }, input.signal) ? exec.browser(input) : denied,
    file: async (input) => await permits("file", undefined, { path: input.path, content: input.content }, input.signal) ? exec.file(input) : denied,
    ...(exec.delegate ? { delegate: async (input: Parameters<NonNullable<StepExecutors["delegate"]>>[0]) => await permits("delegate", "coordinate_bots", { botIds: input.botIds, message: input.message, doneWhen: input.doneWhen, rework: input.rework, consult: input.consult }, input.signal) ? exec.delegate!(input) : { ...denied, definitive: true } } : {}),
  };
}
