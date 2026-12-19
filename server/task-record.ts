// Modified for StartupBot.
import { approvalModeFor, type ApprovalMode } from "../shared/approval-mode.ts";
import { sameModelSelection } from "../shared/thread-model.ts";
import type { TaskOpenedBy, WireTask } from "../shared/wire.ts";
import { newId, type ModelSelection } from "./contracts.ts";
import { mainThread } from "./main-thread.ts";
import type { BotRecord } from "./store.ts";
import type { LessonBinding } from "./ken-lesson.ts";
import type { HandedState } from "./delta-context.ts";

export interface TaskRecord extends Omit<WireTask, TaskWireDerivedKeys> {
  hasStrictTurns?: true;
  strictVariant?: ModelSelection;
  resumeCursors: Record<string, unknown>;
  lastInstanceId?: string;
  handedMessages?: Record<string, HandedState>;
  appliedCompactionId?: string;
  contextFloor?: number;
  lastContextModel?: string;
  /** Absent (legacy) may be a person's choice: only an "auto" pin yields to a Works on change. */
  surfaceSource?: "user" | "auto";
  /** Epoch ms a person last wrote here: never a teammate, routine, webhook, the bot itself or a Slack relay. */
  askedAt?: number;
  kenLesson?: LessonBinding;
}

export type TaskWirePrivateKeys = "hasStrictTurns" | "strictVariant" | "resumeCursors" | "lastInstanceId" | "handedMessages" | "appliedCompactionId" | "contextFloor" | "lastContextModel" | "surfaceSource" | "askedAt" | "kenLesson";
export type TaskWireDerivedKeys = "strictModelVariant" | "surfaceAuto" | "followsBotModel";
export type TaskWireProjection = Pick<TaskRecord, Exclude<keyof TaskRecord, TaskWirePrivateKeys>> & Pick<WireTask, TaskWireDerivedKeys>;
export type AssertExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
export type AssertSameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never;
/** TS lets an optional extra field through (a type without it still extends {field?: T}), so keys are checked too. */
export type TaskWireProjectionIsExact = AssertExact<WireTask, TaskWireProjection> & AssertSameKeys<WireTask, TaskWireProjection>;
export const taskWireProjectionIsExact: TaskWireProjectionIsExact = true;

export const TASK_PATCH_FIELDS = [
  "hasStrictTurns", "kenLesson",
  "title", "titleMode", "projectId", "modelSelection", "approvalMode", "autoApprove", "alwaysAllow",
  "unread", "heldUnread", "lastReadMessageId", "rewound", "archivedAt", "pinned", "pinnedMessageId", "resumeCursors", "lastInstanceId", "cwd",
  "routineRunId", "surface", "surfaceSource", "snoozedUntil", "link", "linkAuto", "doneWhen", "dueDate", "appliedCompactionId", "contextFloor", "lastContextModel", "usage", "setupRequest", "botApi", "botApiAsOwner", "outside",
] as const satisfies readonly (keyof TaskRecord)[];
export type TaskPatch = Partial<Pick<TaskRecord, typeof TASK_PATCH_FIELDS[number]>>;

export function toWireTask(task: TaskRecord, botModel: ModelSelection, strictDefault?: ModelSelection): WireTask {
  const { resumeCursors: _resumeCursors, lastInstanceId: _lastInstanceId, handedMessages: _handedMessages,
    appliedCompactionId: _appliedCompactionId, contextFloor: _contextFloor, lastContextModel: _lastContextModel,
    surfaceSource, hasStrictTurns: _hasStrictTurns, strictVariant: _strictVariant, askedAt: _askedAt, kenLesson: _kenLesson, ...stored } = task;
  const wire: WireTask = { ...stored, modelSelection: structuredClone(task.modelSelection ?? botModel), followsBotModel: task.modelSelection === undefined };
  if (sameModelSelection(wire.modelSelection, task.modelSelection ? task.strictVariant : strictDefault)) wire.strictModelVariant = true;
  return surfaceSource === "auto" && wire.surface !== undefined ? { ...wire, surfaceAuto: true } : wire;
}

