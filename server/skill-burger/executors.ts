// Modified for StartupBot.
import { authorizeWorkflowAction, type WorkflowGuard } from "./guarded-executors.ts";
// Where a Skill Burger's steps really run. Security invariant: each one goes through the same door the bot's own call
// went through, so a replay is never allowed more than the bot was: a command on the bot's own computer runs in its bot
// box (spawnCli as "bot"); one on its cloud computer goes through that computer's own route; an app action goes through
// the connectors gate (grants, read or write scope, team rules) with a capability for this turn; a page opens in the
// bot's own browser through its route; a file is written only inside the conversation's folder.
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve as resolvePath, sep } from "node:path";

import { OTHER_COMPUTER, STDERR_TAIL_CHARS, STDOUT_TAIL_CHARS, UNKNOWN_PROCESS } from "../cloud-computer-background.ts";
import { appToolCall } from "../connector-app-tools.ts";
import { toolData } from "../connected-reads.ts";
import { writeFileAtomic } from "../atomic.ts";
import { engineHomes } from "../engine-homes/engine-homes.ts";
import { killCliTree, spawnCli } from "../procs.ts";
import { unsafeFileNameProblem } from "../skill-folder.ts";
import { runComputerStep } from "./computer-step.ts";
import type { DeskReach } from "./desk-caller.ts";
import type { ExecResult, JobExecutors, JobFinished, JobStatus, StepExecutors } from "./runner.ts";

const MULTI_EXECUTE = "COMPOSIO_MULTI_EXECUTE_TOOL";
const FILE_OUTSIDE = "a saved step writes files only inside this conversation's folder";
const FILE_NAME = "a saved step's file name must be one the folders store as an ordinary file";

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("../") && !isAbsolute(rel));
}

function writeInside(cwd: string, path: string, content: string): ExecResult {
  const root = realpathSync(cwd);
  const target = resolvePath(root, path);
  const inside = relative(root, target);
  if (!inside || !isInside(root, target)) return { ok: false, error: FILE_OUTSIDE };
  // Containment alone is not enough: `NUL` opens a device and stores nothing, and `report.txt:notes` writes an NTFS
  // alternate stream that the person's own tools do not show - both inside the folder, both reported as written.
  for (const part of inside.split(sep)) if (unsafeFileNameProblem(part)) return { ok: false, error: FILE_NAME };
  const dir = dirname(target);
  // Check the deepest existing ancestor before creating folders so a symlinked directory cannot escape mkdirSync.
  for (let cur = dir; cur !== root;) {
    try {
      lstatSync(cur);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { ok: false, error: FILE_OUTSIDE };
      const parent = dirname(cur);
      if (parent === cur) return { ok: false, error: FILE_OUTSIDE };
      cur = parent;
      continue;
    }
    try {
      if (!isInside(root, realpathSync(cur))) return { ok: false, error: FILE_OUTSIDE };
    } catch {
      return { ok: false, error: FILE_OUTSIDE };
    }
    break;
  }
  mkdirSync(dir, { recursive: true });
  if (!isInside(root, realpathSync(dir))) return { ok: false, error: FILE_OUTSIDE };
  try {
    if (lstatSync(target).isSymbolicLink()) return { ok: false, error: FILE_OUTSIDE };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { ok: false, error: FILE_OUTSIDE };
  }
  writeFileAtomic(target, content);
  return { ok: true, output: inside };
}

export interface ExecutorContext {
  /** A VM step can move to the cloud computer only with permission for this separate target. */
  cloudFallbackGuard?: WorkflowGuard;
  botId: string;
  /** Routine scripts consume the selected action's data. Saved workflows retain the complete multi-execute response. */
  appResult?: "data";
  threadId?: string;
  /** The conversation's folder: commands start here and files are written under it. */
  cwd: string;
  /** Posts a JSON body to one of the server's internal routes as this turn, with a capability of `kind`; with no body,
   * a GET. */
  internal(kind: "agents" | "connectors" | "computer" | "browser", path: string, body: unknown, signal: AbortSignal): Promise<{ ok: boolean; body: Record<string, unknown>; status?: number }>;
  /** The apps this bot is connected to, or null when that can't be told. */
  connected?: () => Promise<readonly string[] | null>;
  /** The shell a command runs in on this computer. */
  shell?: { command: string; args: (script: string) => string[] };
  /** The computer this run's turn mounted, through the same gates the turn's own calls meet. */
  desk?: () => DeskReach | null;
}

