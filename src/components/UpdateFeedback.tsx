import { useState } from "react";
import { Ellipsis } from "lucide-react";
import type { Story } from "@/lib/browser-whats-new";
import { topicLabel, type Profile, type Choices } from "@/lib/discovery";
export function UpdateFeedback({
  story,
  profile,
  vi,
  busy,
  save,
}: {
  story: Story;
  profile: Profile;
  vi: boolean;
  busy: boolean;
  save: (action: "save", values: Choices) => void;
}) {
  const [open, show] = useState(false);
  const key = story.topic;
  const txt = (a: string, b: string) => (vi ? b : a);
  if (!key || String(key) === "other") return null;
  const label = topicLabel(key, vi);
  const reason =
    story.reason === "activity"
      ? txt("Recent activity", "Hoạt động gần đây")
      : story.reason === "follow"
        ? txt("You follow this topic", "Bạn theo dõi chủ đề này")
        : story.reason === "explore"
          ? txt("Explore another topic", "Khám phá chủ đề khác")
          : txt("Recently published", "Bài mới đăng");
  function choose(action: "follow" | "less" | "mute" | "reset") {
    if (!key) return;
    const s = profile.settings;
    const next: Choices = {
      questions: !!s.questions,
      follow: s.follow.filter((x) => x !== key),
      less: s.less?.filter((x) => x !== key) ?? [],
      mute: s.mute.filter((x) => x !== key),
      measure: s.measure,
      learn: s.learn,
      alerts: s.alerts,
    };
    if (action !== "reset") next[action]!.push(key);
    if (!next.follow.length) next.alerts = false;
    show(false);
    save("save", next);
  }
  return (
    <>
      <button
        type="button"
        aria-label={txt("Why this article?", "Vì sao tôi thấy bài này?") + " · " + label}
        aria-expanded={open}
        disabled={busy}
        onClick={() => show(!open)}
        className="ui-icon-button size-8! touch:size-11! opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 touch:opacity-100"
      >
        <Ellipsis size={16} />
      </button>
      {open && (
        <div className="col-span-2 pb-2 text-xs">
          <p className="mb-1 text-ink-secondary">
            {reason} · {label}
          </p>
          <div className="flex flex-wrap gap-1">
            {(["follow", "less", "mute", "reset"] as const).map((a, i) => (
              <button
                type="button"
                key={a}
                disabled={busy}
                className="rounded-md bg-raised px-2 py-1.5 touch:min-h-11"
                onClick={() => choose(a)}
              >
                {
                  [
                    txt("More like this", "Xem thêm"),
                    txt("Less like this", "Xem ít hơn"),
                    txt("Hide topic", "Ẩn chủ đề"),
                    txt("Default", "Mặc định"),
                  ][i]
                }
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
