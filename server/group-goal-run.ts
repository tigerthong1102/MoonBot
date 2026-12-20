// Modified for StartupBot.
import { noticeFailure } from "./chat-notices.ts";
import { runGoalRun as runSharedGoal, type GoalRunDeps, type GoalRunMember } from "../shared/goal-runner.ts";

export * from "../shared/goal-runner.ts";

export const GROUP_GOAL_WAIT_MAX_MS = Math.max(1_000, Number(process.env.OMB_GOAL_WAIT_MAX_MS) || 30 * 60_000);

export function runGoalRun<Bot extends GoalRunMember>(deps: GoalRunDeps<Bot>): Promise<void> {
  return runSharedGoal(deps, noticeFailure);
}