const tooLarge = (maxBytes: number): ExecResult => ({ ok: false, error: `the output went over ${Math.round(maxBytes / 1024)} KB`, tooLarge: true });
const rpcId = () => Math.floor(Math.random() * 1e9);
const record = (value: unknown): Record<string, unknown> | undefined => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined);
const errorText = (error: unknown, fallback: string) => typeof error === "string" ? error : typeof record(error)?.message === "string" ? String(record(error)!.message) : fallback;

function callText(frame: Record<string, unknown>): ExecResult {
  const error = record(frame.error)?.message;
  if (typeof error === "string") return { ok: false, error };
  const result = record(frame.result);
  const text = (Array.isArray(result?.content) ? result.content : []).map(record).map((part) => part?.text).filter((part) => typeof part === "string").join("\n");
  return result?.isError === true ? { ok: false, error: text || "the call failed" } : { ok: true, output: text };
}

/** The server's PATH with the system's own folders after it: a server started with a short PATH still finds sleep or cp. */
function commandPath(): string {
  const own = process.env.PATH ?? "";
  if (process.platform === "win32") return own;
  const parts = own.split(":").filter(Boolean);
  for (const dir of ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]) if (!parts.includes(dir)) parts.push(dir);
  return parts.join(":");
}

function defaultShell(): NonNullable<ExecutorContext["shell"]> {
  return process.platform === "win32"
    ? { command: process.env.ComSpec || "cmd.exe", args: (script) => ["/d", "/s", "/c", script] }
    : { command: "/bin/sh", args: (script) => ["-c", script] };
}

function runInBox(context: ExecutorContext, input: Parameters<StepExecutors["shell"]>[0]): Promise<ExecResult> {
  const shell = context.shell ?? (input.shell === "bash" ? { command: "bash", args: (script: string) => ["-c", script] } : defaultShell());
  return new Promise((done) => {
    let child: ReturnType<typeof spawnCli>;
    try {
      const root = realpathSync(context.cwd);
      const cwd = realpathSync(input.cwd ? resolvePath(root, input.cwd) : root);
      if (cwd !== root && !isInside(root, cwd)) return done({ ok: false, error: "the command folder is outside this conversation's folder" });
      child = spawnCli(shell.command, shell.args(input.command), {
        cwd,
        env: { PATH: commandPath(), HOME: process.env.HOME, LANG: process.env.LANG, ...input.env },
        stdio: ["pipe", "pipe", "pipe"],
        box: { botId: context.botId, workflowEnv: Object.keys(input.env) },
      }, "bot");
    } catch (error) {
      done({ ok: false, error: error instanceof Error ? error.message : String(error) });
      return;
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let over = false;
    let cancelled = false;
    let stopping = false;
    const stopTree = async () => {
      if (stopping) return;
      stopping = true;
      // Closing the shell pipes can precede the exit of its descendants.
      const cleanup = killCliTree(child, process.platform === "win32" ? undefined : 0).catch(() => false);
      input.onCleanup?.(cleanup);
      const stopped = await cleanup;
      input.signal.removeEventListener("abort", stop);
      if (!stopped) {
        return done({ ok: false, error: "could not confirm that the command and its children stopped", ...(over ? { tooLarge: true as const } : {}) });
      }
      done(cancelled ? { ok: false, error: "the command was stopped" } : tooLarge(input.maxBytes));
    };
    const take = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > input.maxBytes) {
        if (!over) { over = true; void stopTree(); }
        return;
      }
      into.push(chunk);
    };
    child.stdout.on("data", take(out));
    child.stderr.on("data", take(err));
    const stop = () => { cancelled = true; void stopTree(); };
    if (input.signal.aborted) stop();
    else input.signal.addEventListener("abort", stop, { once: true });
    const finish = (code: number | null, error?: Error) => {
      if (stopping) return;
      input.signal.removeEventListener("abort", stop);
      if (error) return done({ ok: false, error: error.message });
      const stdout = Buffer.concat(out).toString("utf8");
      const stderr = Buffer.concat(err).toString("utf8");
      done(code === 0 ? { ok: true, output: stdout } : { ok: false, error: (stderr.trim() || stdout.trim() || `exit code ${code}`).slice(-2_000) });
    };
    child.on("error", error => finish(null, error));
    child.on("close", code => finish(code));
    child.stdin.end(input.stdin ?? "");
  });
}

