import { useState } from "react";
import { ArrowLeft, Check, Minus } from "lucide-react";
import { subjects, topicLabel, type Action, type Choices, type Profile, type Subject } from "@/lib/discovery";

type Props = {
  profile: Profile;
  vi: boolean;
  busy: boolean;
  close: () => void;
  save: (action: Action, values?: Choices) => void;
};
export function UpdateChoices({ profile, vi, busy, close, save }: Props) {
  const { follow, mute, learn, measure, enabled } = profile.settings;
  const [choices, set] = useState<Choices>({ follow, mute, learn, measure, alerts: profile.settings.alerts === true });
  const [decided, decide] = useState(enabled && follow.length > 0);
  const text = (en: string, vn: string) => (vi ? vn : en);
  function toggle(topic: Subject, key: "follow" | "mute") {
    set((old) => {
      const next = { ...old, follow: old.follow.filter((x) => x !== topic), mute: old.mute.filter((x) => x !== topic) };
      if (!old[key].includes(topic)) next[key].push(topic);
      next.alerts = next.follow.length > 0 && (old.alerts || !decided);
      return next;
    });
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 text-[13px] leading-5">
      <button type="button" className="ui-button ui-button-ghost mb-2" disabled={busy} onClick={close}>
        <ArrowLeft size={15} />
        {text("Back to stories", "Quay lại bài viết")}
      </button>
      <p>
        {text(
          "Choose topics to follow or hide. Save to sync across devices signed in to this StartupBot account.",
          "Chọn chủ đề muốn theo dõi hoặc ẩn. Bấm lưu để đồng bộ trên các thiết bị đăng nhập cùng tài khoản StartupBot.",
        )}
      </p>
      <fieldset disabled={busy} className="mt-2 space-y-2">
        {subjects.map((topic) => (
          <div key={topic} className="flex items-center justify-between gap-1">
            <span>{topicLabel(topic, vi)}</span>
            <div className="flex gap-1">
              {(["follow", "mute"] as const).map((key) => {
                const Icon = key === "follow" ? Check : Minus;
                const label = key === "follow" ? text("Follow", "Theo dõi") : text("Hide", "Ẩn");
                return (
                  <button
                    key={key}
                    type="button"
                    className="ui-button ui-button-ghost min-h-8 touch:min-h-11 aria-pressed:bg-ink/[0.1]"
                    aria-label={label + " · " + topicLabel(topic, vi)}
                    aria-pressed={choices[key].includes(topic)}
                    onClick={() => toggle(topic, key)}
                  >
                    {choices[key].includes(topic) && <Icon size={14} />}
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        {choices.follow.length > 0 && (
          <label className="flex items-start gap-2 py-1">
            <input
              type="checkbox"
              className="mt-1"
              checked={choices.alerts}
              onChange={(e) => {
                decide(true);
                set({ ...choices, alerts: e.target.checked });
              }}
            />
            {text(
              "Notify me about new articles on followed topics while I use StartupBot.",
              "Báo tôi khi có bài mới về chủ đề đã theo dõi trong lúc dùng StartupBot.",
            )}
          </label>
        )}
        {(["learn", "measure"] as const).map((key) => (
          <label key={key} className="flex items-start gap-2 py-1">
            <input
              type="checkbox"
              className="mt-1"
              checked={choices[key]}
              onChange={() => set({ ...choices, [key]: !choices[key] })}
            />
            {key === "learn"
              ? text(
                  "Use the topics of links I open and features I use to improve suggestions.",
                  "Dùng chủ đề bài tôi mở và tính năng tôi dùng để cải thiện gợi ý.",
                )
              : text(
                  "Include my activity in group statistics to guide new articles and tips.",
                  "Đưa hoạt động của tôi vào thống kê tổng hợp để chọn bài và mẹo mới.",
                )}
          </label>
        ))}
        <p className="text-ink-secondary">
          {text(
            "Each optional choice stores daily topic signals in your account for 30 days. No chat text, files or keys. Turn off to erase them.",
            "Mỗi lựa chọn bổ sung lưu tín hiệu chủ đề theo ngày trong tài khoản trong 30 ngày. Không dùng nội dung chat, tệp hay khóa. Tắt để xóa.",
          )}
        </p>
        {enabled && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ui-button ui-button-ghost" onClick={() => save("clear")}>
              {text("Clear activity", "Xóa hoạt động")}
            </button>
            <button type="button" className="ui-button ui-button-ghost text-danger" onClick={() => save("disable")}>
              {text("Turn off and erase", "Tắt và xóa sở thích")}
            </button>
          </div>
        )}
        <div className="sticky bottom-0 flex gap-1 bg-menu py-2">
          <button
            type="button"
            className="ui-button ui-button-primary min-w-0 flex-1 whitespace-normal! h-auto! py-2!"
            onClick={() => {
              if (
                choices.alerts &&
                !profile.settings.alerts &&
                typeof Notification !== "undefined" &&
                Notification.permission === "default"
              )
                void Notification.requestPermission().catch(() => {});
              save("save", choices);
            }}
          >
            {choices.alerts
              ? text("Save and enable alerts", "Lưu và bật thông báo")
              : text("Save and sync", "Lưu và đồng bộ")}
          </button>
          {!enabled && (
            <button type="button" className="ui-button ui-button-ghost" onClick={() => save("later")}>
              {text("Not now", "Để sau")}
            </button>
          )}
        </div>
      </fieldset>
    </div>
  );
}
