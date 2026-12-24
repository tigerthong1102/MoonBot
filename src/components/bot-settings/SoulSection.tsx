// Modified for StartupBot.
import { DesktopRow } from "../BrowserDesktopRows";
import type { Bot } from "@/state/store";
import { InstructionStudio } from "./InstructionStudio";
import { SoulField } from "../SoulField";
import { ProposalStatus } from "./ProposalStatus";
import { ReplyStyleField } from "./ReplyStyleField";
import type { BotPatch } from "./useBotSettingsDerived";
import { t } from "@/lib/i18n";

export function SoulSection({ bot, patch }: { bot: Bot; patch: (patch: BotPatch) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] leading-relaxed text-ink-secondary">
        {t("botSettings.soul.description")}
      </p>
      <ProposalStatus bot={bot} kind="chief" />
      <SoulField bot={bot} onPatch={patch} />
      {import.meta.env.VITE_STARTUPBOT_BROWSER_APP==="1" ? <DesktopRow anchor="studio" name={t("studio.title")}/> : <InstructionStudio key={bot.id} bot={bot} />}
      <ReplyStyleField bot={bot} patch={patch} />
    </div>
  );
}
