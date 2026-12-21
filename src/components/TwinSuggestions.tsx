import { copyText } from "@/lib/clipboard-write";
import { useEffect, useState } from "react";
import prompts from "../../shared/discovery/prompts.json";
import { activeLocale } from "@/lib/i18n";
import { discoveryRequest, topicLabel } from "@/lib/discovery";

// Only allow checked-in guidance into the draft. No feed text, user messages
// or server generated instructions can be inserted here.
export function twinHint(id: unknown, vi: boolean) {
  const prompt = prompts.find((p) => p.id === id);
  if (!prompt) return;
  const subject = topicLabel(prompt.topic, vi);
  return vi
    ? "Khi tôi hỏi về " + subject.toLocaleLowerCase("vi") + ", hãy áp dụng mẹo sau nếu phù hợp. " + prompt.vi
    : "When I ask about " + subject.toLowerCase() + ", use this tip if relevant. " + prompt.en;
}

export function CopyTwinTip({ id, vi }: { id: string; vi: boolean }) {
  const [status, setStatus] = useState<"done" | "manual">();
  const text = twinHint(id, vi);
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
      {status === "done" ? (vi ? "Đã sao chép" : "Copied") : vi ? "Sao chép gợi ý cho AI Twin" : "Copy tip for AI Twin"}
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
  const vi = activeLocale().startsWith("vi");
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
  const options = [...new Set(ids?.map((id) => twinHint(id, vi)).filter((s): s is string => !!s))];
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
        {vi ? "Gợi ý cho AI Twin từ Có gì mới" : "AI Twin tips from What’s new"}
      </button>
      {open && (
        <div className="grid gap-2 py-1">
          <p role="status">
            {failed
              ? vi
                ? "Chưa tải được gợi ý. Hãy mở lại."
                : "Couldn’t load suggestions. Reopen to retry."
              : !ids
                ? vi
                  ? "Đang tải…"
                  : "Loading…"
                : options.length
                  ? vi
                    ? "Chọn để thêm vào bản nháp. Bạn có thể sửa trước khi lưu."
                    : "Select a tip to add it to the draft. You can edit it before saving."
                  : vi
                    ? "Bật gợi ý theo câu hỏi trong Có gì mới. Mẹo xuất hiện khi bạn hỏi nhiều lần về cùng một việc."
                    : "Enable question-based tips in What’s new. Suggestions appear after repeated questions on a topic."}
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
                    ? vi
                      ? "Đã thêm"
                      : "Added"
                    : full
                      ? vi
                        ? "Vượt giới hạn ký tự"
                        : "Too long to add"
                      : vi
                        ? "Thêm vào bản nháp"
                        : "Add to draft"}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
