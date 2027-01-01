// Modified for StartupBot.
import { ActionIcon } from "@/components/ActionIcon";
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { Result } from "vega-embed";
import { DATA_LIMITS, DATA_ROUTES, type DataPage } from "../../../shared/data-surface";
import { vegaConfig } from "../../../shared/vega-config";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import type { ColorScheme } from "@/lib/color-scheme";
import { inspectDatum, plottedData, type ChartMark } from "./chart-inspection";
import { rowObjects, type Cell } from "./data-format";

export interface DataChartProps {
  botId: string;
  cardId: string;
  spec: Record<string, unknown>;
  rowCount: number | undefined;
  theme: ColorScheme;
  revision?: string;
  /** Drawn in a chat message: the legend sits above the plot so a narrow message keeps the plot wide. */
  inline?: boolean;
}

export function chartConfig(theme: ColorScheme, inline = false): Record<string, unknown> {
  const config = vegaConfig(theme);
  return inline ? { ...config, legend: { ...(config.legend as Record<string, unknown>), orient: "top", direction: "horizontal", titleOrient: "left" } } : config;
}

export async function fetchChartRows(botId: string, cardId: string, rowCount: number | undefined, signal?: AbortSignal): Promise<Array<Record<string, Cell>>> {
  const rows: Array<Record<string, Cell>> = [];
  let offset = 0;
  let total = Math.min(rowCount ?? DATA_LIMITS.pageSize, DATA_LIMITS.chartMaxMarks);
  while (offset < total) {
    signal?.throwIfAborted();
    const page = await api<DataPage>(DATA_ROUTES.page(botId), {
      method: "POST",
      body: JSON.stringify({ cardId, offset, limit: Math.min(DATA_LIMITS.pageSize, total - offset) }),
      signal,
    });
    rows.push(...rowObjects(page.columns, page.rows));
    total = Math.min(page.rowCount, DATA_LIMITS.chartMaxMarks);
    if (page.rows.length === 0) break;
    offset += page.rows.length;
  }
  return rows;
}

/** Concat and repeat specs size their own children, so only unit and layer specs get the width. */
export function bindChartRows(spec: Record<string, unknown>, rows: Array<Record<string, Cell>>): Record<string, unknown> {
  const datasets = { ...(spec.datasets as Record<string, unknown> | undefined), table: rows };
  const unit = "mark" in spec || "layer" in spec;
  return {
    ...spec,
    ...(spec.data ? {} : { data: { name: "table" } }),
    datasets,
    ...(unit ? { width: "container", autosize: { type: "fit", contains: "padding" } } : {}),
  };
}

