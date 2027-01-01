import { ActionIcon } from "@/components/ActionIcon";
import { useEffect, useRef, useState } from "react";
import { t } from "@/lib/i18n";

type Channel = "bot" | "oa";
type Turn = { question: string; answer: string };
type Stage = "draft" | "review" | "delivered";

function example() {
  return { question: t("zaloDemo.hours"), answer: t("zaloDemo.hoursReply") };
}

// Keep simulated conversations entirely in memory, without any credential or delivery API.
function useTrial() {
  const [turn, setTurn] = useState<Turn>(example);
  const [stage, setStage] = useState<Stage>("draft");
  const [question, setQuestion] = useState("");
  const [dirty, setDirty] = useState(false);
  const [previous, setPrevious] = useState<Turn[]>([]);
  function reset() {
    setPrevious([]); setTurn(example()); setStage("draft"); setQuestion(""); setDirty(false);
  }
  return { turn, setTurn, stage, setStage, question, setQuestion, dirty, setDirty, previous, setPrevious, reset };
}

function TrialChat({ channel, trial }: { channel: Channel; trial: ReturnType<typeof useTrial> }) {
  const { turn, setTurn, stage, setStage, question, setQuestion, dirty, setDirty, previous, setPrevious, reset } = trial;
  const draft = useRef<HTMLTextAreaElement>(null);
  const result = useRef<HTMLParagraphElement>(null);
  const focus = useRef(false);
  useEffect(() => {
    if (focus.current) (stage === "draft" ? draft.current : result.current)?.focus();
    focus.current = false;
  }, [stage, turn]);
  function receive(next: Turn) {
    if (dirty || stage === "review" || !next.question.trim()) return;
    if (stage === "delivered") setPrevious([...previous, turn].slice(-10));
    focus.current = true;
    setTurn(next);
    setQuestion("");
    setStage("draft");
  }
  return <div className="grid min-w-0 gap-3" data-zalo-simulation={channel}>
    <div className="grid min-w-0 gap-2 rounded-lg border border-hairline p-3" aria-live="polite">
      <p className="text-xs font-medium text-ink-secondary">{t(channel === "bot" ? "zaloDemo.botReady" : "zaloDemo.oaReady")}</p>
      <blockquote aria-label={t("zaloDemo.customer")} dir="auto" className="whitespace-pre-wrap break-words border-s-2 border-hairline ps-2">{turn.question}</blockquote>
      {stage !== "draft" && <>
        <p ref={result} tabIndex={-1} className="text-xs font-medium text-ink-secondary">{t(stage === "review" ? "zaloDemo.review" : "zaloDemo.delivered")}</p>
        <p dir="auto" className="whitespace-pre-wrap break-words" data-zalo-reply={stage}>{turn.answer}</p>
      </>}
    </div>
    {stage === "draft" && <form autoComplete="off" className="grid min-w-0 gap-2" onSubmit={event => {
      event.preventDefault();
      if (turn.answer.trim()) { focus.current = true; setStage("review"); }
    }}>
      <label className="grid min-w-0 gap-1">{t("zaloDemo.draft")}
        <textarea ref={draft} className="min-w-0 rounded-md border border-ink-secondary bg-card p-2 text-[15px] leading-[22px] touch:min-h-11 touch:text-[16px]" rows={2} maxLength={2000}
          required spellCheck={false} value={turn.answer} onChange={event => { setDirty(true); setTurn({ ...turn, answer: event.target.value }); }} />
      </label>
      <button className="ui-button touch:min-h-11 ui-button-primary justify-self-start" type="submit" disabled={!turn.answer.trim()}>{t("zaloSend.preview")}</button>
    </form>}
    {stage === "review" ? <div className="flex flex-wrap gap-2">
      <button type="button" className="ui-button touch:min-h-11" onClick={() => { focus.current = true; setStage("draft"); }} title={t("zaloSend.edit")}><ActionIcon label={t("zaloSend.edit")} name="Pencil" /></button>
      <button type="button" className="ui-button touch:min-h-11 ui-button-primary" onClick={() => { focus.current = true; setDirty(false); setStage("delivered"); }}>{t("zaloDemo.confirm")}</button>
    </div> : <form autoComplete="off" className="grid min-w-0 gap-2 border-t border-hairline pt-3" onSubmit={event => {
      event.preventDefault();
      receive({ question: question.trim(), answer: t("zaloDemo.generic") });
    }}>
      {dirty && <p role="status">{t("zaloDemo.unsaved")}</p>}
      <label className="grid min-w-0 gap-1">{t("zaloDemo.custom")}
        <input type="text" className="min-w-0 rounded-md border border-ink-secondary bg-card p-2 text-[15px] leading-[22px] touch:min-h-11 touch:text-[16px]" maxLength={2000}
          required spellCheck={false} value={question} onChange={event => setQuestion(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button className="ui-button touch:min-h-11" type="submit" disabled={dirty || !question.trim()}>{t("zaloDemo.receive")}</button>
        <button className="ui-button touch:min-h-11" type="button" disabled={dirty || !!question} onClick={() => receive({
          question: t("zaloDemo.shipping"), answer: t("zaloDemo.shippingReply"),
        })}>{t("zaloDemo.tryShipping")}</button>
        <button className="ui-button touch:min-h-11" type="button" onClick={() => { focus.current = true; reset(); }}>{t("zaloDemo.reset")}</button>
      </div>
    </form>}
    {previous.length > 0 && <details><summary className="cursor-pointer">{t("zaloDemo.previous")}</summary>
      <ol className="grid gap-2 pt-2">{previous.map((item, i) => <li key={i} className="grid gap-1 break-words">
        <p dir="auto" data-trial-question="">{item.question}</p><p dir="auto" data-trial-answer="">{item.answer}</p>
      </li>)}</ol></details>}
  </div>;
}

export function ZaloSandbox({ initialChannel }: { initialChannel?: Channel }) {
  const [channel, setChannel] = useState(initialChannel);
  const bot = useTrial(), oa = useTrial();
  const start = useRef<HTMLButtonElement>(null);
  return <section data-zalo-trial="" className="grid min-w-0 gap-3 rounded-xl bg-card p-4 text-[13px] leading-[18px] text-ink">
    <h3 className="text-[17px] font-semibold tracking-[-0.01em]">{t("zaloDemo.title")}</h3>
    <p className="text-ink-secondary">{t("zaloDemo.notice")}</p>
    <div className="flex flex-wrap gap-2">
      {(["bot", "oa"] as const).map(kind => <button type="button" className="ui-button touch:min-h-11 aria-pressed:bg-control aria-pressed:text-accent-text" key={kind} ref={kind === "bot" ? start : undefined}
        aria-pressed={kind === channel} onClick={() => setChannel(kind)}>
        {t(kind === "bot" ? "zaloDemo.bot" : "zaloDemo.oa")}
      </button>)}
      {channel && <button type="button" className="ui-button touch:min-h-11" onClick={() => { bot.reset(); oa.reset(); setChannel(undefined); start.current?.focus(); }}>{t("zaloDemo.close")}</button>}
    </div>
    {channel && <TrialChat key={channel} channel={channel} trial={channel === "bot" ? bot : oa} />}
  </section>;
}