export const UNTITLED_THREAD = "New thread";
const TASK_TITLE_MAX = 80;

export function threadTitleFrom(title?: string): string {
  return title?.trim().slice(0, TASK_TITLE_MAX) || UNTITLED_THREAD;
}

/** A new thread's first keys, in the order bots.json and groups.json have always stored them. */
export function newTaskIdentity(title: string, creationKey?: string) {
  const createdAt = Date.now();
  return { threadId: newId(), title, createdAt, updatedAt: createdAt, ...(creationKey ? { creationKey } : {}) };
}

export function unreadTargetTask(bot: BotRecord, active: TaskRecord | undefined, unread: boolean | undefined): TaskRecord | undefined {
  if (unread !== true) return active && !active.routineRunId ? active : undefined;
  if (active && !active.routineRunId && active.archivedAt === undefined) return active;
  // The main thread as saved for the bot: the one kept for it under its current choice, else that choice.
  const kept = bot.mainThreadKept?.id && bot.mainThreadKept.under === bot.mainThreadChoice ? bot.mainThreadKept.id : bot.mainThreadChoice;
  const fallbackId = mainThread(bot.tasks ?? [], kept);
  return bot.tasks?.find((task) => task.threadId === fallbackId && !task.routineRunId && task.archivedAt === undefined);
}

/** A new thread starts at its bot's level. A pending grant is not that level: a composer grant belongs to its own
 * thread, and a bot-wide one may still roll back, so a thread made meanwhile follows the bot live instead of keeping
 * the Ask mask the grant shows (or a Full access that was never confirmed). */
function botLevel(bot: BotRecord): Pick<TaskRecord, "approvalMode" | "autoApprove" | "alwaysAllow"> {
  if (bot.approvalGrant && !bot.approvalGrant.threadOnly) return {};
  return { approvalMode: approvalModeFor({ ...bot, approvalGrant: undefined }), autoApprove: Boolean(bot.autoApprove), alwaysAllow: [...(bot.alwaysAllow ?? [])] };
}

/** The level a new thread opens at, when not its bot's: exactly "ask" or "full" with no saved grants (a Bot API thread, an
 * engine its bot's level does not carry to, a level picked for it), or `from` the conversation that opened it, with the bot's
 * own saved grants (spawn-level.ts). */
export type NewThreadLevel = "ask" | "full" | { from: ApprovalMode };

const levelFrom = (bot: BotRecord, mode: ApprovalMode) => ({ approvalMode: mode, autoApprove: mode === "auto", alwaysAllow: [...(bot.alwaysAllow ?? [])] });

export function buildTask(bot: BotRecord, title?: string, projectId?: string, openedBy?: TaskOpenedBy,
  approvalMode?: NewThreadLevel, modelSelection?: ModelSelection, cwd?: string | null, creationKey?: string): TaskRecord {
  return {
    ...newTaskIdentity(threadTitleFrom(title), creationKey),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(projectId ? { projectId } : {}),
    ...(openedBy ? { openedBy: structuredClone(openedBy) } : {}),
    resumeCursors: {},
    ...(modelSelection && !sameModelSelection(modelSelection, bot.modelSelection) ? { modelSelection: structuredClone(modelSelection) } : {}),
    ...(typeof approvalMode === "string" ? { approvalMode, autoApprove: false, alwaysAllow: [] } : approvalMode ? levelFrom(bot, approvalMode.from) : botLevel(bot)),
    unread: false,
    activity: "idle",
    busy: false,
  };
}

export function mirrorActiveTask(bot: BotRecord, task: TaskRecord) {
  bot.threadId = task.threadId;
  bot.resumeCursors = structuredClone(task.resumeCursors);
  bot.rewound = task.rewound;
  bot.pinnedMessageId = task.pinnedMessageId;
}
