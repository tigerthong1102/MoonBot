import { api, type Bot } from "@/state/store";
import { useStoreDispatch } from "@/state/store-select";
import { useAdvancedMode } from "@/lib/interface-mode";
import { t } from "@/lib/i18n";
import { BotAvatar } from "./Avatar";
import { RenameTitle } from "./RenameTitle";

/** A chat with no messages yet: the bot, its name (renamable in Advanced) and what it is for. */
export function EmptyChat({ bot }: { bot: Bot }) {
  const dispatch = useStoreDispatch();
  const advanced = useAdvancedMode();
  if (import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" && bot.id === "welcome") {
    return <div className="flex flex-1 flex-col items-center px-4 py-[clamp(2rem,14dvh,10rem)] text-center">
      <img alt="" width={64} height={64} className="mb-3 size-16" src="/startupbot-icon-192.png" />
      <h1 className="text-[26px] font-semibold tracking-tight text-ink">StartupBot</h1>
      <p className="mt-1 text-[length:var(--chat-text-font-size)] font-semibold text-ink-secondary">{t("brand.slogan")}</p>
    </div>;
  }
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 py-24 text-center">
      <BotAvatar bot={bot} state="idle" size={64} motion="none" motionKey={0} />
      {!advanced ? <div className="text-[length:var(--chat-text-font-size)] font-semibold text-ink">{bot.name}</div> : <RenameTitle
        value={bot.name}
        onCommit={(name) => {
          if (window.ogb?.remoteClient?.active) {
            void api(`/api/bots/${bot.id}/profile`, { method: "PATCH", body: JSON.stringify({ name }) })
              .then(({ bot: updated }) => dispatch({ type: "botPatched", bot: updated }))
              .catch((cause) => dispatch({ type: "error", message: cause instanceof Error ? cause.message : String(cause) }));
          } else {
            dispatch({ type: "updateBot", botId: bot.id, patch: { name } });
          }
        }}
        className="text-[length:var(--chat-text-font-size)] font-semibold text-ink"
        inputClassName="rounded bg-inset px-1.5 py-0.5 text-center text-[length:var(--chat-text-font-size)] font-semibold"
      />}
      <div className="max-w-[360px] text-[14px] text-ink-secondary">
        {bot.description || t("chat.emptyPrompt")}
      </div>
    </div>
  );
}