/** A command on the cloud computer through vm-exec. */
async function runOnVm(context: ExecutorContext, input: Parameters<StepExecutors["shell"]>[0]): Promise<ExecResult> {
  if (input.shell === "bash") return { ok: false, error: "the cloud command cannot guarantee the requested Bash interpreter" };
  const prefix = Object.entries(input.env).map(([name, value]) => `${name}=${shellQuote(value)}`).join(" ");
  const command = prefix ? `export ${prefix}; ${input.command}` : input.command;
  const vm = await context.internal("agents", "/api/internal/vm-exec", { command, timeout_seconds: 600 }, input.signal);
  if (vm.ok) {
    const stdout = String(vm.body.stdout ?? "");
    if (Buffer.byteLength(stdout) > input.maxBytes) return tooLarge(input.maxBytes);
    return Number(vm.body.exitCode ?? 0) === 0 && !vm.body.timedOut ? { ok: true, output: stdout } : { ok: false, error: String(vm.body.stderr || vm.body.stdout || "the command failed").slice(-2_000) };
  }
  if (vm.status !== 409 || vm.body.code !== "no_vm_for_turn") return { ok: false, error: String(vm.body.error ?? "the command failed") };
  const guard = context.cloudFallbackGuard;
  if (!guard?.allowed("vm", "vm_exec") || !await authorizeWorkflowAction(guard, "computer", "exec", { command, target: "cloud computer" }, input.signal) || !guard.allowed("vm", "vm_exec")) {
    return { ok: false, error: "This turn has no approval to run the command on the cloud computer" };
  }
  const computer = await context.internal("computer", "/api/internal/computer/mcp", { jsonrpc: "2.0", id: rpcId(), method: "tools/call", params: { name: "exec", arguments: { command } } }, input.signal);
  if (!computer.ok) return { ok: false, error: String(vm.body.error ?? computer.body.error ?? "there is no cloud computer to run this on") };
  return finishCloudCommand(context, computer.body, input);
}

/** The JSON a cloud computer call answered with (exec's result, or a background command's status), if it is one. */
function answerJson(frame: Record<string, unknown>, is: (value: Record<string, unknown>) => boolean): Record<string, unknown> | undefined {
  const content = record(frame.result)?.content;
  return (Array.isArray(content) ? content : []).flatMap((part) => {
    const text = record(part)?.text;
    if (typeof text !== "string") return [];
    try {
      const value = record(JSON.parse(text));
      return value && is(value) ? [value] : [];
    } catch { return []; }
  })[0];
}
const hasStatus = (value: Record<string, unknown>) => typeof value.status === "string";

async function finishCloudCommand(context: ExecutorContext, first: Record<string, unknown>, input: Parameters<StepExecutors["shell"]>[0]): Promise<ExecResult> {
  let frame = first;
  let processId: string | undefined;
  for (;;) {
    input.signal.throwIfAborted();
    const result = callText(frame);
    if (!result.ok) return result;
    if (Buffer.byteLength(String(result.output)) > input.maxBytes) return tooLarge(input.maxBytes);
    const progress = answerJson(frame, hasStatus);
    if (!progress) return processId ? { ok: false, error: "The cloud computer did not return the command's status. Check it before retrying." } : result;
    if (progress.status === "finished") {
      if (!Number.isInteger(progress.exitCode)) return { ok: false, error: "The cloud command's exit code is unknown. Check it before retrying." };
      return progress.exitCode === 0 ? { ok: true, output: progress } : {
        ok: false, error: String(progress.stderr || progress.stdout || `exit code ${progress.exitCode}`),
      };
    }
    if (progress.status !== "running") return { ok: false, error: String(progress.note || progress.stderr || "The cloud computer lost track of the command. Check it before retrying.") };
    if (typeof progress.processId !== "string" || !progress.processId || (processId && progress.processId !== processId)) {
      return { ok: false, error: "The cloud computer did not identify the running command. Check it before retrying." };
    }
    processId = progress.processId;
    if (!context.cloudFallbackGuard?.allowed("vm", "vm_exec") || !context.cloudFallbackGuard.allowed("computer", "exec_status")) {
      return { ok: false, error: "This turn can no longer follow the cloud command. Check its result before trying again." };
    }
    const status = await context.internal("computer", "/api/internal/computer/mcp", {
      jsonrpc: "2.0", id: rpcId(), method: "tools/call", params: { name: "exec_status", arguments: { process_id: processId, wait_seconds: 20 } },
    }, input.signal);
    if (!status.ok) return { ok: false, error: String(status.body.error ?? "The cloud computer could not report the command's status. Check it before retrying.") };
    frame = status.body;
  }
}

