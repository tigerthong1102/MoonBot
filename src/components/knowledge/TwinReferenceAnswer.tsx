import { useEffect, useRef, useState } from "react";
import type { AiTwinProfile } from "../../../shared/ai-twin";
import { TwinMemoryMatches } from "../TwinMemoryMatches";
import { t } from "@/lib/i18n";
import type { VerifiedPage } from "./brain";
import { watchBrainPages } from "./brain-erasure";
import { observeLibraryOwner } from "./source-sync";
import { lookupSourceLesson } from "./twin-source-lessons";
import { findReferences, forgetReferences } from "./twin-references";

export function TwinReferenceAnswer({ twin, question, disabled, lookupLesson }: { twin: AiTwinProfile; question: string; disabled: boolean; lookupLesson?: boolean }) {
  const [answer, setAnswer] = useState<VerifiedPage | null>();
  const [lessonText, setLessonText] = useState<string>();
  const [next, setNext] = useState<string>();
  const [state, setState] = useState<"busy" | "failed" | "forgot" | "missing">();
  const active = useRef<AbortController | null>(null);
  const source = useRef<string | null>(null);
  useEffect(() => {
    function clear() {
      active.current?.abort();
      active.current = null;
      source.current = null;
      setAnswer(undefined); setLessonText(undefined);
      setNext(undefined);
      setState(undefined);
    }
    function changed(event: Event) {
      if (!active.current || (event as CustomEvent).detail?.signal !== active.current.signal) clear();
    }
    const stopPages = watchBrainPages(clear);
    const stopOwner = observeLibraryOwner(() => source.current, clear);
    window.addEventListener("startupbot-document-sync", changed);
    window.addEventListener("focus", clear);
    document.addEventListener("visibilitychange", clear);
    return () => {
      active.current?.abort();
      stopPages(); stopOwner();
      window.removeEventListener("startupbot-document-sync", changed);
      window.removeEventListener("focus", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, []);
  useEffect(() => {
    if (!lookupLesson || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    setState("busy");
    void lookupSourceLesson(twin, question, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (!result) { setState("missing"); return; }
      source.current = JSON.stringify(["local", result.page.source.threadId]);
      setAnswer(result); setLessonText(result.text); setState(undefined);
    }).catch(() => { if (!controller.signal.aborted) setState("failed"); }).finally(() => {
      if (active.current === controller) active.current = null;
    });
    return () => controller.abort();
  }, [twin, question, disabled, lookupLesson]);
  useEffect(() => {
    if (!answer) return;
    const timer = window.setTimeout(() => { source.current = null; setAnswer(undefined); setLessonText(undefined); }, 60_000);
    return () => window.clearTimeout(timer);
  }, [answer]);

  async function run(forget: boolean, pageId?: string, after?: string) {
    if (active.current || disabled) return;
    const controller = new AbortController();
    active.current = controller;
    setNext(undefined); setAnswer(undefined); setLessonText(undefined); setState("busy");
    try {
      if (forget) {
        await forgetReferences(twin, controller.signal, pageId);
        if (!controller.signal.aborted) { source.current = null; setState("forgot"); }
      } else {
        const result = await findReferences(twin, question, controller.signal, after);
        if (!controller.signal.aborted) {
          source.current = result.match ? JSON.stringify(["local", result.match.page.source.threadId]) : null;
          setAnswer(result.match); setNext(result.next); setState(undefined);
        }
      }
    } catch { if (!controller.signal.aborted) setState("failed"); }
    finally { if (active.current === controller) active.current = null; }
  }
  return <section className="grid justify-items-start gap-2">
    <div className="flex flex-wrap gap-2">
      <button className="ui-button" type="button" disabled={disabled || state === "busy" || !question.trim()} onClick={() => void run(false)}>{t("twinRef.ask")}</button>
      <button className="ui-button" type="button" disabled={disabled || state === "busy"} onClick={() => void run(true)}>{t("twinRef.forget")}</button>
    </div>
    {next && <button className="ui-button" type="button" disabled={disabled} onClick={() => void run(false, undefined, next)}>{t("twinRef.next")}</button>}
    {state === "missing" && <p role="status">{t("settings.aiTwin.lessonMissing")}</p>}
    {state === "missing" && !disabled && lookupLesson && <TwinMemoryMatches question={question}/>}
    {state === "failed" && <p role="alert">{t("twinRef.failed")}</p>}
    {state === "forgot" && <p role="status">{t("twinRef.forgot")}</p>}
    {answer === null && <p role="status">{t("twinRef.empty")}</p>}
    {answer && <div role="status" className="grid min-w-0 gap-1">
      <strong>{t(lessonText ? "twinRef.taught" : "twinRef.answer")}</strong>
      <p dir="auto" className="whitespace-pre-wrap break-words">{lessonText ?? answer.page.body}</p>
      <p>{t("twinRef.check")}</p>
      <details open={!lessonText}><summary className="break-words">{answer.page.title} · {answer.evidence.label}</summary>
        <blockquote dir="auto" className="whitespace-pre-wrap break-words">{answer.evidence.quote}</blockquote>
        {answer.evidence.citations.map((item, i) => <p key={i} className="whitespace-pre-wrap break-words">{item.label} · {item.quote}</p>)}
      </details>
      <button type="button" className="ui-button justify-self-start" onClick={() => void run(true, answer.page.id)}>{t("twinRef.forgetOne")}</button>
    </div>}
  </section>;
}
