import { KenFigures } from "./KenFigures";
import { useEffect, useState, type FormEvent } from "react";
import { intlLocale, t } from "@/lib/i18n";
import { Select } from "./Select";
import { api } from "@/state/api";
import type { Group } from "@/state/store";
import type { Adviser, Inaction, Mandate, Snapshot } from "../../shared/ken-cycle";

const chip = "ui-button touch:min-h-11 text-sm";
const field = "ui-input block w-full min-w-0 mt-1 p-2 bg-control rounded-lg";
const stateLabel = { waiting: "task.waiting", paused: "routines.pausedSchedule", running: "kenGoal.running", blocked: "kenGoal.blocked" } as const;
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
  const [advisers, setAdvisers] = useState(() => available(old?.advisers ?? group.kenBoardIds ?? []));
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
        <label>{t("routines.trigger.schedule")}<input className={field} type="datetime-local" name="first" required defaultValue={date}/></label>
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
        <details><summary className="cursor-pointer text-xs">{t("room.review.lessons")} · JSON</summary>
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
    case "expired": return t("room.review.expired");
    case "reconcile": return t("room.review.reconcile");
    case "liquidity": return t("room.review.liquidity");
    case "interrupted": return t("room.review.interrupted");
    default: return t("room.review.check");
  }
}

