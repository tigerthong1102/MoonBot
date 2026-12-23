import { citationAttachment, type CitationSource } from "@/lib/citations";
import { hiddenFromSidebar, useViewerEmail } from "@/lib/default-bot";
import { addCitationToDraft } from "@/lib/drafts";
import { groupDisplayName } from "@/lib/group-name";
import { t } from "@/lib/i18n";
import { feedDraftThread } from "./room-feed/start-thread";
import { focusFeedComposer, roomFeedShows } from "@/lib/room-feed";
import { useStoreRef } from "@/state/store-ref";
import { useStoreSelector } from "@/state/store-select";
import { WorkDestination, type Destination } from "./WorkDestination";

export type ForwardSource = Pick<CitationSource, "ownerType" | "ownerId" | "threadId" | "messageId"> & {
  text: string;
  files?: string[];
};

export function workMessageQuote({ text, files }: ForwardSource) {
  const content = text.trim().replace(/\s+/gu, " ");
  const label = files?.map(name => name.split(/[\\/]/).at(-1)).filter(Boolean).join(", ");
  const preview = [label, content].filter(Boolean).join(" · ");
  if (preview.length <= 240) return preview;
  return preview.slice(0, 239).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export default function ForwardWorkMessage({ source, close }: { source: ForwardSource; close: () => void }) {
  const store = useStoreRef();
  const viewer = useViewerEmail();
  const groups = useStoreSelector(s => s.groups);
  const bots = useStoreSelector(s => s.bots);
  const { ownerType, ownerId, threadId, messageId } = source;
  const preview = workMessageQuote(source);
  const destinations: Destination[] = [];
  function target(type: "group" | "bot", id: string, thread: string, title: string, detail: string) {
    if (!thread || thread === threadId) return;
    destinations.push({
      key: type + ":" + id, title, detail,
      choose() {
        const state = store.state();
        const original = (ownerType === "bot" ? state.bots : state.groups).find(row => row.id === ownerId);
        const dest = (type === "bot" ? state.bots : state.groups).find(row => row.id === id && row.threadId === thread);
        if (!original || !dest || !preview ||
            (original.threadId === threadId && !original.messages.some(m => m.id === messageId) && !original.hasMore)) throw new Error();
        const link = citationAttachment({ ownerType, ownerId, threadId, messageId },
          { text: preview, start: 0, end: preview.length, prefix: "", suffix: "" });
        const feed = type === "group" && roomFeedShows(state.config, state.groups.find(g => g.id === id));
        addCitationToDraft(`${type}:${id}:${feed ? feedDraftThread(id) : thread}`, link, false);
        store.dispatch({ type: "select", id });
        if (feed) requestAnimationFrame(() => focusFeedComposer(id));
      },
    });
  }
  const viewOnly = new Set(bots.filter(bot => bot.yourAccess === "view").map(bot => bot.id));
  for (const g of groups) if (!g.dm && !g.memberIds.some(id => viewOnly.has(id))) target("group", g.id, g.threadId, groupDisplayName(g), t("composer.mention.groups"));
  for (const b of bots) if (!b.hidden && !viewOnly.has(b.id) && !hiddenFromSidebar(b, viewer)) target("bot", b.id, b.threadId, b.name, t("composer.mention.bots"));
  return <WorkDestination title={t("trace.action.forward")} preview={preview} choices={destinations} close={close} />;
}