/** Single-quoted for a POSIX shell: the value is data, never code. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Where a script's job leaves its exit code and output on the cloud computer. Its disk outlives the computer sleeping
 * and the computer forgetting the process, so how a job ended can always be read back. */
const JOB_ROOT = "$HOME/.skill-burger-jobs";
const JOB_DIR = /^[A-Za-z0-9._-]{1,120}$/;
const NO_EXIT = "skill-burger: the job left no exit code";
const NO_EXIT_CODE = 254;
const JOB_LOST = "The cloud computer lost track of the job before it ended (it restarted or went to sleep), so it may have stopped part-way. Look at what it writes to see how far it got.";

/** Prints the job's exit code as its own, the end of its output on stdout and of its errors on stderr: the job's last
 * stage, and on its own whenever the computer can't say how the job ended. */
export function jobReport(dir: string): string {
  if (!JOB_DIR.test(dir)) throw new Error(`not a job folder name: ${dir}`);
  return `d="${JOB_ROOT}/${dir}"; if [ ! -f "$d/exit" ]; then echo "${NO_EXIT}" >&2; exit ${NO_EXIT_CODE}; fi; c=$(cat "$d/exit"); `
    + `tail -c ${STDOUT_TAIL_CHARS} "$d/out"; tail -c ${STDERR_TAIL_CHARS} "$d/err" >&2; exit "$c"`;
}

/** The job as the cloud computer runs it: the command in its own shell, its output and exit code kept on disk. */
export function jobCommand(dir: string, command: string, env: Record<string, string>): string {
  const prefix = Object.entries(env).map(([name, value]) => `${name}=${shellQuote(value)}`).join(" ");
  const inner = prefix ? `export ${prefix}; ${command}` : command;
  return `d="${JOB_ROOT}/${dir}"; mkdir -p "$d" && rm -f "$d/exit" && { sh -c ${shellQuote(inner)} >"$d/out" 2>"$d/err" </dev/null; echo $? >"$d/exit"; }; ${jobReport(dir)}`;
}

/** A finished command's exit code and output, from exec's result or a background command's status. */
function finishedOf(value: Record<string, unknown> | undefined): JobFinished | null {
  if (!value || !Number.isInteger(value.exitCode)) return null;
  return { state: "finished", exitCode: value.exitCode as number, stdout: String(value.stdout ?? ""), stderr: String(value.stderr ?? "") };
}

