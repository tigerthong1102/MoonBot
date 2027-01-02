import { intlLocale, t } from "@/lib/i18n";
import { planRemaining } from "./paid-models";

export function PlanAllowanceMeter({ remaining }: { remaining?: number }) {
  const label = remaining == null ? t("paidChat.updating") : planRemaining(remaining, intlLocale(), "left");
  return <>
    <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
      <span>{t("settings.plan.thisWeek")}</span>
      <bdi className="font-semibold tabular-nums">{label}</bdi>
    </span>
    <progress className="block h-2 w-full overflow-hidden rounded-full accent-accent-text [&[value]]:appearance-none [&[value]]:bg-ink/10 [&[value]::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-accent-text [&::-moz-progress-bar]:bg-accent-text"
      aria-label={t("paidChat.remaining")} aria-valuetext={label} max={100} value={remaining}/>
  </>;
}
