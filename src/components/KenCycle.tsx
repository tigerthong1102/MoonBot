import { KenReviewScope, previewReview, type PendingReview } from "./KenReviewScope";
import { KenFigures } from "./KenFigures";
import { ViewerBoundary } from "./file-viewers/ViewerBoundary";
import { CalendarClock, ChevronDown, Upload } from "lucide-react";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { intlLocale, t } from "@/lib/i18n";
import { Select } from "./Select";
import { api } from "@/state/api";
import type { Group } from "@/state/store";
import { hasReviewPicks, hasReviewTable, isAggregateHistory, type Adviser, type Inaction, type Mandate, type ReviewScope, type Snapshot } from "../../shared/ken-cycle";

const chip = "ui-button max-w-full whitespace-normal [overflow-wrap:anywhere] touch:min-h-11 text-sm";
const field = "ui-input block w-full min-w-0 mt-1 p-2 bg-control rounded-lg border border-ink-tertiary";
const localTime = (ms: number) => new Date(ms).toLocaleString(intlLocale(), { dateStyle: "medium", timeStyle: "medium" });
const stateLabel = { waiting: "personalInbox.waiting", paused: "settings.aiTwin.paused", running: "kenGoal.running", blocked: "kenGoal.blocked" } as const;
function toggle(list: string[], id: string) {
  return list.includes(id) ? list.filter(s => s !== id) : [...list, id];
}

function Setup({ snapshot, group, submit, busy, cancel }: {
  snapshot: Snapshot; group: Group; submit(data: Mandate): void; busy: boolean; cancel(): void;
}) {
  const { seats, schedule, shared } = snapshot;
  const old = schedule?.config;
  const chiefs = seats.filter(p => p.chair);
  // Only retain assignments the owner can still see and edit. Do not add a
  // replacement or switch to a different chair without an explicit selection.
  const available = (ids: string[]) => ids.filter(id => seats.some(p => p.id === id && !p.chair));
  const incumbent = chiefs.find(p => p.id === old?.chair);
  const [chair, setChair] = useState(incumbent?.id ?? (!old && chiefs.length === 1 ? chiefs[0]!.id : ""));
  const [staff, setStaff] = useState(() => available(old?.staff ?? []));
  const [council, setCouncil] = useState(Boolean(old?.advisers.length));
  const [advisers, setAdvisers] = useState(() => {
    const pool = available(old?.advisers ?? group.kenBoardIds ?? []);
    // A large interactive board must never silently opt in a subset for scheduled reviews.
    return !old && pool.length > 12 ? [] : pool;
  });
  const [seatCount, setSeatCount] = useState(old?.seats ?? 2);
  const [cases, setCases] = useState(JSON.stringify(old?.twin?.precedents ?? []));
  const [twin, setTwin] = useState(Boolean(old?.twin));
  const selected = council ? advisers : [];
  const ids = [chair, ...staff, ...selected];
  const model = (id: string) => seats.find(p => p.id === id)?.model.split("/").pop()?.toLowerCase();
  let precedents: NonNullable<Mandate["twin"]>["precedents"];
  try { precedents = cases.trim() ? JSON.parse(cases) : []; } catch { /* Keep invalid draft visible. */ }
  const distinct = new Set(selected.map(model).filter(m => m && m !== model(chair))).size;
  const valid = (!twin || Array.isArray(precedents)) && ids.every(id => model(id)) && new Set(ids).size === ids.length && staff.length >= 2 &&
    (!council || distinct >= seatCount);
  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || busy) return;
    const data = new FormData(event.currentTarget);
    const str = (key: string) => String(data.get(key) ?? "").trim();
    submit({
      goal: str("goal"), language: intlLocale(), unit: old?.unit ?? str("unit"), warning: old?.warning ?? Number(str("warning")),
      everyDays: Number(str("everyDays")), first: new Date(str("first")).getTime(), chair, staff, advisers: selected,
      seats: council ? seatCount : 2,
      twin: twin ? { growth: str("growth"), risk: str("risk"), lessons: str("lessons").split(/\r?\n/).map(x => x.trim()).filter(Boolean),
        sharedId: str("share") ? shared : undefined, precedents } : undefined,
    });
  };
  const first = new Date(Math.max(schedule?.due ?? 0, Date.now()));
  const date = new Date(+first - first.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const choices = (chosen: string[], other: string[], set: (ids: string[]) => void, max: number) =>
    seats.filter(p => !p.chair).map(p => <label key={p.id} className="flex min-h-10 items-center gap-2">
      <input type="checkbox" checked={chosen.includes(p.id)} disabled={!chosen.includes(p.id) && (other.includes(p.id) || chosen.length >= max)}
        onChange={() => set(toggle(chosen, p.id))} />
      <span className="min-w-0 break-words"><bdi>{p.name}</bdi> <small className="text-ink-secondary">{p.specialty !== p.name && p.specialty + " · "}{p.model}</small></span>
    </label>);
  return <form onSubmit={save} className="mt-3">
    <fieldset className="space-y-3" disabled={busy}>
      <label className="block">{t("kenGoal.company.goalField")}<input className={field} name="goal" required maxLength={500} defaultValue={old?.goal}/></label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label>{t("room.review.unit")}<input className={field} required name="unit" maxLength={32} readOnly={!!old} defaultValue={old?.unit}/></label>
        <label>{t("room.review.warning")}<input className={field} required name="warning" type="number" min={0} readOnly={!!old} defaultValue={old?.warning ?? 0}/></label>
        <label>{t("mobileChat.aiState_planned")}<input className={field} type="datetime-local" name="first" required defaultValue={date}/></label>
        <label>{t("room.review.cadence")}<input type="number" required className={field} min={1} max={365} name="everyDays" defaultValue={old?.everyDays ?? 7}/></label>
      </div>
      <label className="block">CEO<Select className="mt-1 w-full" value={chair} required disabled={!!incumbent} onChange={e => setChair(e.target.value)}>
        <option value="">—</option>{chiefs.map(p => <option key={p.id} value={p.id}>{p.name} · {p.model}</option>)}
      </Select></label>
      <section><strong>{t("room.review.staff")} · {staff.length}/2+</strong>{choices(staff, selected, setStaff, 10)}</section>
      <label className="flex items-center gap-2"><input type="checkbox" checked={council} onChange={() => setCouncil(!council)}/>AI Council</label>
      {council && <section>
        {choices(advisers, staff, setAdvisers, 12)}
        <label>{t("room.panel.members")}<Select className="mt-1 w-full" name="seats" value={seatCount}
          onChange={e => setSeatCount(Number(e.target.value))}><option>2</option><option>3</option></Select></label>
        {distinct < seatCount && <p className="text-sm text-ink-secondary" role="status">
          {t("room.review.models", { count: distinct, total: seatCount })}
        </p>}
      </section>}
      <label className="flex items-center gap-2"><input type="checkbox" checked={twin} onChange={() => setTwin(!twin)}/>AI Twin</label>
      {twin && <section className="space-y-2">
        <label className="block">{t("room.review.growth")}<input name="growth" required className={field} defaultValue={old?.twin?.growth} maxLength={200}/></label>
        <label className="block">{t("room.review.risk")}<input name="risk" required className={field} defaultValue={old?.twin?.risk} maxLength={200}/></label>
        <label className="block">{t("room.review.lessons")}<textarea className={field} name="lessons" defaultValue={old?.twin?.lessons.join("\n")}/></label>
        <details><summary className="cursor-pointer text-xs touch:min-h-11 touch:py-2">{t("room.review.lessons")} · JSON</summary>
          <textarea className={field} aria-label="AI Twin JSON" value={cases} onChange={e => setCases(e.target.value)}/>
          {!Array.isArray(precedents) && <span role="alert">{t("room.review.check")}</span>}
        </details>
        {shared && <label className="block"><input name="share" type="checkbox" defaultChecked={old?.twin?.sharedId === shared}/> AI Twin · {t("room.kenSource")} · <bdi>{snapshot.excerpt}</bdi></label>}
      </section>}
      <p className="text-xs leading-relaxed text-ink-secondary">{t("room.review.consent")}</p>
      <div className="flex flex-wrap gap-2 justify-end">
        <button type="button" className={chip} onClick={cancel}>{t("common.cancel")}</button>
        <button type="submit" className={chip + " ui-button-primary"} disabled={!valid}>{t("common.save")}</button>
      </div>
    </fieldset>
  </form>;
}