function createJobs(context: ExecutorContext): JobExecutors {
  const computer = (name: string, args: Record<string, unknown>, signal: AbortSignal) =>
    context.internal("computer", "/api/internal/computer/mcp", { jsonrpc: "2.0", id: rpcId(), method: "tools/call", params: { name, arguments: args } }, signal);

  /** How the job ended, by what it left on disk; `lost` only when the computer already said it no longer runs. */
  async function fromDisk(dir: string, signal: AbortSignal): Promise<JobStatus> {
    const answer = await computer("exec", { command: jobReport(dir) }, signal);
    const report = answer.ok ? answerJson(answer.body, (value) => "exitCode" in value) : undefined;
    if (report?.exitCode === NO_EXIT_CODE && String(report.stderr ?? "").includes(NO_EXIT)) return { state: "lost", error: JOB_LOST };
    return finishedOf(report) ?? { state: "unreachable", error: String(answer.body.error ?? "The cloud computer didn't say how the job ended.") };
  }

  return {
    async start({ command, dir, env, signal }) {
      // A VM or VPS desktop runs commands only to their end: a job there would hold the run for its whole length.
      const vm = await context.internal("agents", "/api/internal/vm-exec", { command: "true", timeout_seconds: 10 }, signal);
      if (vm.ok) return { ok: false, error: "vm.job runs only on a cloud computer, not on this bot's VM desktop. Use step.shell with where: \"vm\" (up to a minute) instead." };
      if (vm.status !== 409 || vm.body.code !== "no_vm_for_turn") return { ok: false, error: String(vm.body.error ?? "the cloud computer isn't available") };
      const answer = await computer("exec", { command: jobCommand(dir, command, env), background: true }, signal);
      if (!answer.ok) return { ok: false, error: String(answer.body.error ?? "there is no cloud computer to run this on") };
      const started = callText(answer.body);
      if (!started.ok) return started;
      const progress = answerJson(answer.body, hasStatus);
      if (progress?.status === "running" && typeof progress.processId === "string" && progress.processId) return { ok: true, processId: progress.processId };
      const finished = progress?.status === "finished" ? finishedOf(progress) : null;
      return finished ? { ok: true, finished } : { ok: false, error: "The cloud computer did not say which process it started. The job may have started: check before running it again." };
    },
    async status({ processId, dir, waitSeconds, signal }) {
      const answer = await computer("exec_status", { process_id: processId, wait_seconds: waitSeconds }, signal);
      if (!answer.ok) return { state: "unreachable", error: String(answer.body.error ?? "the cloud computer isn't available") };
      const progress = answerJson(answer.body, hasStatus);
      if (progress?.status === "running") return { state: "running" };
      const finished = progress?.status === "finished" ? finishedOf(progress) : null;
      if (finished) return finished;
      // Ended without a known exit code, lost, forgotten (the computer restarted), or started on a computer since replaced:
      // the job's folder says how it ended, and on another computer there is none, so the job was lost.
      const said = callText(answer.body);
      const gone = progress?.status === "finished" || progress?.status === "lost" || (!said.ok && (said.error.startsWith(UNKNOWN_PROCESS) || said.error.startsWith(OTHER_COMPUTER)));
      return gone ? fromDisk(dir, signal) : { state: "unreachable", error: said.ok ? "The cloud computer gave an unreadable answer about the job." : said.error };
    },
  };
}

/** The connectors gate's call for an app step: a plain app tool by its own name, any other app action through the one
 * multi-execute tool. */
export function appFrame(tool: string, args: Record<string, unknown>, account: string | undefined, id: number): { slug: string; frame: Record<string, unknown>; plain: boolean } {
  // Recorded plain app tools keep their dotted name (gmail.search_emails); a Composio slug always goes through multi-execute.
  const plain = tool.includes(".") ? appToolCall(tool, { ...args, ...(account ? { account } : {}) }) : null;
  if (plain) return { slug: plain.slug, frame: plain.frame(id), plain: true };
  return {
    slug: tool,
    plain: false,
    frame: { jsonrpc: "2.0", id, method: "tools/call", params: { name: MULTI_EXECUTE, arguments: { tools: [{ tool_slug: tool, arguments: args, ...(account ? { account } : {}) }] } } },
  };
}

