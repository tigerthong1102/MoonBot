// Modified for StartupBot.
type ParkedRoot = { id: string; botId: string; threadId: string };

export function endParkedRoot(parkedSeats: Map<string, string>, root: ParkedRoot,
  activity: (botId: string, threadId: string) => string | undefined, idle: (botId: string, threadId: string) => void): void {
  if (parkedSeats.delete(root.id) && activity(root.botId, root.threadId) === "parked.computer") idle(root.botId, root.threadId);
}