function blockedReason(failure?: string) {
  switch (failure) {
    case "budget": return t("server.usageCap.noticeTitle") + " · " + t("room.review.interrupted");
    case "approval": return t("room.review.scope");
    case "expired": return t("room.review.expired");
    case "reconcile": return t("room.review.reconcile");
    case "liquidity": return t("room.review.liquidity");
    case "interrupted": return t("room.review.interrupted");
    default: return t("room.review.check");
  }
}

function OpportunityCost({ amount, plan }: { amount: React.ReactNode; plan: string }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  return <div className="mt-1">
    <button type="button" className="max-w-full text-start font-medium touch:min-h-11 touch:py-2"
      aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      <ChevronDown aria-hidden="true" size={12} className={expanded ? "me-1 inline-block rotate-180" : "me-1 inline-block"}/>
      {t("room.review.opportunity")} · {amount}
    </button>
    <p id={id} hidden={!expanded} className="mt-1.5 text-xs">{t("room.review.opportunityBasis")} · <bdi>{plan}</bdi></p>
  </div>;
}

type ReportProps = { data: NonNullable<Snapshot["schedule"]> };

function ForecastRatings({ data }: ReportProps) {
  if (!data.ratings.length) return null;
  const fmt = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 6 }).format;
  return <details><summary className="cursor-pointer touch:min-h-11 touch:py-2">{t("room.review.accuracy")} · 30 / 90 / 365</summary>
      {data.ratings.map(a => <p key={a.id} className="my-1 text-xs">{data.members.find(m => m.id === a.id)?.model} · {a.scores.map(v => v.score == null ? "—" : fmt(v.score) + " (" + v.samples + ")").join(" / ")}</p>)}
    </details>;
}