export function createExecutors(context: ExecutorContext): StepExecutors {
  return {
    ...(context.connected ? { connected: context.connected } : {}),
    computer: (input) => runComputerStep(input.step, { reach: context.desk?.() ?? null, fill: input.fill, action: input.action, signal: input.signal }),
    // A delegate step's hand-offs go through coordinate_bots' own route, as this turn: the same reach, limits and receipts.
    async teammates(signal) {
      const answer = await context.internal("agents", `/api/internal/agents?self=${encodeURIComponent(context.botId)}`, undefined, signal);
      if (!answer.ok) throw new Error(errorText(answer.body.error, "the teammate list is unavailable"));
      const bots = Array.isArray(answer.body.bots) ? answer.body.bots.map(record).filter((bot): bot is Record<string, unknown> => Boolean(bot)) : [];
      return bots.flatMap((bot) => (typeof bot.id === "string" && typeof bot.name === "string" ? [{ id: bot.id, name: bot.name, ...(typeof bot.title === "string" ? { title: bot.title } : {}) }] : []));
    },
    async delegate(input) {
      const answer = await context.internal("agents", "/api/internal/coordinate-bots", {
        botIds: input.botIds, message: input.message, ...(input.doneWhen ? { done_when: input.doneWhen } : {}), ...(input.rework ? { rework: true } : {}), ...(input.consult ? { consult: true } : {}),
      }, input.signal);
      const reported = (Array.isArray(answer.body.receipts) ? answer.body.receipts : []).map(record);
      const receipts = reported.filter(row => row?.outcome !== "failed").flatMap((receipt) => (
        receipt && receipt.outcome !== "failed" && typeof receipt.botId === "string" && typeof receipt.requestId === "string" ? [{ botId: receipt.botId, name: String(receipt.botName ?? receipt.botId), requestId: receipt.requestId }] : []));
      if (!answer.ok || !receipts.length || input.botIds.some((botId) => !receipts.some((receipt) => receipt.botId === botId))) {
        const refusedOne = (Array.isArray(answer.body.receipts) ? answer.body.receipts : []).map(record).find((receipt) => receipt?.detail && !receipts.some((one) => one.botId === receipt.botId));
        return { ok: false, error: String(answer.body.error ?? refusedOne?.detail ?? "the hand-off was refused"), receipts, definitive: input.botIds.every(id => receipts.some(r => r.botId === id) || reported.some(r => r?.botId === id && r.outcome === "failed")) || Boolean(answer.status && [400, 401, 403, 404, 422].includes(answer.status)) };
      }
      return { ok: true, receipts };
    },
    async assignment(id, signal) {
      const answer = await context.internal("agents", `/api/internal/assignment-status?id=${encodeURIComponent(id)}`, undefined, signal);
      const row = record(answer.body.assignment) ?? answer.body;
      return answer.ok && typeof row.status === "string" ? { status: row.status, result: typeof row.result === "string" ? row.result : "",
        ...(typeof row.finishedAt === "number" && Number.isFinite(row.finishedAt) ? { finishedAt: row.finishedAt } : {}) } : null;
    },
    shell: (input) => input.where === "vm" ? runOnVm(context, input) : engineHomes.active() && !context.threadId
      ? Promise.resolve({ ok: false, error: "the conversation's engine home is unavailable" })
      : engineHomes.within(context.threadId ?? "", () => runInBox(context, input)),
    job: createJobs(context),
    async app(input) {
      const { slug, frame, plain } = appFrame(input.tool, input.args, input.account, rpcId());
      const answer = await context.internal("connectors", "/api/internal/connectors/mcp", frame, input.signal);
      if (!answer.ok) return { ok: false, error: errorText(answer.body.error, "the app call was refused") };
      if (Buffer.byteLength(JSON.stringify(answer.body)) > input.maxBytes) return tooLarge(input.maxBytes);
      if (answer.body.error) return { ok: false, error: errorText(answer.body.error, "the app call failed") };
      try {
        const data = toolData(slug, answer.body);
        if (plain || context.appResult === "data") return { ok: true, output: data };
        const result = record(answer.body.result);
        const text = (Array.isArray(result?.content) ? result.content : []).map(record).find((part) => typeof part?.text === "string")?.text;
        return { ok: true, output: JSON.parse(String(text)) };
      } catch (error) {
        const content = record(answer.body.result)?.content;
        const text = Array.isArray(content) ? content.map(record).find((part) => typeof part?.text === "string")?.text : undefined;
        if (typeof text === "string") {
          try { JSON.parse(text); } catch {
            const plain = callText(answer.body);
            if (plain.ok) return plain;
          }
        }
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    async browser(input) {
      const cloud = input.where === "vm";
      const answer = await context.internal(cloud ? "computer" : "browser", cloud ? "/api/internal/computer/mcp" : "/api/internal/browser/mcp", { jsonrpc: "2.0", id: rpcId(), method: "tools/call", params: { name: cloud ? "open_url" : "agent_browser_open", arguments: { url: input.url } } }, input.signal);
      return answer.ok ? callText(answer.body) : { ok: false, error: errorText(answer.body.error, cloud ? "the cloud computer isn't available" : "the browser isn't available") };
    },
    async file(input) {
      return writeInside(context.cwd, input.path, input.content);
    },
  };
}
