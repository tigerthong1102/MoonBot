import type { Action, Bot, Group, InstanceInfo, Message } from "@/state/store";
import type { ComposerSendSnapshot } from "@/lib/drafts";

export const supportsAgents = (instances: InstanceInfo[], candidate?: Bot) =>
  Boolean(candidate && instances.find((instance) => instance.instanceId === candidate.modelSelection.instanceId)?.capabilities?.agentsMcp);

export interface ComposerDraftSnapshot extends ComposerSendSnapshot {
  reply: Message | null;
}

export interface ComposerProps {
  paidTranscript?: import("./paid-transcript").PaidTranscript;
  bot?: Bot;
  group?: Group;
  members?: Bot[];
  onEditLast?: () => void;
  replyTo?: Message | null;
  onClearReply?: () => void;
  onConsumeReply?: () => void;
  onRestoreReply?: (message: Message, threadId: string) => void;
  /** Takes a room's send instead of the store: the room feed starts a new thread with it. */
  onSendGroup?: (action: Extract<Action, { type: "sendGroup" }>) => void;
}