function HistoricalTotals({ data }: ReportProps) {
  const r = data.last!;
  const fmt = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 6 }).format;
  return <section className="space-y-2 rounded-lg bg-control p-3 [overflow-wrap:anywhere]">
    <strong>{t("room.review.previous")} · <bdi>{new Date(r.asOf).toLocaleDateString(intlLocale())}</bdi></strong>
    <p>{t("room.kenSource")} · <bdi>{r.source}</bdi></p>
    <p className="tabular-nums">{t("room.review.recordedHeadroom")} · <bdi>{fmt(r.headroom)} {data.config.unit}</bdi></p>
    <p className="text-sm text-ink-secondary" role="status">{t("room.review.unlinked")}</p>
    <ForecastRatings data={data}/>
  </section>;
}

function Report({ data }: ReportProps) {
  if (!data.last) return null;
  const fallback = <p role="alert" className="text-sm text-warning">{t("room.review.check")}</p>;
  const r = data.last;
  const history = isAggregateHistory(r);
  if (!hasReviewTable(r.analysis, r.structured) || !hasReviewPicks(r, r.structured, history)) return fallback;
  if (history && (typeof r.source !== "string" || !r.source.trim() || !Number.isFinite(r.headroom) ||
      !Number.isFinite(r.asOf) || !Number.isFinite(new Date(r.asOf).valueOf()))) return fallback;
  return <ViewerBoundary key={data.key + ":" + data.revision} fallback={fallback}>
    {history ? <HistoricalTotals data={data}/> : <ReportBody data={data}/>}
  </ViewerBoundary>;
}

