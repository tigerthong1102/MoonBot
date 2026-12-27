import type { ForkPanelAction } from "./fork-panel";
import type { AppState, Message } from "./store";

export type DraftBlockSaved = {
  type: "draftBlockSaved";
  botId: string;
  threadId: string;
  messageId: string;
  at: number;
  author: string;
  editedAt: number;
  text: string;
  clearRevision: number;
  deletionRevision: number;
};

// A previous save's live patch can trail a second successful receipt.
function preserveDraftRevision(current: Message, incoming: Message): Message {
  const block = current.draftBlock;
  if (block && incoming.draftBlock && incoming.draftBlock.botId === block.botId && incoming.at === current.at &&
      (block.editedAt ?? 0) > (incoming.draftBlock.editedAt ?? 0)) {
    return current;
  }
  return incoming;
}

export function withMessagePatch<T extends { messages: Message[] }>(owner: T, incoming: Message): T {
  const messages = owner.messages.map(row => row.id === incoming.id ? preserveDraftRevision(row, incoming) : row);
  return { ...owner, messages };
}

export function preserveForkDraftRevision(state: AppState, action: ForkPanelAction): ForkPanelAction {
  const panel = state.forkPanel;
  if (action.type !== "forkPanelMessage" || !action.patch || !action.message.draftBlock ||
      panel?.kind !== "bot" || panel.threadId !== action.threadId) return action;
  const current = panel.messages.find(row => row.id === action.message.id);
  return current ? { ...action, message: preserveDraftRevision(current, action.message) } : action;
}

/** Run after the store flushes live frames. Only patch a held row, never restore a removed message. */
export function reduceDraftBlockSaved(state: AppState, action: DraftBlockSaved): AppState {
  const { botId, threadId, messageId, at, author, editedAt, text } = action;
  if ((state.clearRevisions[threadId] ?? 0) !== action.clearRevision ||
      (state.botDeletionRevision[botId] ?? 0) !== action.deletionRevision) return state;
  function patch(messages: Message[]) {
    const current = messages.find(row => row.id === messageId && row.at === at);
    const block = current?.draftBlock;
    if (!current || !block || block.botId !== author || (block.editedAt ?? 0) >= editedAt) return messages;
    const draftBlock = { ...block, text, editedAt };
    const fallback = block.title ? block.title + "\n\n" + text : text;
    return messages.map(row => row === current ? { ...current, draftBlock, text: fallback } : row);
  }

  const bot = state.bots.find(candidate => candidate.id === botId && candidate.threadId === threadId);
  if (bot) {
    const messages = patch(bot.messages);
    if (messages !== bot.messages) state = { ...state, bots: state.bots.map(item => item === bot ? { ...bot, messages } : item) };
  }
  const panel = state.forkPanel;
  if (panel?.kind === "bot" && panel.ownerId === botId && panel.threadId === threadId) {
    const messages = patch(panel.messages);
    if (messages !== panel.messages) state = { ...state, forkPanel: { ...panel, messages } };
  }
  return state;
}