export function DataChart({ botId, cardId, spec, rowCount, theme, revision, inline = false }: DataChartProps) {
  const [inspection, setInspection] = useState<{ marks: ChartMark[]; index: number } | null>(null);
  const inspector = useRef<(() => void) | null>(null);
  const inspectButton = useRef<HTMLButtonElement>(null);
  const mark = inspection?.marks[inspection.index];
  const host = useRef<HTMLDivElement>(null);
  const displayed = useRef<{ result: Result; naturalHeight?: number } | null>(null);
  const [state, setState] = useState<{ loading: boolean; error: string | null }>({ loading: true, error: null });
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => {
      const current = displayed.current;
      if (!current) return;
      if (current.naturalHeight && element.clientHeight > 0) current.result.view.height(Math.min(current.naturalHeight, element.clientHeight));
      void current.result.view.resize().runAsync().catch(() => undefined);
    });
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      displayed.current?.result.finalize();
      displayed.current = null;
      element.replaceChildren();
    };
  }, []);
  const specText = JSON.stringify(spec);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let alive = true;
    let candidate: HTMLDivElement | undefined;
    let candidateResult: Result | undefined;
    let committed = false;
    const abort = new AbortController();
    const discardCandidate = () => {
      candidateResult?.finalize();
      candidateResult = undefined;
      candidate?.remove();
    };
    setState({ loading: displayed.current === null, error: null });
    void (async () => {
      const [{ default: embed }, rows] = await Promise.all([import("vega-embed"), fetchChartRows(botId, cardId, rowCount, abort.signal)]);
      if (!alive) return;
      let rowKey = "__startupbotQueryRow";
      while (rows.some(row => Object.hasOwn(row, rowKey)) || specText.includes(rowKey)) rowKey += "_";
      const data = inline ? rows.map((row, i) => ({ ...row, [rowKey]: i + 1 })) : rows;
      const bound = bindChartRows(JSON.parse(specText) as Record<string, unknown>, data);
      const unit = "mark" in bound || "layer" in bound;
      let naturalHeight = unit && typeof bound.height === "number" ? bound.height : undefined;
      if (naturalHeight && element.clientHeight > 0) bound.height = Math.min(naturalHeight, element.clientHeight);
      // Attached but out of flow: Vega measures the real width without hiding the last good chart.
      candidate = document.createElement("div");
      Object.assign(candidate.style, { position: "absolute", top: "0", left: "0", width: "100%", visibility: "hidden" });
      candidate.setAttribute("aria-hidden", "true");
      element.append(candidate);
      // SAFETY: the server validated the spec against Vega-Lite's schema and rendered it once headlessly; embed throws
      // on anything it still rejects.
      const embedded = await embed(candidate, bound as Parameters<typeof embed>[1], { actions: false, ast: true, config: chartConfig(theme, inline) });
      candidateResult = embedded;
      if (!alive) { discardCandidate(); return; }
      naturalHeight ??= unit ? candidate.clientHeight || undefined : undefined;
      let fittedHeight = bound.height;
      while (naturalHeight && element.clientHeight > 0) {
        const height = Math.min(naturalHeight, element.clientHeight);
        if (height === fittedHeight) break;
        embedded.view.height(height);
        await embedded.view.resize().runAsync();
        if (!alive) { discardCandidate(); return; }
        fittedHeight = height;
      }
      if (inline) {
        function inspect(clicked?: unknown) {
          if (displayed.current?.result !== embedded) return;
          const marks: ChartMark[] = [];
          let index = -1;
          // Vega 6 returns a Scenegraph with a root mark; vega-typings declares the root itself.
          for (const datum of plottedData(embedded.view.scenegraph() as Parameters<typeof plottedData>[0])) {
            const mark = inspectDatum(datum, rows, rowKey);
            if (!mark) continue;
            if (datum === clicked) index = marks.length;
            marks.push(mark);
          }
          if (marks.length && (clicked === undefined || index >= 0)) setInspection({ marks, index: Math.max(0, index) });
        }
        embedded.view.addEventListener("click", (_event, item) => { if (item?.datum) inspect(item.datum); });
        inspector.current = inspect;
      } else inspector.current = null;
      setInspection(null);
      const previous = displayed.current;
      candidate.style.position = "";
      candidate.style.visibility = "";
      candidate.removeAttribute("aria-hidden");
      element.replaceChildren(candidate);
      displayed.current = { result: embedded, naturalHeight };
      committed = true;
      previous?.result.finalize();
      setState({ loading: false, error: null });
    })().catch((cause) => {
      if (!committed) discardCandidate();
      if (alive) setState({ loading: false, error: cause instanceof Error ? cause.message : String(cause) });
    });
    return () => {
      alive = false;
      abort.abort();
      if (!committed) discardCandidate();
    };
  }, [botId, cardId, specText, rowCount, theme, revision, inline]);
  return (
    <div className="relative min-h-0 w-full flex-1" data-testid="data-chart">
      <div ref={host} className="relative h-full w-full" />
      {inline && inspector.current && <button aria-expanded={!!mark} ref={inspectButton} type="button" className="ui-button ui-button-sm absolute top-1 end-1"
        onClick={() => { if (mark) setInspection(null); else inspector.current?.(); }}>{t("knowledge.chartMark")}</button>}
      {inline && inspection && mark && <aside className="absolute inset-x-1 bottom-1 z-10 max-h-28 overflow-auto rounded-lg border border-hairline bg-panel p-2 text-xs">
        <div className="flex items-center justify-between gap-2"><strong aria-live="polite">{mark.sourceRow ? t("knowledge.chartRow", { row: mark.sourceRow }) : t("knowledge.chartMark")}</strong>
          <div className="flex gap-1">
            <button type="button" className="ui-button ui-button-sm" disabled={inspection.index === 0}
              onClick={() => setInspection({ ...inspection, index: inspection.index - 1 })} title={t("reconcile.review.previous")}><ActionIcon label={t("reconcile.review.previous")} name="ArrowLeft" /></button>
            <button type="button" className="ui-button ui-button-sm" disabled={inspection.index + 1 >= inspection.marks.length}
              onClick={() => setInspection({ ...inspection, index: inspection.index + 1 })} title={t("reconcile.review.next")}><ActionIcon label={t("reconcile.review.next")} name="ArrowRight" /></button>
            <button type="button" className="ui-button ui-button-sm" onClick={() => { setInspection(null); requestAnimationFrame(() => inspectButton.current?.focus()); }} title={t("reconcile.close")}><ActionIcon label={t("reconcile.close")} name="X" /></button>
          </div></div>
        <dl aria-live="polite">{mark.values.map(([key, value]) => <div key={key} className="flex flex-wrap gap-2"><dt>{key}</dt><dd>{String(value ?? "")}</dd></div>)}</dl>
      </aside>}
      {state.loading && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 text-[12px] text-ink-secondary" role="status">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />{t("data.chart.loading")}
        </div>
      )}
      {state.error && <p role="alert" className="absolute inset-x-0 bottom-0 z-10 max-h-20 overflow-auto rounded bg-panel/95 px-3 py-2 text-[12px] text-danger">{t("data.chart.failed", { reason: state.error })}</p>}
    </div>
  );
}