function ReportBody({ data }: ReportProps) {
  const r = data.last!;
  const number = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 6 });
  const fmt = number.format;
  const plan = r.decision.pick == null ? null : r.analysis.options[r.decision.pick];
  const projection = r.evidence.options?.find(option => option.pick === r.decision.pick);
  const projected = projection?.spareCash;
  const delay = r.delay;
  const alternatives = new Map<string, NonNullable<typeof delay>["switches"]>();
  for (const option of delay?.switches ?? []) {
    const key = option.pick + ":" + option.spareCash;
    alternatives.set(key, [...(alternatives.get(key) ?? []), option]);
  }
  const scenario = (id: string, days: number, rate: number) => {
    const risk = r.analysis.risks.find(v => v.id === id);
    const i = [30, 90, 365].indexOf(days);
    const exposure = risk?.exposure?.[i];
    if (!risk || !plan || i < 0 || exposure == null || risk.avoidedBps == null || !Number.isFinite(rate)) return null;
    const residual = plan.cover === id ? 1 - risk.avoidedBps / 10000 : 1;
    return plan.expected[i]! + (risk.loss[i]! - rate * exposure) * residual;
  };
  const delta = new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 6, signDisplay: "exceptZero" });
  const money = (value: string) => <bdi className="inline-block max-w-full [overflow-wrap:anywhere]">{value} {data.config.unit}</bdi>;
  const signed = (n: number) => money(delta.format(n));
  const describePlan = (index: number) => {
    const option = r.analysis.options[index];
    if (!option) return "—";
    const control = option.cover && t("room.review.control") + " · " + option.cover;
    return [...option.jobs, control].filter(Boolean).join(" + ") || t("room.review.noAction");
  };
  const waiting = r.analysis.options.filter(p => p.jobs.length === 0);
  const idle = waiting.find(p => !p.cover);
  const complete = r.analysis.risks.every(risk => risk.reviewExcluded || waiting.some(p => p.cover === risk.id) ||
    (risk.cost != null && risk.cost > r.headroom));
  const bestWait = complete && idle?.expected.map((_, i) =>
    waiting.reduce((a, b) => b.expected[i]! > a.expected[i]! ? b : a, idle));
  const rowLabel = "text-start [overflow-wrap:anywhere]";
  const cell = "px-0.5 py-1";
  const differences = (label: string, baseline: typeof waiting, showControl = false) => plan && <tr>
    <th scope="row" className={rowLabel + " font-normal"}><bdi dir="ltr">Ken − (<bdi>{label}</bdi>)</bdi></th>
    {baseline.map((p, i) => <td key={i} className={cell}>
      {delta.format(plan.expected[i]! - p.expected[i]!)}
      {showControl && <bdi className="block text-ink-secondary [overflow-wrap:anywhere]">{p.cover || t("room.review.noAction")}</bdi>}
    </td>)}
  </tr>;
  const headings = <thead className="sticky top-0 bg-panel"><tr>
    <th scope="col" className="text-start">{data.config.unit}</th>
    {[30,90,365].map(d => <th scope="col" className={cell} key={d}>{t("blueprint.days", { days: d })}</th>)}
  </tr></thead>;
  const inaction = (c: Inaction) =>
    c.withoutOrders?.cover && c.noAction != null && <>
      <span className="mt-1 block tabular-nums">{t("room.review.noOrders")} · <bdi>{t("room.review.control")} · {c.withoutOrders.cover}</bdi> · {money(fmt(c.withoutOrders.expected))}</span>
      <span className="block tabular-nums">{t("room.review.noAction")} · {money(fmt(c.noAction))}</span>
    </>;
  return <section className="space-y-2 rounded-lg bg-control p-3">
    <strong>Ken · {t("kenGoal.recommendation")} · {data.count} · {new Date(r.asOf).toLocaleDateString(intlLocale())}</strong>
    <p><strong>{t("kenGoal.next")}</strong> · {r.structured
      ? <>{t("kenGoal.checkFirst")} · <bdi>{r.decision.pick == null ? t("kenGoal.review") : describePlan(r.decision.pick)}</bdi></>
      : <bdi><KenFigures text={r.decision.next}/></bdi>}</p>
    <p className="break-words tabular-nums">{t("room.review.recordedHeadroom")} · {money(fmt(r.headroom))}</p>
    {r.treasuryCheck && <p role="status" className="text-warning">
      {r.verifyOpening && <strong>{t("room.review.previous")} · </strong>}{t("room.review.reconcile")}
    </p>}
    {r.headroom <= data.config.warning && <p role="status" className="text-warning">
      {t("room.review.warning")} · {money(fmt(r.headroom) + " ≤ " + fmt(data.config.warning))}
    </p>}
    {plan && projected != null && <p className="break-words tabular-nums">
      {t("room.review.buffer")} · <bdi>{describePlan(r.decision.pick!)}</bdi> · {money(fmt(projected))}
      {!!projection?.fundingGap && <strong className="block text-warning" role="status">
        {t("room.review.fundingGap")} · {money(fmt(projection.fundingGap))}
      </strong>}
      {projected <= data.config.warning && <strong className="block text-warning" role="status">
        {t("room.review.warning")} {money(fmt(data.config.warning))}
      </strong>}
    </p>}
    {r.structured ? <>
      {plan && idle && plan !== idle && <div className="space-y-1 text-sm tabular-nums">
        <p><bdi dir="ltr">Ken − (<bdi>{t("room.review.noAction")}</bdi>)</bdi></p>
        <div className="flex flex-wrap gap-3">{plan.expected.map((v, i) => <span key={i}>
          {t("blueprint.days", { days: [30, 90, 365][i]! })} · {signed(v - idle.expected[i]!)}
        </span>)}</div>
      </div>}
      <p className="text-sm text-ink-secondary">{t("room.review.comparisonOnly")}</p>
    </> : <>
      <p dir="auto" className="leading-relaxed"><KenFigures text={r.decision.basis}/></p>
      <p><strong>{t("room.review.risk")}</strong> · <bdi><KenFigures text={r.decision.reverse}/></bdi></p>
    </>}
    {delay && <div className="space-y-1 break-words rounded-md border border-hairline p-2 text-sm tabular-nums">
      <strong className="block text-warning" role="status">
        {t("room.review.delayed")} · {money(fmt(delay.spareCash))}
        <span className="block text-xs font-normal">{t("room.review.warning")} · {money(fmt(delay.warning))}</span>
      </strong>
      {!r.structured && alternatives.size > 0 && <p className="text-xs">{t("room.review.comparisonOnly")}</p>}
      {Array.from(alternatives, ([key, scenarios]) => {
        const { pick, spareCash } = scenarios[0]!;
        return <div key={key} className="mt-2 border-t border-hairline pt-2">
          <strong><bdi>{describePlan(pick)}</bdi></strong> · {t("room.review.buffer")} · {money(fmt(spareCash))}
          <p>{t("room.review.switchCash")} · {signed(spareCash - delay.spareCash)}</p>
          {scenarios.map(v => <div key={v.days.join(",")} className="mt-1">
            <span className="block">{t("room.review.switchNet")} · {v.days.map(days => t("blueprint.days", { days })).join(" / ")}
              {v.baselineDelta == null && <> · {signed(v.netDelta)}</>}
            </span>
            {v.baselineDelta != null && <>
              <span className="block">{t("room.review.baseline")} · {signed(v.baselineDelta)}</span>
              <span className="block">{t(v.signals && v.signals.length > 1 ? "room.review.combined" : "room.review.scenario")} · <bdi>{v.signals?.join(" + ")}</bdi> · {signed(v.netDelta)}</span>
            </>}
            {v.opportunity && <OpportunityCost amount={money(fmt(v.opportunity.cost))} plan={describePlan(v.opportunity.pick)}/>}
          </div>)}
        </div>;
      })}
    </div>}
    {r.evidence.combined?.map(c => {
      const pick = r.decision.pick;
      if (pick == null || c.byPick[pick] == null) return null;
      return <p className="rounded-md border border-hairline p-2 text-sm" key={c.days}>
        <strong>{t("room.review.combined")} · <bdi>{c.ids.join(" + ")}</bdi> · <span className="inline-block">{t("blueprint.days", { days: c.days })}</span></strong>
        <span className="mt-1 block tabular-nums"><bdi>{describePlan(pick)}</bdi> · {money(fmt(c.byPick[pick]))}</span>
        {inaction(c)}
      </p>;
    })}
    {r.evidence.checks.flatMap(v => v.cases.map((c, i) => {
      const value = c.conflict ? null : scenario(v.id, v.days, c.affected / c.trials);
      const joint = r.decision.pick != null && c.origin === "ledger" &&
        r.evidence.combined?.some(group => group.days === v.days && group.ids.includes(v.id));
      return <details open={!joint} className="rounded-md border border-hairline p-2 text-xs" key={v.id + "-" + v.days + "-" + i}>
        <summary className="cursor-pointer py-1 touch:min-h-11 touch:py-2">
          {c.conflict && <strong className="block text-warning">{t("room.review.conflict")}
            {c.asOf != null && <> · {new Date(c.asOf).toLocaleDateString(intlLocale(), { timeZone: "UTC" })}</>}
          </strong>}
          <strong><bdi>{v.id}</bdi> · {c.signal} · {fmt(100 * c.affected / c.trials)}%</strong>
          <span className="mt-1 block">{c.origin === "owner" ? "AI Twin" : t("room.kenSource")} · {c.source} · {t("blueprint.days", { days: v.days })} · {c.affected}/{c.trials}</span>
        </summary>
        {value != null && r.decision.pick != null && <span className="mt-1 block tabular-nums">
          {t("room.review.scenario")} · <bdi>{describePlan(r.decision.pick)}</bdi> · {money(fmt(value))}
        </span>}
        {!c.conflict && inaction(c)}
        {!c.conflict && v.protect != null && c.net != null && <span className="mt-1 block tabular-nums">
          {t("room.review.delta")} · {describePlan(v.protect)} − ({describePlan(v.alternative)}) = {money(fmt(c.net))}
        </span>}
      </details>;
    }))}

    <details><summary className="cursor-pointer touch:min-h-11 touch:py-2">{t("room.kenSource")} · <bdi>{r.source}</bdi></summary>
      {r.structured ? <p>{t("kenGoal.operations")} · <bdi>{describePlan(r.operations.pick!)}</bdi></p> :
        <><p><KenFigures text={r.accounts.warning}/></p><p><KenFigures text={r.operations.constraint}/></p></>}
      {r.advice.map(a => <div key={a.id} className="my-2 space-y-1 border-t border-hairline pt-2 text-sm [overflow-wrap:anywhere]">
        <strong><bdi>{r.forecasts.find(f => f.id === a.id)?.model ?? a.id}</bdi></strong>
        <p>{t("server.roomCouncil.answer")}{a.pick != null && <> · <bdi>{describePlan(a.pick)}</bdi></>}</p>
        {!r.structured && <p><KenFigures text={a.reason}/></p>}
        {a.critique && <>
          <p>{t("server.roomCouncil.critique")}{a.critique.pick != null && <> · <bdi>{describePlan(a.critique.pick)}</bdi></>}</p>
          {!r.structured && <p><KenFigures text={a.critique.reason}/></p>}
        </>}
      </div>)}
      {r.change && <div className="space-y-1 border-t border-hairline pt-2 text-sm tabular-nums">
        <p>{t("kenGoal.operations")} · <bdi>{describePlan(r.change.from)}</bdi></p>
        <p><bdi>Ken</bdi> · <bdi>{describePlan(r.change.to)}</bdi></p>
        <strong className="block">{t("room.review.operationsDelta")}</strong>
        <div className="flex flex-wrap gap-3">{r.change.expectedDelta.map((value, i) =>
          <span key={i}>{t("blueprint.days", { days: [30, 90, 365][i]! })} · {signed(value)}</span>)}</div>
      </div>}
    </details>
    {!r.structured && !alternatives.size && r.analysis.options.length > 1 && <p className="text-xs text-ink-secondary">{t("room.review.comparisonOnly")}</p>}
    <details open={!r.evidence.checks.some(v => v.cases.length)}>
      <summary className="cursor-pointer py-1 touch:min-h-11 touch:py-2">{t("room.review.baseline")}</summary>
      <div className="-mx-2 max-h-80 overflow-auto"><table className="w-full text-end text-xs tabular-nums" aria-label={t("room.review.baseline")}>{headings}<tbody>
      {plan && <tr><th scope="row" className={rowLabel}>Ken · <bdi>#{r.decision.pick} · {describePlan(r.decision.pick!)}</bdi></th>{plan.expected.map((v,i) => <td className={cell} key={i}>{fmt(v)}</td>)}</tr>}
      {idle && differences(t("room.review.noAction"), idle.expected.map(() => idle))}
      {bestWait && bestWait.some(p => p.cover) && differences(t("room.review.noOrders"), bestWait, true)}
      <tr><th scope="row" className={rowLabel + " font-normal"}>{t("room.review.inaction")}</th>{r.analysis.costsOfInaction.map((v,i) => <td className={cell} key={i}>{fmt(v)}</td>)}</tr>
      {r.analysis.risks.map(v => <tr key={v.id}><th scope="row" className={rowLabel + " font-normal"}>{v.signal} · {v.source}</th>{v.loss.map((loss,i) => <td key={i} className={cell}>{fmt(v.probabilityBps[i]! / 100)}% · {fmt(loss)}</td>)}</tr>)}
      </tbody></table></div>
    </details>
    {r.analysis.options.length > 1 && <details>
      <summary className="cursor-pointer py-1 touch:min-h-11 touch:py-2">
        {t("approval.applied.details")} · <bdi>#0–#{r.analysis.options.length - 1}</bdi>
      </summary>
      <div className="-mx-2 max-h-80 overflow-auto"><table className="w-full text-end text-xs tabular-nums" aria-label={t("approval.applied.details")}>
        {headings}<tbody>
        {r.analysis.options.map((p, i) => <tr key={i} className="border-b border-hairline">
          <th scope="row" className="py-2 text-start font-normal [overflow-wrap:anywhere]">
            <bdi>#{i} · {describePlan(i)}</bdi>{i === r.decision.pick && <strong> · Ken</strong>}
          </th>
          {p.expected.map((v, j) => <td key={j} className={cell}>{fmt(v)}</td>)}
        </tr>)}
        </tbody>
      </table></div>
    </details>}
    <ForecastRatings data={data}/>
  </section>;
}

