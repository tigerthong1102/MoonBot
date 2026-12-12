// Persisted in handoff copies and replayed to providers. Keep these strings stable for old transcripts.
export const workBotMarkers = {
  held: "[This work is held for review. Do not execute it automatically.]",
  cancelled: "[This earlier request was stopped. Its execution status may be uncertain. Do not execute or repeat it automatically; check its results and ask before retrying.]",
  uncertain: "[This earlier request may already have started. Do not repeat it automatically; check its results and ask before retrying.]",
  heldCopy: "[This request was sent to another bot and held for review. Do not execute it automatically.]",
  interrupted: "[This request was handed to another bot, but its execution status is uncertain. Do not repeat it here; check the assigned bot before any retry.]",
  assigned: "[This request was assigned to another bot. Do not execute or repeat it here; continue the work in the assigned bot.]",
} as const;
