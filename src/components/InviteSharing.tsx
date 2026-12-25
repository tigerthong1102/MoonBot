import { useState } from "react";
import { Copy, Share2 } from "lucide-react";
import { openExternalLink } from "@/lib/app-links";
import { copyText } from "@/lib/copy-text";
import { activeLocale, isolateLtr } from "@/lib/i18n";
import { friendDownloadUrl, inviteEdition } from "../../shared/friend-invite";

const chats = new Map([
  ["Zalo", "https://chat.zalo.me/"],
  ["Messenger", "https://www.facebook.com/messages/"],
]);

export function InviteSharing({ lang }: { lang: string }) {
  const [note, setNote] = useState("");
  const ui = inviteEdition(activeLocale()).strings;
  const letter = inviteEdition(lang);
  const text = letter.strings.draftSubject + "\n" + friendDownloadUrl(lang);
  const shareable = typeof navigator.share === "function" && (!navigator.canShare || navigator.canShare({ text }));
  const apps = [...new Set([...letter.apps, "WhatsApp"])];
  const mobile = /Android|iPhone|iPad/i.test(navigator.userAgent);
  const useSheet = (app: string) => shareable && (mobile || !chats.has(app));
  if (shareable && mobile) apps.push("SMS");
  const label = (template: string, app: string) => template.replace("{app}", () => isolateLtr(app));

  async function share(app?: string) {
    setNote("");
    try {
      if (app === "WhatsApp" || app === "LINE") {
        const base = app === "LINE" ? "https://line.me/R/share?text=" : "https://wa.me/?text=";
        await openExternalLink(base + encodeURIComponent(text));
      } else if (shareable && (!app || useSheet(app))) {
        if (app) setNote(label(ui.choose, app));
        await navigator.share({ text });
        setNote("");
      } else if (app) {
        if (await copyText(text) !== "copied") return setNote(ui.copyFailed);
        setNote(label(ui.paste, app));
        const chat = chats.get(app);
        if (chat) await openExternalLink(chat);
      }
    } catch (error) {
      setNote(error instanceof Error && error.name === "AbortError" ? "" : ui.shareFailed);
    }
  }

  return <div className="flex flex-col gap-1 border-t border-hairline pt-3">
    <div className="flex flex-wrap items-center justify-center gap-1">
      {apps.map(app => {
        const viaMenu = app !== "WhatsApp" && app !== "LINE";
        return <button key={app} type="button" onClick={() => void share(app)}
          title={viaMenu && useSheet(app) ? label(ui.choose, app) : undefined}
          className="ui-button ui-button-ghost ui-button-pill">
          {viaMenu && (useSheet(app) ? <Share2 size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />)}
          <bdi>{app}</bdi>
        </button>;
      })}
      {shareable && <button type="button" className="ui-button ui-button-ghost ui-button-pill max-w-full whitespace-normal" onClick={() => void share()}>
        <Share2 size={15} aria-hidden="true" />{ui.share}
      </button>}
    </div>
    {note && <p role="status" className="text-[13px] text-ink-secondary">{note}</p>}
  </div>;
}
