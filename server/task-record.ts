import { approvalModeFor } from "../shared/approval-mode.ts";
import { sameModelSelection } from "../shared/thread-model.ts";
import type { TaskOpenedBy, WireTask } from "../shared/wire.ts";
import { newId, type ModelSelection } from "./contracts.ts";
import type { BotRecord } from "./store.ts";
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
}

export type TaskWirePrivateKeys = "hasStrictTurns" | "strictVariant" | "resumeCursors" | "lastInstanceId" | "handedMessages" | "appliedCompactionId" | "contextFloor" | "lastContextModel" | "surfaceSource" | "askedAt";
export type TaskWireDerivedKeys = "strictModelVariant" | "surfaceAuto" | "followsBotModel";
export type TaskWireProjection = Pick<TaskRecord, Exclude<keyof TaskRecord, TaskWirePrivateKeys>> & Pick<WireTask, TaskWireDerivedKeys>;
export type AssertExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
export type AssertSameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never;
/** TS lets an optional extra field through (a type without it still extends {field?: T}), so keys are checked too. */
export type TaskWireProjectionIsExact = AssertExact<WireTask, TaskWireProjection> & AssertSameKeys<WireTask, TaskWireProjection>;
export const taskWireProjectionIsExact: TaskWireProjectionIsExact = true;

export const TASK_PATCH_FIELDS = [
  "hasStrictTurns",
  "title", "projectId", "modelSelection", "approvalMode", "autoApprove", "alwaysAllow",
  "unread", "lastReadMessageId", "rewound", "archivedAt", "pinned", "pinnedMessageId", "resumeCursors", "lastInstanceId", "cwd",
  "routineRunId", "surface", "surfaceSource", "snoozedUntil", "link", "linkAuto", "doneWhen", "dueDate", "appliedCompactionId", "contextFloor", "lastContextModel", "usage", "setupRequest", "botApi", "botApiAsOwner", "outside",
] as const satisfies readonly (keyof TaskRecord)[];
export type TaskPatch = Partial<Pick<TaskRecord, typeof TASK_PATCH_FIELDS[number]>>;

export function toWireTask(task: TaskRecord, botModel: ModelSelection, strictDefault?: ModelSelection): WireTask {
  const { resumeCursors: _resumeCursors, lastInstanceId: _lastInstanceId, handedMessages: _handedMessages,
    appliedCompactionId: _appliedCompactionId, contextFloor: _contextFloor, lastContextModel: _lastContextModel,
    surfaceSource, hasStrictTurns: _hasStrictTurns, strictVariant: _strictVariant, askedAt: _askedAt, ...stored } = task;
  const wire: WireTask = { ...stored, modelSelection: structuredClone(task.modelSelection ?? botModel), followsBotModel: task.modelSelection === undefined };
  if (sameModelSelection(wire.modelSelection, task.modelSelection ? task.strictVariant : strictDefault)) wire.strictModelVariant = true;
  return surfaceSource === "auto" && wire.surface !== undefined ? { ...wire, surfaceAuto: true } : wire;
}

export const UNTITLED_THREAD = "New thread";
const TASK_TITLE_MAX = 80;

export function threadTitleFrom(title?: string): string {
  return title?.trim().slice(0, TASK_TITLE_MAX) || UNTITLED_THREAD;
}

export function buildTask(bot: BotRecord, title?: string, projectId?: string, openedBy?: TaskOpenedBy,
  approvalMode?: "ask" | "full", modelSelection?: ModelSelection, cwd?: string | null): TaskRecord {
  const createdAt = Date.now();
  return {
    threadId: newId(),
    title: threadTitleFrom(title),
    createdAt,
    updatedAt: createdAt,
    ...(cwd !== undefined ? { cwd } : {}),
    ...(projectId ? { projectId } : {}),
    ...(openedBy ? { openedBy: structuredClone(openedBy) } : {}),
    resumeCursors: {},
    ...(modelSelection && !sameModelSelection(modelSelection, bot.modelSelection) ? { modelSelection: structuredClone(modelSelection) } : {}),
    approvalMode: approvalMode ?? approvalModeFor(bot),
    autoApprove: approvalMode ? false : Boolean(bot.autoApprove),
    alwaysAllow: approvalMode ? [] : [...(bot.alwaysAllow ?? [])],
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
