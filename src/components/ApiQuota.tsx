import { useEffect, useRef, useState } from "react";
import { api } from "@/state/api";
import { t } from "@/lib/i18n";
import { meterTokens, meterUnit } from "./meter-copy";
import { apiWindowLabel, useApiWindow } from "./api-window";
import { amount, available, left, lostConnection, observeMeter, Summary, Windows, time, type Amount, type Meter } from "./BrowserChatMeter";
import { QuotaControl } from "./QuotaControl";

export function ApiQuota({provider, model, name, activity, advanced, onUsage}: {
  advanced: boolean; onUsage: () => void;
  provider: string; model: string; name: string; activity?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [version, refresh] = useState(0);
  const [meter, setMeter] = useState<Meter>();
  const [pending, setPending] = useState(false);
  const [balance, setBalances] = useState<{ledger: string; amounts: Amount[]; at: number}>();
  const balances = balance?.ledger === meter?.id ? balance : undefined;
  const query = "?provider=" + encodeURIComponent(provider);
  const retried = useRef(false);
  function checkAgain() {
    retried.current = false;
    setMeter(undefined);
    setBalances(undefined);
    refresh(v => v + 1);
  }
  useEffect(() => {
    let live = true;
    let request = 0;
    const load = (foreground: boolean) => {
      if (foreground) {
        setMeter(undefined);
        setBalances(undefined);
      }
      if (document.visibilityState === "hidden") { request++; setPending(false); return; }
      const ticket = ++request;
      setPending(true);
      void api<Meter>("/api/web/meter" + query, { cache: "no-store", timeoutMs: 15_000 }).then(value => {
        if (live && ticket === request) setMeter(value?.id && Array.isArray(value.models) ? value : undefined);
      }, () => { if (live && ticket === request) setMeter(undefined); })
        .finally(() => { if (live && ticket === request) setPending(false); });
    };
    const stop = observeMeter(load, true);
    return () => { live = false; stop(); };
  }, [query, version, activity]);
  useEffect(() => {
    setBalances(undefined);
    const ledger = meter?.id;
    if (!open || !available(provider) || !ledger) return;
    let live = true;
    // A closed card leaves its ring visible. A late disconnect or key
    // change invalidates only this reading, never the one that replaced it.
    const invalidate = () => setMeter(current => current === meter ? undefined : current);
    void api<{ledger: string; amounts: Amount[]}>("/api/web/balance" + query, { cache: "no-store", timeoutMs: 15_000 })
      .then(value => {
        if (!value?.ledger) return;
        if (value.ledger !== ledger) {
          invalidate();
          if (live && !retried.current) { retried.current = true; refresh(v => v + 1); }
          return;
        }
        if (!live) return;
        retried.current = false;
        setBalances({ ledger, amounts: Array.isArray(value.amounts) ? value.amounts : [], at: Date.now() });
      }, error => {
        if (lostConnection(error)) invalidate();
        if (live) setBalances(undefined);
      });
    return () => { live = false; };
  }, [open, provider, query, version, meter?.id, meter?.all?.calls]);
  const current = meter?.models.find(row => row?.model === model);
  const reading = useApiWindow(current);
  const modelTokens = current && current.measured > 0 && Number.isSafeInteger(current.input + current.output)
    ? meterTokens(current.input + current.output, current.measured < current.calls, true) : null;
  const line = reading ? apiWindowLabel(reading) : t(pending ? "common.checking" : "limits.unavailable");
  const label = [name, model, line].join(" · ");
  return <QuotaControl open={open} setOpen={next => { if (next) checkAgain(); setOpen(next); }} label={label} reading={reading}
    heading={name} model={model}
    actions={<>
      <button type="button" disabled={pending} onClick={checkAgain}>{t("common.checkAgain")}</button>
      <button type="button" onClick={() => { setOpen(false); onUsage(); }}>{t("usage.title")}</button>
    </>}>
    {!advanced && modelTokens && <div className="border-b border-ink/10 pb-2">
      {t("model.simple.apiKey")} · {t("model.simple.model")} · <strong>{modelTokens}</strong>
    </div>}
    {advanced && current && <>
      <Summary key={meter?.id} id={provider} row={current} summary={<>
        {t("model.simple.apiKey")} · {t("model.simple.model")} · {" "}
        <strong className="text-[15px] leading-5">{modelTokens ?? meterUnit("tokens")}</strong>
        {meter && Number.isSafeInteger(meter.since) && meter.since > 0 && meter.since <= Date.now() &&
          <span className="block text-xs text-ink-secondary">
            {t("usage.web.trackedSince", { time: time(meter.since) })}
          </span>}
      </>} />
    </>}
    <strong role="status" aria-busy={pending} className="text-[15px] leading-5">{line}</strong>
    {!advanced && reading?.reset != null && <div>{t("engines.reset")} · {time(reading.reset)}</div>}
    {advanced && current && reading && <Windows row={{...current, limits: reading.limits}} />}
    {balances && balances.amounts.length > 0 && <div className="border-t border-ink/10 pt-2">
      {balances.amounts.map(b => <div key={b.kind+b.currency}>{left(b)} · <bdi>{amount(b.value,b.currency)}</bdi></div>)}
      <time className="text-xs text-ink-secondary" dateTime={new Date(balances.at).toISOString()}>
        {t("limits.checked", { when: time(balances.at) })}
      </time>
    </div>}
  </QuotaControl>;
}