function Report({ data }: { data: NonNullable<Snapshot["schedule"]> }) {
  const r = data.last;
  if (!r) return null;
  const fmt = (v: number) => v.toLocaleString(intlLocale(), { maximumFractionDigits: 2 });
  const plan = r.decision.pick == null ? null : r.analysis.options[r.decision.pick];
  const projected = r.evidence.options?.find(option => option.pick === r.decision.pick)?.spareCash;
  const scenario = (id: string, days: number, rate: number) => {
    const risk = r.analysis.risks.find(v => v.id === id);
    const i = [30, 90, 365].indexOf(days);
    const exposure = risk?.exposure?.[i];
    if (!risk || !plan || i < 0 || exposure == null || risk.avoidedBps == null || !Number.isFinite(rate)) return null;
    const residual = plan.cover === id ? 1 - risk.avoidedBps / 10000 : 1;
    return plan.expected[i]! + (risk.loss[i]! - rate * exposure) * residual;
  };
  const describePlan = (index: number) => {
    const option = r.analysis.options[index]!;
    return [...option.jobs, option.cover].filter(Boolean).join(" + ") || "—";
  };
  const inaction = (c: Inaction) =>
    c.withoutOrders?.cover && c.noAction != null && <>
      <span className="mt-1 block tabular-nums">{t("room.review.noOrders")} · <bdi>{c.withoutOrders.cover}</bdi> · <bdi className="inline-block">{fmt(c.withoutOrders.expected)} {data.config.unit}</bdi></span>
      <span className="block tabular-nums">{t("room.review.noAction")} · <bdi className="inline-block">{fmt(c.noAction)} {data.config.unit}</bdi></span>
    </>;
  return <section className="space-y-2 rounded-lg bg-control p-3">
    <strong>Ken · {data.count} · {new Date(r.asOf).toLocaleDateString()}</strong>
    {r.headroom <= data.config.warning && <p role="status" className="text-warning">
      {t("room.review.warning")} · {fmt(r.headroom)} ≤ {fmt(data.config.warning)} {data.config.unit}
    </p>}
    {plan && projected != null && <p className="break-words tabular-nums">
      {t("room.review.buffer")} · <bdi>{describePlan(r.decision.pick!)}</bdi> · <bdi className="inline-block">{fmt(projected)} {data.config.unit}</bdi>
      {projected <= data.config.warning && <strong className="block text-warning" role="status">
        {t("room.review.warning")} {fmt(data.config.warning)} {data.config.unit}
      </strong>}
    </p>}
    <p className="leading-relaxed"><KenFigures text={r.decision.basis}/></p>
    <p><strong>{t("kenGoal.next")}</strong> · <KenFigures text={r.decision.next}/></p>
    <p><strong>{t("room.review.risk")}</strong> · <KenFigures text={r.decision.reverse}/></p>
    {r.evidence.combined?.map(c => {
      const pick = r.decision.pick;
      if (pick == null || c.byPick[pick] == null) return null;
      return <p className="rounded-md border border-hairline p-2 text-sm" key={c.days}>
        <strong>{t("room.review.combined")} · <bdi>{c.ids.join(" + ")}</bdi> · <span className="inline-block">{c.days} {t("settings.threadCleanup.retention.unit")}</span></strong>
        <span className="mt-1 block tabular-nums"><bdi>{describePlan(pick)}</bdi> · <bdi className="inline-block">{fmt(c.byPick[pick])} {data.config.unit}</bdi></span>
        {inaction(c)}
      </p>;
    })}
    {r.evidence.checks.flatMap(v => v.cases.map((c, i) => {
      const value = scenario(v.id, v.days, c.affected / c.trials);
      const joint = r.decision.pick != null && c.origin === "ledger" &&
        r.evidence.combined?.some(group => group.days === v.days && group.ids.includes(v.id));
      return <details open={!joint} className="rounded-md border border-hairline p-2 text-xs" key={v.id + "-" + v.days + "-" + i}>
        <summary className="cursor-pointer py-1">
          <strong><bdi>{v.id}</bdi> · {c.signal} · {fmt(100 * c.affected / c.trials)}%</strong>
          <span className="mt-1 block">{c.origin === "owner" ? "AI Twin" : t("room.kenSource")} · {c.source} · {v.days} {t("settings.threadCleanup.retention.unit")} · {c.affected}/{c.trials}</span>
        </summary>
        {value != null && r.decision.pick != null && <span className="mt-1 block tabular-nums">
          {t("room.review.scenario")} · <bdi>{describePlan(r.decision.pick)}</bdi> · <bdi className="inline-block">{fmt(value)} {data.config.unit}</bdi>
        </span>}
        {inaction(c)}
        {v.protect != null && c.net != null && <span className="mt-1 block tabular-nums">
          {t("room.review.delta")} · {describePlan(v.protect)} − ({describePlan(v.alternative)}) = <bdi className="inline-block">{fmt(c.net)} {data.config.unit}</bdi>
        </span>}
      </details>;
    }))}

    <details><summary className="cursor-pointer">{t("room.kenSource")} · {r.source}</summary>
      <p><KenFigures text={r.accounts.warning}/></p><p><KenFigures text={r.operations.constraint}/></p>
      {r.advice.map(a => <p key={a.id} className="my-2"><strong>{r.forecasts.find(f => f.id === a.id)?.model}</strong> · <KenFigures text={a.reason}/> {a.critique && <KenFigures text={a.critique.reason}/>}</p>)}
    </details>
    <details open={!r.evidence.checks.some(v => v.cases.length)}>
      <summary className="cursor-pointer py-1">{t("room.review.baseline")}</summary>
      <div className="overflow-auto"><table className="w-full text-end text-xs tabular-nums" aria-label={t("room.review.baseline")}><thead><tr>
      <th className="text-start">{data.config.unit}</th>{[30,90,365].map(d => <th className="p-1" key={d}>{d} {t("settings.threadCleanup.retention.unit")}</th>)}</tr></thead><tbody>
      {plan && <tr><td className="text-start">{[...plan.jobs, plan.cover].filter(Boolean).join(" + ") || "—"}</td>{plan.expected.map((v,i) => <td className="p-1" key={i}>{fmt(v)}</td>)}</tr>}
      <tr><td className="text-start">{t("room.review.inaction")}</td>{r.analysis.costsOfInaction.map((v,i) => <td className="p-1" key={i}>{fmt(v)}</td>)}</tr>
      {r.analysis.risks.map(v => <tr key={v.id}><td className="text-start">{v.signal} · {v.source}</td>{v.loss.map((loss,i) => <td key={i} className="p-1">{fmt(v.probabilityBps[i]! / 100)}% · {fmt(loss)}</td>)}</tr>)}
      </tbody></table></div>
    </details>
    {data.ratings.length > 0 && <details><summary className="cursor-pointer">{t("room.review.accuracy")} · 30 / 90 / 365</summary>
      {data.ratings.map(a => <p key={a.id} className="my-1 text-xs">{data.members.find(m => m.id === a.id)?.model} · {a.scores.map(v => v.score == null ? "—" : fmt(v.score) + " (" + v.samples + ")").join(" / ")}</p>)}
    </details>}
  </section>;
}

