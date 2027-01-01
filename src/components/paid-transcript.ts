import { usageScope, useMarkPaidScope } from "@/lib/paid-usage-scope";
import { useCallback, useMemo, useState } from "react";
import { currentTaskBot, type Bot, type Message } from "@/state/store";
import { useStoreSelector } from "@/state/store-select";
import { isNewChatThread } from "@/state/new-chat";
import { usePrivateLiveRows } from "@/state/live-reply";
import { useStartupBotPlan } from "./StartupBotPlanStatus";

type Turn = { user: Message; reply?: Message; stream?: string };
const privateRows = new WeakSet<Message>();
export const isPaidRow = (row: Message) => privateRows.has(row);
export type PaidTranscript = {
  scope: string;
  newChatRevision?: number;
  paidMode: boolean;
  setPaidMode: (value:boolean) => void;
  plan: ReturnType<typeof useStartupBotPlan>;
  owner?: string;
  history: Array<{ question: string; answer: string }>;
  update: (user: Message, reply?: Message, stream?: string) => void;
  remove: (id: string) => void;
};

// A paid exchange belongs only to its signed-in owner and the open conversation.
// Never feed its local IDs into the bot's persisted parent chain or another provider.
export function usePaidTranscript(profile: Bot) {
  const session = useStoreSelector(s => isNewChatThread(profile.threadId) ? s.newChat?.session : undefined);
  const newChatRevision = useStoreSelector(s => isNewChatThread(profile.threadId) ? s.newChatRevision : undefined);
  const scope = usageScope(profile.id, profile.threadId, session);
  const plan = useStartupBotPlan();
  const owner = plan.snapshot?.accountId;
  const key = plan.membership && JSON.stringify([scope, plan.membership, newChatRevision]);
  const [records, set] = useState(() => new Map<string, Turn[]>());
  const [paidMode, setPaidMode] = useState(false);
  useMarkPaidScope(scope, paidMode);
  const current = key && paidMode ? records.get(key) : undefined;
  const last = current?.at(-1);
  const streamed = usePrivateLiveRows(last?.stream, last?.user.id);
  const update = useCallback((user: Message, reply?: Message, stream?: string) => {
    if (!key) return;
    set(previous => {
      const turns = previous.get(key) ?? [];
      if (reply && turns.at(-1)?.user.id !== user.id) return previous;
      return new Map(previous).set(key, [...(reply ? turns.slice(0, -1) : turns), {user, reply, stream}]);
    });
  }, [key]);
  const remove = useCallback((id: string) => set(previous => {
    if (!key || !previous.has(key)) return previous;
    return new Map(previous).set(key, previous.get(key)!.filter(turn => turn.user.id !== id));
  }), [key]);
  const transcript = useMemo<PaidTranscript>(() => ({
    scope, newChatRevision, owner, plan, paidMode, setPaidMode, update, remove,
    history: (current ?? []).flatMap(({user, reply}) => user.text && reply?.text ?
      [{ question: user.text, answer: reply.text }] : []),
  }), [scope, newChatRevision, owner, plan, paidMode, current, update, remove]);
  const bot = useMemo(() => {
    const result = currentTaskBot(profile);
    if (!paidMode) return result;
    const messages: Message[] = [];
    let parentId: string | null = null;
    for (const {user, reply} of current ?? []) {
      messages.push({...user, parentId});
      if (reply) messages.push(reply);
      parentId = reply?.id ?? user.id;
    }
    messages.push(...streamed);
    parentId = streamed.at(-1)?.id ?? parentId;
    for (const row of messages) privateRows.add(row);
    return {...result, messages, activeLeafId:parentId};
  }, [profile, current, streamed, paidMode]);
  return {bot, transcript};
}
