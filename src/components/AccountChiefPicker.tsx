import { useAccountIcons } from "@/lib/account-icons";
import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import { AnimalGallery } from "./AnimalGallery";
import { BotAvatar } from "./Avatar";

export function AccountChiefPicker({ bot }: { bot: Bot }) {
  const sync = useAccountIcons();
  if (sync?.icons) {
    return <div data-account-chief="" className="min-w-0 rounded-xl border border-hairline/40 p-3">
      <BotAvatar bot={bot} size={88} animated={false} />
      <button type="button" className="ui-button" disabled={sync.busy}
        onClick={() => void sync.choose("mascot", "")}>{t("botIdentity.resetMascot")}</button>
      <AnimalGallery selected={sync.icons.mascot || bot.mascotBody} disabled={sync.busy}
        onSelect={id => void sync.choose("mascot", id)} />
      {sync.failed && <p role="alert">{t("settings.account.connectionFailed")}</p>}
    </div>;
  }
  return null;
}