type CycleProps = { group: Group; threadId: string; closed: boolean };

export function KenCycle(props: CycleProps) {
  return <TaskCycle key={JSON.stringify([props.group.id, props.threadId])} {...props}/>;
}

function TaskCycle({ group, threadId, closed }: CycleProps) {
  const [expanded, open] = useState(false);
  const [snapshot, set] = useState<Snapshot>();
  // A successful mutation is final even if the following read fails. Keep its old controls
  // disabled until the refresh loop has observed the new state. Never replay the mutation.
  const [writes, noteWrite] = useState(0);
  const [synced, noteRead] = useState(0);
  const refreshing = synced !== writes;
  const [edit, editing] = useState(false);
  const [posting, pending] = useState(false);
  const busy = posting || refreshing;
  const [preview, stage] = useState<PendingReview>();
  const [refreshError, setRefreshError] = useState(false);
  const generation = useRef(0);
  const panel = useRef<HTMLDetailsElement>(null);
  const returnUpload = useRef<string>(undefined);
  const [error, fail] = useState<{ file?: string }>();
  const alertId = useId();
  const alertRef = useRef<HTMLParagraphElement>(null);
  const [confirm, removing] = useState<"remove" | "discard" | "retry">();
  const confirmationId = useId();
  const pendingId = useId();
  const actions = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<typeof confirm>(undefined);
  const cancel = () => { returnFocus.current = confirm; removing(undefined); };
  const s = snapshot?.schedule;
  const archived = closed || snapshot?.closed;
  const retry = s?.pending && (s.retryConsent || s.failure === "budget" || s.failure === "interrupted" || s.failure === "review");
  const untilDue = (s?.due ?? 0) - Date.now();
  const correct = s?.state === "paused" && !s.pending && !s.superseded && s.last?.decision.pick != null && untilDue > 0;
  const needsStatement = s?.selectionRequired || s?.state === "blocked" && ["malformed", "approval", "expired", "reconcile", "liquidity"].includes(s.failure ?? "");
  useLayoutEffect(() => {
    returnFocus.current = undefined;
    removing(undefined);
    returnUpload.current = undefined;
    stage(undefined);
    fail(undefined);
    return () => { generation.current++; };
  }, [s?.key, s?.revision, expanded, archived]);
  useLayoutEffect(() => {
    const trigger = returnFocus.current;
    returnFocus.current = undefined;
    if (trigger) actions.current?.querySelector<HTMLButtonElement>(`[data-review-action="${trigger}"]`)?.focus();
  }, [confirm]);
  useLayoutEffect(() => {
    const kind = returnUpload.current ?? error?.file;
    returnUpload.current = undefined;
    const host = panel.current;
    if (kind && host && (!error || document.activeElement === document.body)) {
      const control = host.querySelector<HTMLInputElement>(`[data-review-file="${kind}"]`)
        ?? host.querySelector<HTMLInputElement>('[data-review-file="statement"]')
        ?? host.querySelector("summary");
      control?.focus();
    }
    if (error || (refreshing && refreshError)) alertRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [preview, error, refreshing, refreshError]);
  const url = "/api/ken-reviews/" + group.id + "/" + threadId;
  useEffect(() => {
    if (!expanded || (edit && !closed) || posting) return;
    let live = true;
    let sent = 0, settled = 0;
    const read = async () => {
      const id = ++sent;
      try {
        const value = await api<Snapshot>(url);
        if (!live || id < settled) return;
        // api() returns {} when a successful response body cannot be decoded.
        if (!Array.isArray(value?.seats)) throw new Error("Incomplete review snapshot");
        settled = id;
        set(value);
        noteRead(writes);
        setRefreshError(false);
      } catch {
        if (!live || id < settled) return;
        settled = id;
        setRefreshError(true);
      }
    };
    read();
    const handle = setInterval(read, 15000);
    return () => { live = false; clearInterval(handle); };
  }, [expanded, url, edit, posting, closed, writes]);
  async function post(action: string, data?: unknown, approval?: Adviser[], reviewScope?: ReviewScope) {
    if (busy) return;
    pending(true); fail(undefined); setRefreshError(false);
    const version = generation.current;
    let parsing = data instanceof File;
    try {
      const payload = data instanceof File ? JSON.parse(await data.text()) : data;
      if (version !== generation.current) return;
      if (data instanceof File && action !== "close" && s) {
        const selection = previewReview(action, payload, s.config.unit);
        if (selection) { stage(selection); return; }
      }
      parsing = false;
      await api(url, { method: "POST", body: JSON.stringify({
        key: s?.key ?? "", revision: s?.revision ?? 0, action, data: payload, reviewScope,
        approval: approval?.map(({ id, instance, model, connection }) => ({ id, instance, model, connection })),
      }) });
      editing(false); removing(undefined); stage(undefined);
      noteWrite(n => n + 1);
    } catch {
      if (version === generation.current) fail(parsing ? { file: action } : {});
    } finally { pending(false); }
  }
  if (!window.ogb?.platform || window.ogb.remoteClient?.active) return null;
  const uploads = !s || archived || s.state === "running" || (s.pending && s.state === "waiting") ? [] :
    (["statement", "correct", "close"] as const).filter(kind =>
      kind === "close" ? !s.pending && !!s.last : kind === "correct" ? correct : s.statementOpensAt === undefined);
  const inlineError = !edit && uploads.some(kind => kind === error?.file);
  const warning = <p ref={alertRef} id={alertId} role="alert" className="mt-2 scroll-my-2 text-warning">{t("room.review.check")}</p>;
  return <details ref={panel} className="mt-4 border-t border-hairline pt-3" onToggle={e => open(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium touch:min-h-11 touch:py-2">{t("room.review.cycle")}</summary>
    {expanded && !preview && refreshError && <p ref={refreshing ? alertRef : undefined} role="status" className="mt-2 text-warning">
      {refreshing && t("common.saved") + " · "}{t(snapshot ? "botOverview.refreshError" : "room.review.check")}
    </p>}
    {error && !inlineError && !preview && warning}
    {expanded && snapshot && (preview && !archived ? <KenReviewScope {...preview} busy={busy} error={!!error} refreshError={refreshError}
      cancel={() => { returnUpload.current = preview.action; fail(undefined); stage(undefined); }} confirm={scope => void post(preview.action, preview.statement, undefined, scope)}/>
      : edit && !archived ? <Setup group={group} snapshot={snapshot} busy={busy} cancel={() => editing(false)}
      submit={config => void post(s ? "update" : "setup", config, snapshot.seats.filter(p => [config.chair, ...config.advisers, ...config.staff].includes(p.id)))}/>
      : <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3">
        {archived && !s && <p>{t("task.closed")}</p>}
        {s && <>
          {!archived && <p>{t(stateLabel[s.state])}
            {s.state === "waiting" && <> · {!s.pending && s.due <= Date.now() ? t("room.review.ledger") : t("mobileChat.aiState_planned") + " · " + localTime(s.due)}</>}
          </p>}
          {!archived && s.state === "blocked" && <p role="alert" className="text-sm text-warning">
            {s.invalidDecision ? [t("kenGoal.answer"), t("kenGoal.rejected"), t("kenGoal.review")].join(" · ") : blockedReason(s.failure)}
          </p>}
          {!archived && s.selectionRequired && (s.state !== "blocked" || s.failure !== "approval") &&
            <p role="alert" className="text-sm text-warning">{t("room.review.scope")}</p>}
          {!archived && s.pendingStatement && <p id={pendingId} className="text-sm [overflow-wrap:anywhere]">
            {t("room.review.ledger")} · <bdi>{s.pendingStatement.source}</bdi> · <bdi>{localTime(s.pendingStatement.asOf)}</bdi>
          </p>}
          {s.last && (s.superseded || s.pending || s.state === "blocked" ? <details key={s.key}>
            <summary className="cursor-pointer text-sm touch:min-h-11 touch:py-2">{t("room.review.previous")} · {new Date(s.last.asOf).toLocaleDateString(intlLocale())}</summary>
            <Report data={s}/>
          </details> : <Report data={s}/>)}
          {!archived && !s.pending && s.state !== "running" && s.statementOpensAt !== undefined &&
            <p className="flex items-start gap-2 text-sm text-ink-secondary">
              <CalendarClock aria-hidden="true" className="mt-0.5 size-4 shrink-0"/>
              <span>{t("room.review.ledger")} · <bdi>{localTime(s.statementOpensAt)}</bdi></span>
            </p>}
          {uploads.map(kind => <Fragment key={kind}>
            <label className="relative block w-fit max-w-full">
              <input className="peer sr-only top-1/2" disabled={busy} data-review-file={kind} type="file" accept=".json"
                aria-invalid={error?.file === kind || undefined} aria-describedby={error?.file === kind ? alertId : undefined} onChange={e => {
                const file = e.target.files?.[0]; e.target.value = "";
                if (!file) return;
                if (file.size <= 60000) void post(kind, file); else fail({ file: kind });
              }}/>
              <span className={chip + " max-w-full whitespace-normal peer-focus-visible:ring-2 peer-enabled:cursor-pointer peer-enabled:hover:bg-raised-hover peer-enabled:hover:text-ink peer-enabled:active:bg-raised peer-disabled:cursor-not-allowed peer-disabled:opacity-45"}>
                <Upload aria-hidden="true" className="size-4 shrink-0"/>
                <span className="min-w-0 text-start [overflow-wrap:anywhere]">
                  {kind === "correct" && t("room.review.retry") + " · "}
                  {t(kind === "close" ? "room.review.closing" : "room.review.ledger")} · JSON
                  {kind === "statement" && correct && <span className="block text-xs text-ink-secondary">
                    {t("mobileChat.aiState_planned")} · <bdi>{localTime(s.due)}</bdi>
                  </span>}
                </span>
              </span>
              {kind === "close" && <code dir="ltr" className="mt-1 block text-xs text-ink-secondary">{"\"offers\": [], \"risks\": []"}</code>}
            </label>
            {error?.file === kind && warning}
          </Fragment>)}
          {!archived && s.state !== "running" && (!s.pending || s.state !== "waiting") &&
            <details className="text-xs text-ink-secondary">
              <summary className="cursor-pointer py-2 touch:min-h-11">{t("room.review.ledger")} · JSON · {"{…}"}</summary>
              <pre dir="ltr" className="max-h-56 select-all overflow-auto rounded-md bg-control p-2">{JSON.stringify({
                asOf: null, source: "", unit: s.config.unit, opening: null, receipts: null, payments: null,
                statement: null, restricted: null, due: null, receivables: null, floor: null,
                capacity: [null], limit: null, offers: [], risks: [], context: "",
              }, null, 2)}</pre>
            </details>}
        </>}
        {!archived && !s && !snapshot.seats.some(p => p.chair) && <p>{t("room.behavior.chooseLead")}</p>}
        {s && confirm && (confirm === "remove" || (!archived && (confirm === "discard" || retry))) ? <div key={confirm} className="space-y-2"
          onKeyDownCapture={event => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.stopPropagation();
            cancel();
          }}>
          {confirm === "retry" && <p id={confirmationId} role="alert" className="text-sm text-warning">{t("room.review.retryCost")}</p>}
          {confirm === "remove" && <p id={confirmationId} dir="auto" className="text-sm [overflow-wrap:anywhere]">{s.config.goal}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" autoFocus className={chip} onClick={cancel}>{t("common.cancel")}</button>
            <button type="button" className={chip} aria-describedby={confirm === "remove" ? confirmationId :
              [confirm === "retry" && confirmationId, s.pendingStatement && pendingId].filter(Boolean).join(" ") || undefined} onClick={event => {
              if (event.detail > 1) return;
              removing(undefined);
              if (confirm === "retry") void post("resume", { retry: true });
              else void post(confirm);
            }}>{t("approval.action.confirm")} · {confirm === "retry" ? t("room.review.retry")
                : t("common.delete") + " · " + t(confirm === "discard" ? "room.review.ledger" : "room.review.cycle")}</button>
          </div>
        </div> : <div ref={actions} className="flex flex-wrap gap-2">
          {!archived && (s || snapshot.seats.some(p => p.chair)) && !s?.pending && s?.state !== "running" && <button type="button" className={chip} onClick={() => editing(true)}>{t(s ? "kenGoal.company.edit" : "common.add")} · {t("room.review.cycle")}</button>}
          {!archived && s && (s.state === "blocked" || s.state === "paused"
            ? <button type="button" className={chip} disabled={needsStatement} data-review-action={retry ? "retry" : undefined}
                onClick={() => retry ? removing("retry") : void post("resume")}>
                {t(retry ? "room.review.retry" : "kenGoal.company.resume")}
              </button>
            : <button type="button" className={chip} onClick={() => void post("pause")}>{t("settings.aiTwin.pause")}</button>)}
          {!archived && s && s.pending && (s.state === "paused" || s.state === "blocked") &&
            <button type="button" className={chip} data-review-action="discard" onClick={() => removing("discard")}>
              {t("common.delete")} · {t("room.review.ledger")}</button>}
          {s && <button type="button" className={chip} data-review-action="remove" onClick={() => removing("remove")}>
            {t("common.delete")} · {t("room.review.cycle")}</button>}
        </div>}
      </fieldset>)}
  </details>;
}
