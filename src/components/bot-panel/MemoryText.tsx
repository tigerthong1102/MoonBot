// Modified for StartupBot.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { BrowserMemoryReview } from "../BrowserMemoryReview";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { fetchThreadNotes, saveThreadNotes, type MemoryDoc, type TextSaveResult, type ThreadNotesDoc } from "@/lib/memory";
import type { Bot } from "@/state/store";

export const AUTOSAVE_MS = 700;
const SAVED_SHOWN_MS = 1_200;

type Status = "idle" | "saving" | "saved" | "error" | "conflict";

export function MemoryText({ label, doc, placeholder, save, attr, botName }: {
  label: string;
  doc: MemoryDoc;
  placeholder: string;
  save: (text: string, expectedHash: string) => Promise<TextSaveResult<MemoryDoc>>;
  attr: string;
  botName: string;
}) {
  const [text, setText] = useState(doc.text);
  const [status, setStatus] = useState<Status>("idle");
  const latest = useRef(doc.text);
  const onDisk = useRef({ text: doc.text, hash: doc.hash });
  const conflict = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const running = useRef<Promise<void> | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const field = useRef<HTMLTextAreaElement>(null);
  const labelId = useId();
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [text]);
  useEffect(() => {
    if (status !== "saved") return;
    const fade = setTimeout(() => setStatus((current) => (current === "saved" ? "idle" : current)), SAVED_SHOWN_MS);
    return () => clearTimeout(fade);
  }, [status]);

  useEffect(() => {
    if (conflict.current || latest.current !== onDisk.current.text || running.current) return;
    latest.current = doc.text;
    onDisk.current = { text: doc.text, hash: doc.hash };
    setText(doc.text);
  }, [doc.text, doc.hash]);

  const persist = async (): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    while (running.current) await running.current;
    if (conflict.current) return;
    const draft = latest.current;
    if (draft === onDisk.current.text) return;
    setStatus("saving");
    const run = (async () => {
      try {
        const result = await saveRef.current(draft, onDisk.current.hash);
        const kept = result.ok ? result.doc.text : result.current;
        onDisk.current = { text: kept, hash: result.ok ? result.doc.hash : result.currentHash };
        if (!result.ok) {
          conflict.current = true;
          setStatus("conflict");
          return;
        }
        if (latest.current === draft) {
          latest.current = kept;
          setText(kept);
        }
        setStatus("saved");
      } catch {
        setStatus("error");
      }
    })();
    running.current = run;
    await run;
    running.current = null;
  };
  const persistRef = useRef(persist);
  persistRef.current = persist;
  useEffect(() => () => void persistRef.current(), []);

  const changeText = (value: string) => {
    latest.current = value;
    setText(value);
    if (conflict.current) return;
    setStatus("idle");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void persistRef.current(), AUTOSAVE_MS);
  };
  const hint = status === "saving" ? t("common.saving") : status === "saved" ? t("common.saved") : status === "error" ? t("botPanel.library.memoryError") : "";
  return (
    <section data-memory-scope={attr} className="group/memory flex flex-col gap-1">
      <div className="flex min-h-4 items-baseline gap-2 px-3.5">
        <h3 id={labelId} className="text-[12px] font-medium leading-4 text-ink-tertiary transition-colors duration-[120ms] group-focus-within/memory:text-ink-secondary motion-reduce:transition-none">{label}</h3>
        <span role="status" aria-live="polite" className={cn("text-[12px] leading-4 transition-opacity duration-[120ms] motion-reduce:transition-none", status === "error" ? "text-warning" : "text-ink-tertiary", hint ? "opacity-100" : "opacity-0")}>{hint}</span>
      </div>
      <textarea
        ref={field}
        dir="auto"
        rows={1}
        spellCheck
        aria-labelledby={labelId}
        className="chat-text block w-full resize-none overflow-hidden rounded-[8px] bg-transparent px-3.5 py-1.5 text-[15px] font-normal text-ink caret-accent outline-none [overflow-wrap:anywhere] whitespace-pre-wrap placeholder:text-ink-tertiary hover:bg-ink/[0.02] focus:bg-ink/[0.03] transition-colors duration-[120ms] motion-reduce:transition-none"
        value={text}
        placeholder={placeholder}
        onChange={(event) => changeText(event.target.value)}
        onBlur={() => void persistRef.current()}
      />
      {import.meta.env.VITE_STARTUPBOT_BROWSER_APP === "1" &&
        <BrowserMemoryReview text={text} change={changeText} busy={status==="saving" || status==="conflict" || status==="error"}/>}
      {status === "conflict" && <div role="alert" className="px-3.5 text-[13px] text-warning">
        <div>{t("memory.conflict.title", { name: botName })}</div>
        <button type="button" className="mr-3 underline" onClick={() => {
          conflict.current = false;
          latest.current = onDisk.current.text;
          setText(latest.current);
          setStatus("idle");
        }}>{t("memory.reload")}</button>
        <button type="button" className="underline" onClick={() => {
          conflict.current = false;
          void persistRef.current();
        }}>{t("memory.overwrite")}</button>
      </div>}
    </section>
  );
}

export function ThreadMemoryCard({ bot }: { bot: Pick<Bot, "id" | "name" | "threadId" | "busy" | "memoryEnabled"> }) {
  const [loaded, setLoaded] = useState<{ botId: string; threadId: string; doc: ThreadNotesDoc } | null>(null);
  useEffect(() => {
    if (bot.memoryEnabled === false) return;
    let live = true;
    fetchThreadNotes(bot.id, bot.threadId).then(
      (doc) => { if (live) setLoaded({ botId: bot.id, threadId: bot.threadId, doc }); },
      () => { if (live) setLoaded(null); },
    );
    return () => { live = false; };
  }, [bot.id, bot.threadId, bot.busy, bot.memoryEnabled]);
  const doc = loaded?.botId === bot.id && loaded.threadId === bot.threadId && typeof loaded.doc?.text === "string" ? loaded.doc : null;
  if (bot.memoryEnabled === false || !doc || !(doc.scoped || doc.text.trim())) return null;
  return (
    <div data-memory-thread-card="" className="rounded-xl bg-card px-0.5 py-3">
      <MemoryText key={`${bot.id}:${bot.threadId}`} attr="thread" botName={bot.name} label={t("memoryPage.thisThread")} doc={doc} placeholder={t("memoryPage.empty")}
        save={(text, hash) => saveThreadNotes(bot.id, bot.threadId, text, hash)} />
    </div>
  );
}
