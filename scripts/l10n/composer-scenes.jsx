import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { loadLocale, t } from "@/lib/i18n";
import { composerBuiltIns } from "@/lib/composer-commands";
import { QueuedComposerMessages } from "@/components/ComposerQueuedMessages";
import { ComposerFailedSends } from "@/components/ComposerFailedSends";
import { ComposerSourceLines } from "@/components/ComposerSourceLines";
import { SlashCommandMenu } from "@/components/SlashCommandMenu";
import { ComposerContextMenu } from "@/components/ComposerContextMenu";
import { StoreContext } from "@/state/store";
import { MentionMenu } from "@/components/MentionMenu";

const root = createRoot(document.getElementById("root"));
const unexpected = () => { throw Error("Unexpected composer fixture action"); };
window.fetch = unexpected;

const long = "InternationalOperations".repeat(4);
const choices = [
  { id: "team", name: long, team: { count: 14 } },
  { id: "all", name: "Studio", all: { count: 101 } },
  { id: "__everyone__", name: "everyone" },
];
const menu = { motion: { shown: true, exitProps: {} }, highlight: 0, onPick: unexpected, onHighlight: unexpected };
const messages = [{ id: "qa", kind: "text", role: "bot", attachments: [{ kind: "file", path: "/demo/data.csv", name: "data.csv" }] }];

function scene(view) {
  if (["commands", "mention", "unmatched"].includes(view)) {
    const commands = composerBuiltIns(true, false, true, true);
    commands.push({ kind: "skill", id: "sample", label: "/" + long, description: t("composer.command.learnDesc") });
    return <div style={{ height: "100%", display: "flex", alignItems: "end", padding: 10 }}>
      <div className="relative w-full" style={{ height: 60 }}>
        {view === "commands" ? <SlashCommandMenu {...menu} commands={commands} /> :
          <MentionMenu {...menu} choices={view === "unmatched" ? [] : choices} unmatched={long} />}
      </div>
    </div>;
  }
  if (view === "context" || view === "roomContext") {
    const context = { tokens: 169800, window: 200000 };
    const bot = { id: "one", threadId: "thread", name: long, messages, tasks: [{ threadId: "thread", usage: { context } }] };
    const group = { id: "room", memberContext: { one: context, two: { ...context, compactRequested: true } } };
    const props = view === "context" ? { bot } : { group, members: [bot, { id: "two", name: "Studio" }] };
    return <StoreContext.Provider value={{ state: {}, dispatch: unexpected }}>
      <div style={{ height: "100%", display: "flex", alignItems: "end", justifyContent: "center", padding: 16 }}>
        <ComposerContextMenu {...props} className="size-11" />
      </div>
    </StoreContext.Provider>;
  }
  if (view === "retry") return <div className="p-4">
    <ComposerFailedSends draftId="qa" onRetry={unexpected} failedSends={[{ id: "1", text: "" }, { id: "2", text: long }]} />
  </div>;
  if (view === "excerpt") return <div className="p-4">
    <ComposerSourceLines messages={messages} threadId="thread" draftId="draft" attach={unexpected} />
  </div>;
  const items = [{ queueId: "first", text: long }, { queueId: "next", text: "Studio" }];
  const stop = view === "stop" || view === "stopping";
  if (view === "capacity") items[0].reason = "capacity";
  return <div className="py-4">
    <QueuedComposerMessages items={items} oneThreadPerBot onSeePlans={unexpected}
      onSteer={view === "capacity" ? undefined : unexpected} steering={view === "stopping"}
      steerInterrupts={stop} steerMode={view === "next" ? "next" : "all"} onCancel={unexpected} onEdit={unexpected} />
  </div>;
}

window.renderScene = async (code, view) => {
  flushSync(() => root.render(null));
  document.getElementById("root").scrollTop = 0;
  if (await loadLocale(code) !== code) throw Error("Wrong locale " + code);
  flushSync(() => root.render(scene(view)));
  if (view === "context" || view === "roomContext") {
    flushSync(() => document.querySelector("[data-composer-context] button").click());
    const shortcut = document.querySelector("[data-context-fresh] kbd");
    if (view === "context" && (!shortcut || getComputedStyle(shortcut).direction !== "ltr")) throw Error("Wrong shortcut direction");
    if (!document.querySelector("[data-context-compact]")) throw Error("Missing context action");
  }
  if (view === "excerpt") flushSync(() => document.querySelector("[data-composer-sources] summary").click());
  if (view === "stop" || view === "stopping") {
    const action = document.querySelector("[data-composer-queue] button[aria-describedby]");
    const hint = document.getElementById(action?.getAttribute("aria-describedby"));
    if (!hint?.innerText || hint.innerText !== action.title || action.disabled !== (view === "stopping")) throw Error("Missing stop warning");
  }
  const expected = {
    stop: "composer.queued.stopAndSendAll", stopping: "composer.queued.stopping", capacity: "composer.queued.seePlans",
    next: "composer.queued.steerNext", retry: "composer.failed.attachment", commands: "composer.command.learnDesc",
    context: "chat.startFresh", roomContext: "contextWarning.roomRequested", mention: null, unmatched: null, excerpt: "composer.attachExcerpt",
  }[view];
  if (expected && !document.body.textContent.includes(t(expected))) throw Error("Missing " + expected + " in " + code);
  if (view === "retry" && code !== "en" && document.querySelector("[data-composer-failed] button").textContent === "Retry") {
    throw Error("Retry label needs review in " + code);
  }
  if (view === "mention" && document.querySelectorAll("[data-mention-index]").length !== 3) throw Error("Missing mentions");
  document.body.getBoundingClientRect();
  for (const animation of document.getAnimations()) {
    if (animation.effect.getComputedTiming().iterations !== Infinity) animation.finish();
  }
  await document.fonts.ready;
};
