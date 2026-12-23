import type { Action, AppState, Group, GroupTask } from "./store";

export function patchGroupTask(state: AppState, groupId: string, threadId: string, patch: Partial<GroupTask>): AppState {
  return {
    ...state,
    groups: state.groups.map((group) => group.id !== groupId ? group : {
      ...group,
      tasks: (group.tasks ?? []).map((task) => task.threadId === threadId ? { ...task, ...patch } : task),
    }),
  };
}

type GroupPatch = Extract<Action, {type: "patchGroup"}>;

/** A browser fork can sit beside the current room. Address its task without
 * switching the room or changing the native server's group-level protocol. */
export function roomMessagePin({ id, threadId }: Pick<Group, "id" | "threadId">, pinnedMessageId: string): GroupPatch {
  const scoped = import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" ? { threadId } : {};
  return { type: "patchGroup", groupId: id, ...scoped, patch: { pinnedMessageId } };
}

export function groupPatchPath({ groupId, threadId }: GroupPatch): string {
  const room = `/api/groups/${encodeURIComponent(groupId)}`;
  return threadId ? room + "/tasks/" + encodeURIComponent(threadId) : room;
}

export function applyGroupPatch(state: AppState, { groupId, threadId, patch }: GroupPatch): AppState {
  if (threadId) {
    state = patchGroupTask(state, groupId, threadId, { pinnedMessageId: patch.pinnedMessageId || undefined });
    if (!state.groups.some(g => g.id === groupId && g.threadId === threadId)) return state;
  }
  return { ...state, groups: state.groups.map(g => g.id === groupId ? { ...g, ...patch } : g) };
}
