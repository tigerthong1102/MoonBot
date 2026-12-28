import { intlLocale, t } from "@/lib/i18n";
import { currentBotName } from "@/lib/usage-trace";
import { useStoreSelector } from "@/state/store-select";
import type { UsageGroup } from "./UsageSection";
import { quotaText } from "./QuotaControl";

const valid = (n: number) => Number.isSafeInteger(n) && n >= 0;
const format = (n: number) => n.toLocaleString(intlLocale());

// Raw input already includes cache reads. Chart bars, in contrast, count only fresh input.
function measured(row: UsageGroup) {
  const missing = row.unmeasuredTurns ?? 0;
  const total = row.input + row.output;
  return valid(row.turns) && valid(missing) && row.turns > 0 && missing <= row.turns && (missing < row.turns || row.hasPartialTokens || total > 0) &&
    valid(row.input) && valid(row.output) && valid(total) ? total : null;
}

function amount(row: UsageGroup) {
  const total = measured(row);
  return total === null ? "—" : t("insights.tokensCount", { tokens: (row.unmeasuredTurns ? "≥ " : "") + format(total) });
}

function Breakdown({ row }: { row: UsageGroup }) {
  const count = (n: number) => (row.unmeasuredTurns ? "≥ " : "") + format(n);
  // The ledger clamps cache to input per turn, before adding the fresh-token bars.
  const cache = row.barTokens == null ? row.cachedInput : row.input + row.output - row.barTokens;
  const cached = valid(cache) && cache > 0 && cache <= row.input;
  return <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs leading-5 text-ink-secondary">
    <span>{row.turns === 1 ? t("chat.usage.turnsOne") : t("chat.usage.turnsMany", { count: format(row.turns) })}</span>
    {measured(row) !== null && <>
      <span>{cached ? t("chat.usage.inCached", { tokens: count(row.input), cached: count(cache) })
        : t("chat.usage.inputShort", { tokens: count(row.input) })}</span>
      <span>{t("chat.usage.output", { tokens: count(row.output) })}</span>
    </>}
    {!!row.unmeasuredTurns && <span>{t("chat.usage.captionEngine")} · {format(row.turns - row.unmeasuredTurns)}/{format(row.turns)}</span>}
  </div>;
}

export function BotUsageDetails({ groups }: { groups: UsageGroup[] }) {
  const bots = useStoreSelector(state => state.bots);
  if (!groups.length) return null;
  const sorted = [...groups].sort((a, b) => (measured(b) ?? -1) - (measured(a) ?? -1));
  const total = sorted.reduce((sum, row) => sum + (measured(row) ?? 0), 0);
  const partial = sorted.some(row => row.unmeasuredTurns || measured(row) === null);
  return <section data-usage-bots="" className="min-w-0 text-sm tabular-nums [overflow-wrap:anywhere]">
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
      <h3 className="font-medium">{t("usage.history.byBot")} · {t("usage.history.byModel")}</h3>
      <span className="text-xs text-ink-secondary">{t("insights.totalTokens")} · {t("chat.usage.captionEngine")}</span>
    </div>
    {sorted.some(row => row.cachedInput > 0) && <p className="mb-2 text-xs text-ink-secondary">
      {t("usage.colNewTokens")} + {t("insights.cachedInput")} = {t("insights.totalTokens")}
    </p>}
    <div className="divide-y divide-hairline rounded-2xl border border-hairline bg-card">
      {sorted.map(row => {
        const name = currentBotName(bots, row.key.slice(4), row.label);
        const sum = measured(row);
        return <details key={row.key} className="px-4">
          <summary className="min-h-11 cursor-pointer py-3 hover:text-accent-text">
            <span className="inline-flex w-[calc(100%-1.5rem)] flex-wrap items-baseline justify-between gap-x-3 gap-y-1 align-top">
              <bdi className="min-w-0 font-medium">{name}</bdi>
              <span className="flex flex-wrap items-baseline gap-x-3">
                {!partial && valid(total) && total > 0 && sum !== null &&
                  <span className="text-xs text-ink-secondary">{t("insights.shareOfTokens", { share: quotaText(sum * 100 / total) + "%" })}</span>}
                <bdi>{amount(row)}</bdi>
              </span>
            </span>
          </summary>
          <div className="space-y-2 pb-3">
            <Breakdown row={row} />
            {row.segments?.map(model => {
              const driver = /^model:([^/]+)\//.exec(model.key)?.[1];
              return <div key={model.key} className="border-s-2 border-accent/40 ps-3">
                <div className="flex flex-wrap justify-between gap-x-2">
                  <bdi>{model.label || "—"}{driver && <span className="text-xs text-ink-secondary"> · {driver}</span>}</bdi>
                  <bdi>{amount(model)}</bdi>
                </div>
                <Breakdown row={model} />
              </div>;
            })}
          </div>
        </details>;
      })}
    </div>
  </section>;
}
