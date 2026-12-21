// Modified for StartupBot.
// A room turn can hold a member bot's computer without identifying which member owns the turn.
// Treat such a holder as another user unless it is the requesting turn itself.
export interface CloudComputerUsersDeps {
  /** The running turn that holds this resource, if one does. */
  holder(resource: string): { threadId: string; generation: string } | undefined;
  /** The bot whose turn runs in this thread; null when the thread is not one bot's (a room's). */
  botOfThread(threadId: string): string | null;
}

export const computerResources = (owner: string, boxId: string): string[] => [`computer:box-bot:${owner}`, `computer:box:${boxId}`];

/** `asking`: the turn on whose behalf this is asked, which never counts against itself. */
export function usedByAnotherBot(owner: string, boxId: string, deps: CloudComputerUsersDeps, asking?: { threadId: string; generation: string }): boolean {
  return computerResources(owner, boxId).some((resource) => {
    const holder = deps.holder(resource);
    if (!holder) return false;
    if (asking && holder.threadId === asking.threadId && holder.generation === asking.generation) return false;
    return deps.botOfThread(holder.threadId) !== owner;
  });
}
