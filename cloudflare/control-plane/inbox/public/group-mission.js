const contextKeys = new Map([
  ["none", "personalInbox.groupMissionContextNone"],
  ["recent", "personalInbox.groupMissionContextRecent"],
  ["summary", "personalInbox.groupMissionContextSummary"],
]);
const approvalKeys = new Map([
  ["each-step", "personalInbox.groupMissionAsk"],
  ["automatic", "personalInbox.groupMissionAutomatic"],
]);

export function groupMissionLabels(mission, t) {
  const context = contextKeys.get(mission?.context);
  const approval = approvalKeys.get(mission?.approval);
  if (!context || !approval || typeof mission.name !== "string" || !mission.name ||
      typeof mission.instructions !== "string" || !mission.instructions) return null;
  return [t(context), t(approval)];
}