export function KenCycle({ group, threadId, closed }: { group: Group; threadId: string; closed: boolean }) {
  const [expanded, open] = useState(false);
  const [snapshot, set] = useState<Snapshot>();
  const [edit, editing] = useState(false);
  const [busy, pending] = useState(false);
  const [error, fail] = useState(false);
  const [confirm, removing] = useState<"remove" | "discard">();
  const s = snapshot?.schedule;
  const archived = closed || snapshot?.closed;
  const needsStatement = s?.state === "blocked" && ["expired", "reconcile", "liquidity"].includes(s.failure ?? "");
  useEffect(() => { removing(undefined); }, [s?.key, s?.revision]);
  const url = "/api/ken-reviews/" + group.id + "/" + threadId;
  const load = async () => set(await api<Snapshot>(url));
  useEffect(() => {
    if (!expanded || (edit && !closed) || busy) return;
    let live = true;
    const read = () => void api<Snapshot>(url).then(value => { if (live) set(value); }).catch(() => { if (live) fail(true); });
    read();
    const handle = setInterval(read, 15000);
    return () => { live = false; clearInterval(handle); };
  }, [expanded, url, edit, busy, closed]);
  async function post(action: string, data?: unknown, approval?: Adviser[]) {
    if (busy) return;
    pending(true); fail(false);
    try {
      const payload = data instanceof File ? JSON.parse(await data.text()) : data;
      await api(url, { method: "POST", body: JSON.stringify({
        key: s?.key ?? "", revision: s?.revision ?? 0, action, data: payload,
        approval: approval?.map(({ id, instance, model, connection }) => ({ id, instance, model, connection })),
      }) });
      editing(false); removing(undefined);
      await load();
    } catch { fail(true); } finally { pending(false); }
  }
  if (!window.ogb?.platform || window.ogb.remoteClient?.active) return null;
  return <details className="mt-4 border-t border-hairline pt-3" onToggle={e => open(e.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{t("room.review.cycle")}</summary>
    {error && <p role="alert" className="mt-2 text-warning">{t("room.review.check")}</p>}
    {expanded && snapshot && (edit && !archived ? <Setup group={group} snapshot={snapshot} busy={busy} cancel={() => editing(false)}
      submit={config => void post(s ? "update" : "setup", config, snapshot.seats.filter(p => [config.chair, ...config.advisers, ...config.staff].includes(p.id)))}/>
      : <fieldset disabled={busy} className="mt-3 space-y-3">
        {archived && !s && <p>{t("task.closed")}</p>}
        {s && <>
          {!archived && <p>{t(stateLabel[s.state])}
            {s.state === "waiting" && <> · {t("routines.nextRun", { time: new Date(s.due).toLocaleString() })}</>}
          </p>}
          {!archived && s.state === "blocked" && <p role="alert" className="text-sm text-warning">{blockedReason(s.failure)}</p>}
          {s.last && (s.pending || s.state === "blocked" ? <details>
            <summary className="cursor-pointer text-sm">{t("room.review.previous")} · {new Date(s.last.asOf).toLocaleDateString()}</summary>
            <Report data={s}/>
          </details> : <Report data={s}/>)}
          {!archived && s.state !== "running" && (!s.pending || s.state !== "waiting") && (["statement", "close"] as const).map(kind =>
            kind === "close" && (s.pending || !s.last) ? null : <label className="block" key={kind}>
              {t(kind === "statement" ? "room.review.ledger" : "room.review.closing")} · JSON
              <input className="mt-1 block w-full" type="file" accept=".json" onChange={e => {
                const file = e.target.files?.[0]; e.target.value = "";
                if (file && file.size <= 60000) void post(kind, file); else fail(true);
              }}/>
            </label>)}
        </>}
        {!archived && !s && !snapshot.seats.some(p => p.chair) && <p>{t("room.behavior.chooseLead")}</p>}
        <div className="flex flex-wrap gap-2">
          {!archived && (s || snapshot.seats.some(p => p.chair)) && !s?.pending && s?.state !== "running" && <button type="button" className={chip} onClick={() => editing(true)}>{t(s ? "routines.edit" : "common.add")} · {t("room.review.cycle")}</button>}
          {!archived && s && (s.state === "blocked" || s.state === "paused"
            ? <button type="button" className={chip} disabled={needsStatement} onClick={() => void post("resume")}>{t("routines.resume")}</button>
            : <button type="button" className={chip} onClick={() => void post("pause")}>{t("routines.pause")}</button>)}
          {!archived && s && s.pending && (s.state === "paused" || s.state === "blocked") &&
            <button type="button" className={chip} onClick={() => confirm === "discard" ? void post("discard") : removing("discard")}>
              {confirm === "discard" ? t("routines.event.deleteConfirm", {title: t("room.review.ledger")})
                : t("common.delete") + " · " + t("room.review.ledger")}</button>}
          {s && <button type="button" className={chip} onClick={() => confirm === "remove" ? void post("remove") : removing("remove")}>
            {confirm === "remove" ? t("routines.event.deleteConfirm", {title: s.config.goal}) : t("common.delete") + " · " + t("room.review.cycle")}</button>}
          {confirm && <button type="button" className={chip} onClick={() => removing(undefined)}>{t("common.cancel")}</button>}
        </div>
      </fieldset>)}
  </details>;
}
