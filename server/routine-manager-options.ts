import type { ResetWindowDeadline } from "../shared/limit-reset.ts";
import type { SavedContinuation } from "./routine-schedules.ts";
import type { RoutineBlock, RoutineRunTrigger } from "../shared/routines.ts";
import type { Routine, RoutineRun, RoutineRunOn } from "./routines.ts";
import type { RoutineChecks } from "./routine-check-types.ts";
import type { RoutineLine } from "./routine-lines.ts";
import type { RefusedRunLine, RoutineAlert } from "./routine-recovery.ts";
import type { RoutineRequestCommit } from "./routine-request-receipt.ts";
import type { RunPreparation } from "./routine-run-gate.ts";

export interface RoutineManagerOptions {
  localReportSchedule?: { next(): number | null; tick(): void };
  beforeHandoffRoutineCommit?: (request: Pick<RoutineRequestCommit, "botId" | "threadId" | "messageId">, routines: readonly Routine[], runs: readonly RoutineRun[]) => void;
  file?: string;
  now?: () => number;
  /** Every payload must be `{ kind, … }`: the server numbers and replays frames by it. */
  emit?: (payload: Record<string, unknown>) => void;
  botState: (botId: string) => "ready" | "busy" | "missing"; /** The bot works on its team's computer, which every one of its turns uses. */ teamComputer?: (botId: string) => boolean;
  /** Why this bot takes no runs now (or not `run`), in the person's words; null when it does. */ pausedText?: (botId: string, run?: RoutineRun) => string | null; /** The person paused this bot: its runs are let go quietly, not failed into To review. */ held?: (botId: string) => boolean; /** A reached usage cap (host/usage-cap-gate.ts): `capSkip` for a scheduled occurrence, which is counted on one `missed` row per cap and period and never switches the routine off; `capText` for a run already queued. */ capSkip?: (botId: string, routineId: string) => { behind: string; resetsAt: number; words(count: number): RoutineLine } | null; capText?: (botId: string, trigger: RoutineRunTrigger) => string | null;
  goalState?: (groupId: string | undefined, coordinatorBotId: string) => "ready" | "busy" | "missing";
  createTask: (botId: string, title: string, run?: RoutineRun) => { threadId: string } | null;
  joinConversation?: (run: RoutineRun) => string | null;
  createGoalTask?: (groupId: string, title: string) => { threadId: string } | null;
  isResultsThread?: (botId: string, threadId: string) => boolean;
  rememberReportedThread?: boolean;
  rememberEventReport?: (run: RoutineRun, threadId: string) => void;
  resolveResultsThread?: (routine: Routine, forceNew: boolean) => { threadId: string; main?: true; previous?: true } | undefined;
  eventResultsThread?: (event: { webhookId: string; webhookName: string; botId: string; eventSource?: "app" | "wait"; waitSetBy?: "owner" | "person" }) => string | undefined;
  frozenResultsThread?: (botId: string, threadId: string) => boolean;
  discardResultsThread?: (botId: string, threadId: string) => void;
  startTurn: (
    botId: string,
    threadId: string,
    prompt: string,
    runOn: RoutineRunOn,
    triggerSource: RoutineRunTrigger,
    onDispatchError: (message: string) => void, runId: string, continuesRun: boolean,
  ) => Promise<void>;
  startGoal?: (
    groupId: string | undefined,
    threadId: string,
    prompt: string,
    coordinatorBotId: string,
    runId: string,
    onDispatchError: (message: string) => void,
  ) => Promise<void>;
  interruptTurn?: (botId: string, threadId: string) => Promise<void>;
  interruptGoal?: (
    groupId: string | undefined,
    threadId: string,
    outcome?: { status: "stopped" | "limit-reached"; detail: string },
  ) => Promise<void>;
  onRunChanged?: (run: RoutineRun) => void;
  promptSaid?: (threadId: string, prompt: string) => boolean;
  onRunFailed?: (run: RoutineRun, alert?: RoutineAlert | null) => void;
  onRunDeferred?: (run: RoutineRun, alert?: RoutineAlert) => void;
  /** A run a restart cut off, before it starts again or fails: its old turn's work must not resume as well. */
  onRunCut?: (run: RoutineRun) => void;
  incompleteDelivery?(run: RoutineRun, turnId?: string): string | null;
  hasPendingDelegations?: (threadId: string) => boolean; /** What a run a restart cut ends with in place of starting again, or null (memory-freeze-restart.ts). */ restartCut?: (threadId: string, startedAt: number | undefined) => string | null; /** Why a run that ended well in this thread must fail instead (a hand-off refused, the lent computer refused), once; null when nothing was. */ refusedHandoff?: (threadId: string) => string | RefusedRunLine | null;
  /** The turn in this thread is a routine's own, not one a person started there while its run waits on teammates. */
  routineTurn?: (threadId: string) => boolean; /** The thread's latest turn is one a person started there by typing (false when not known, e.g. after a restart). */ personTurn?: (threadId: string) => boolean;
  /** When an engine's usage limit resets (epoch ms), or null while that is not known. */
  limitResetAt?: (engine: string, model?: string, previous?: SavedContinuation) => number | null;
  limitResetWindows?: (engine: string, model: string, previous?: SavedContinuation) => ResetWindowDeadline[];
  /** The bot has a backup engine to continue on when its own engine's usage limit refuses a run, or it is signed out. */
  limitBackup?: (botId: string, scope?: "engine" | "model" | "credits" | "signed-out") => boolean;
  /** Work this thread handed to another bot is still open, so its wait is not only on the person. */
  handedOffWorkLive?: (threadId: string) => boolean;
  launchId?: string;
  /** A Cloud home woken from a sleep it was stopped for (server/cloud-power.ts): not a startup, so no "run on startup". */
  twinDefinitionChanged?: (routine: Routine) => boolean;
  preflight?: (run: Readonly<RoutineRun>) => { reason: RoutineBlock; text: string } | null;
  skipStartupRuns?: boolean; /** What a run needs before it starts (its cloud computer awake and answering): null when nothing, else resolves null when ready or with why the run cannot start. `preparing` is the run's line meanwhile. Only a run nobody started by hand is held; the signal aborts once the run no longer waits to start. */ prepareRun?: RunPreparation<RoutineRun>; preparing?: string;
  checks?: RoutineChecks;
  /** routines.json, unreadable at start, can be read now. True: the host starts the process afresh instead, so that what
   * settles at start (who owns a Cloud's routines, its holds) sees them before any runs; nothing is loaded here. */
  restartsToReload?: () => boolean;
  /** routines.json became readable again while this process ran, and its routines are loaded. */
  onReadable?: () => void;
  /** This copy is frozen by a move to another home (move-freeze.ts): nothing here is turned back on. */
  moveFrozen?: () => boolean;
  /** The machine this runs on, so a run another machine holds a lease on is told from one this machine left behind; and whether it is a Cloud home, for the words of a missed run. */
  home?: { machine?: string; cloud?: boolean };
  /** Whether the run's conversation has a turn working or about to start; null when that cannot be told. Without it no run is taken for lost. */
  turnLive?: (run: RoutineRun) => boolean | null;
}
