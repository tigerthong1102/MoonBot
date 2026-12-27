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

function preserveDraftRevision(current: Message, incoming: Message): Message {
  const block = current.draftBlock;
  if (block && incoming.draftBlock && incoming.draftBlock.botId === block.botId && incoming.at === current.at &&
      incoming.role === current.role &&
      (block.editedAt ?? 0) > (incoming.draftBlock.editedAt ?? 0)) {
    return { ...incoming, draftBlock: block, text: current.text };
  }
  return incoming;
}

export function reconcileDrafts(previous: Message[], incoming: Message[]): Message[] {
  if (!incoming.some(row => row.draftBlock)) return incoming;
  const edited = new Map(previous.filter(row => row.draftBlock?.editedAt).map(row => [row.id, row]));
  if (!edited.size) return incoming;
  return incoming.map(row => {
    const held = edited.get(row.id);
    return held ? preserveDraftRevision(held, row) : row;
  });
}

export function withMessagePatch<T extends { messages: Message[] }>(owner: T, incoming: Message): T {
  const messages = owner.messages.map(row => row.id === incoming.id ? preserveDraftRevision(row, incoming) : row);
  return { ...owner, messages };
}

export function preserveForkDraftRevision(state: AppState, action: ForkPanelAction): ForkPanelAction {
  const panel = state.forkPanel;
  if (action.type === "forkPanelRefresh" && panel?.kind === "bot" &&
      panel.threadId === action.threadId && panel.loadId === action.loadId) {
    const messages = reconcileDrafts(panel.messages, action.page.messages);
    return messages === action.page.messages ? action : { ...action, page: { ...action.page, messages } };
  }
  if (action.type !== "forkPanelMessage" || !action.patch || !action.message.draftBlock ||
      panel?.kind !== "bot" || panel.threadId !== action.threadId) return action;
  const current = panel.messages.find(row => row.id === action.message.id);
  return current ? { ...action, message: preserveDraftRevision(current, action.message) } : action;
}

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
