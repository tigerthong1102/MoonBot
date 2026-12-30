import { useEffect, useState } from "react";
import type { MemoryExcerpt } from "../../shared/account-memory";
import { t } from "@/lib/i18n";
import { forPrivateTurn } from "@/lib/local-memory";

// No provider call. A matching passage is evidence, never an approved answer.
export function TwinMemoryMatches({ question }: { question: string }) {
  const [matches, setMatches] = useState<MemoryExcerpt[]>();
  useEffect(() => {
    let active = true;
    const clear = () => { active = false; setMatches(undefined); };
    const off = window.ogb?.personalAccount?.onChange?.(clear);
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", clear);
    void forPrivateTurn("twin", question, clear, true).then(items => {
      if (active) setMatches(items);
    });
    return () => {
      active = false;
      off?.();
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [question]);
  if (!matches?.length) return null;
  return <div className="grid min-w-0 gap-2 text-sm [overflow-wrap:anywhere]">
    <p role="status" className="text-ink-secondary">{t("memory.title")} · {t("twinRef.check")}</p>
    {matches.map((item,index) => <details key={index} open={index===0}>
      <summary className="cursor-pointer py-2 font-medium touch:min-h-11!"><bdi>{item.name}</bdi></summary>
      <blockquote dir="auto" className="max-h-48 overflow-auto whitespace-pre-wrap text-ink-secondary">{item.text}</blockquote>
    </details>)}
  </div>;
}
