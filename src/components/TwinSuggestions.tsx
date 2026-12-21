import type { LocaleKey } from "@/locales";
import { copyText } from "@/lib/clipboard-write";
import { useEffect, useState, useSyncExternalStore } from "react";
import prompts from "../../shared/discovery/prompts.json";
import { activeLocale, subscribeLocale, t } from "@/lib/i18n";
import { discoveryRequest, topicLabel } from "@/lib/discovery";

// Only allow checked-in guidance into the draft. No feed text, user messages
// or server generated instructions can be inserted here.
export function questionGuidance(id: unknown) {
  const prompt = prompts.find((p) => p.id === id);
  if (!prompt) return;
  return {
    subject: topicLabel(prompt.topic).toLocaleLowerCase(activeLocale()),
    tip: t(("personalUpdates.tip." + prompt.id) as LocaleKey),
  };
}

export function twinHint(id: unknown) {
  const guidance = questionGuidance(id);
  return guidance && t("personalUpdates.twinInstruction", guidance);
}

export function CopyTwinTip({ id }: { id: string }) {
  const [status, setStatus] = useState<"done" | "manual">();
  const text = twinHint(id);
  if (!text) return null;
  if (status === "manual") return <p className="select-text">{text}</p>;
  return (
    <button
      type="button"
      className="text-xs text-accent py-1"
      onClick={async () => {
        try {
          setStatus((await copyText(text)) === "copied" ? "done" : "manual");
        } catch {
          setStatus("manual");
        }
      }}
    >
      {status === "done" ? t("personalUpdates.copied") : t("personalUpdates.copyTipForAiTwin")}
    </button>
  );
}

export function TwinSuggestions({
  value,
  limit,
  disabled,
  onChange,
}: {
  value: string;
  limit: number;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  useSyncExternalStore(subscribeLocale, activeLocale);
  const [open, setOpen] = useState(false);
  const [ids, setIds] = useState<unknown[]>();
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    const close = () => setOpen(false);
    const off = window.ogb?.personalAccount?.onChange?.(close);
    window.addEventListener("pagehide", close);
    window.addEventListener("startupbot:updates-changed", close);
    discoveryRequest({ action: "ideas" }, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) setIds(Array.isArray(data?.ids) ? data.ids.slice(0, 5) : []);
      })
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      });
    return () => {
      abort.abort();
      off?.();
      window.removeEventListener("pagehide", close);
      window.removeEventListener("startupbot:updates-changed", close);
    };
  }, [open]);
  const options = [...new Set(ids?.map((id) => twinHint(id)).filter((s): s is string => !!s))];
  return (
    <div className="text-xs text-ink-secondary">
      <button
        type="button"
        className="text-accent py-1"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          fail(false);
          setIds(undefined);
          setOpen(!open);
        }}
      >
        {t("personalUpdates.aiTwinTipsFromWhats")}
      </button>
      {open && (
        <div className="grid gap-2 py-1">
          <p role="status">
            {failed
              ? t("personalUpdates.couldntLoadSuggestionsReopenTo")
              : !ids
                ? t("personalUpdates.loading")
                : options.length
                  ? t("personalUpdates.selectATipToAdd")
                  : t("personalUpdates.enableQuestionBasedTipsIn")}
          </p>
          {options.map((text) => {
            const next = [value, text].filter(Boolean).join("\n");
            const added = value.includes(text);
            const full = next.length > limit;
            return (
              <button
                type="button"
                key={text}
                className="text-start rounded-lg p-2 bg-raised disabled:opacity-70"
                disabled={disabled || added || full}
                onClick={() => onChange(next)}
              >
                {text}{" "}
                <span className="font-medium">
                  {added
                    ? t("personalUpdates.added")
                    : full
                      ? t("personalUpdates.tooLongToAdd")
                      : t("personalUpdates.addToDraft")}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
