import { useLayoutEffect, useRef, useState } from "react";
import { intlLocale, t } from "@/lib/i18n";
import type { ReviewScope } from "../../shared/ken-cycle";

type Item = { id: string; cost: number };
type Statement = {
  source: string; asOf: number; unit: string; context: string;
  offers: (Item & { eligible: boolean })[];
  risks: (Item & { signal: string })[];
};
export type PendingReview = { action: string; statement: Statement };

// Check the preview before rendering file content. The server validates the complete ledger.
export function previewReview(action: string, statement: Statement, unit: string): PendingReview | undefined {
  const { offers, risks, asOf, source, context } = statement;
  if (!offers?.some(o => o.eligible) && !risks?.length) return;
  if (!Array.isArray(offers) || offers.length > 12 || !Array.isArray(risks) || risks.length > 5 ||
      typeof statement.unit !== "string" || statement.unit.trim() !== unit || typeof source !== "string" || !Number.isSafeInteger(asOf) ||
      typeof context !== "string" || risks.some(r => typeof r.signal !== "string") ||
      [offers, risks].some(rows => new Set(rows.map(r => r.id)).size !== rows.length ||
        rows.some(r => typeof r.id !== "string" || !/^[A-Z][A-Z0-9_]{0,11}$/.test(r.id) || !Number.isSafeInteger(r.cost)))) {
    throw new Error("Invalid statement preview");
  }
  return { action, statement };
}

export function KenReviewScope({ action, statement, cancel, confirm, busy, error, refreshError }: PendingReview & {
  cancel(): void; confirm(scope: ReviewScope): void; busy: boolean; error: boolean; refreshError: boolean;
}) {
  const [scope, set] = useState<ReviewScope>({ source: statement.source, asOf: statement.asOf, offers: [], covers: [] });
  const footer = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLLegendElement>(null);
  const failure = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "start" });
  }, []);
  useLayoutEffect(() => {
    const target = failure.current;
    if (!error || busy || !target) return;
    const active = document.activeElement;
    if (active !== document.body && !target.closest("fieldset")?.contains(active)) return;
    target.focus({ preventScroll: true });
    footer.current?.scrollIntoView?.({ block: "nearest" });
  }, [error, busy]);
  const items = (kind: "offers" | "covers", rows: (Item & { signal?: string })[]) => rows.length > 0 &&
    <fieldset className="min-w-0">
      <legend className="font-medium">{t(kind === "offers" ? "kenGoal.orders" : "room.review.control")}</legend>
      {rows.map(row => <label key={row.id} className="flex min-h-9 touch:min-h-11 items-center gap-2">
        <input type="checkbox" checked={scope[kind].includes(row.id)} onChange={e => {
          set({ ...scope, [kind]: e.target.checked ? [...scope[kind], row.id] : scope[kind].filter(id => id !== row.id) });
        }}/>
        <span><bdi>{row.id}</bdi>{kind === "covers" && row.signal && <> · <bdi>{row.signal}</bdi></>} · {t("usage.colCost")}{" "}
          <bdi>{row.cost.toLocaleString(intlLocale())} {statement.unit}</bdi></span>
      </label>)}
    </fieldset>;
  return <fieldset disabled={busy} className="mt-3 min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]"
    onKeyDownCapture={e => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); if (!busy) cancel(); }
    }}>
    <legend ref={heading} tabIndex={-1} className="font-medium">{t(action === "correct" ? "room.review.retry" : "room.review.ledger")} · <bdi>{scope.source}</bdi> · <bdi>{new Date(scope.asOf).toLocaleString(intlLocale())}</bdi></legend>
    <p dir="auto" className="text-ink-secondary">{statement.context}</p>
    <p>{t("room.review.scope")}</p>
    {items("offers", statement.offers.filter(o => o.eligible))}
    {items("covers", statement.risks)}
    <div ref={footer} tabIndex={-1} className="space-y-2">
      {refreshError && !error && <p role="status" className="text-warning">{t("room.review.check")}</p>}
      {error && <p ref={failure} tabIndex={-1} role="alert" className="text-warning">{t("room.review.check")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="ui-button touch:min-h-11" onClick={cancel}>{t("common.cancel")}</button>
        <button type="button" className="ui-button ui-button-primary touch:min-h-11"
          disabled={!scope.offers.length && !scope.covers.length} onClick={() => {
            footer.current?.focus({ preventScroll: true });
            confirm(scope);
          }}>
          {t("approval.action.confirm")}
        </button>
      </div>
    </div>
  </fieldset>;
}
