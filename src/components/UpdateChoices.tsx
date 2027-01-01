import { t } from "@/lib/i18n";
import { useState } from "react";
import { ArrowLeft, Check, Minus } from "lucide-react";
import {
  discoveryRequest,
  subjects,
  topicLabel,
  type Action,
  type Choices,
  type Profile,
  type Subject,
} from "@/lib/discovery";

type Props = {
  profile: Profile;
  busy: boolean;
  close: () => void;
  onEdit?: () => void;
  stale?: boolean;
  save: (action: Action, values?: Choices) => void;
};
export function UpdateChoices({ profile, busy, close, save, onEdit, stale }: Props) {
  const { follow, mute, learn, measure, enabled } = profile.settings;
  const initial: Choices = {
    follow,
    mute,
    learn,
    measure,
    less: profile.settings.less ?? [],
    questions: !!profile.settings.questions,
    alerts: profile.settings.alerts === true,
  };
  const [choices, setChoices] = useState(initial);
  const [revision, setRevision] = useState(profile.revision);
  function set(next: Parameters<typeof setChoices>[0]) {
    onEdit?.();
    setChoices(next);
  }
  const [receipt, setReceipt] = useState<{ revision: string; text: string }>();
  const ticket = receipt && receipt.revision === profile.revision ? receipt.text : "";
  const [decided, decide] = useState(enabled && follow.length > 0);
  if (revision !== profile.revision) {
    setRevision(profile.revision);
    setChoices(initial);
    decide(enabled && follow.length > 0);
  }
  async function help(grant: boolean) {
    try {
      const data = (await discoveryRequest({
        action: "help",
        grant,
        owner: profile.owner,
        revision: profile.revision,
      })) as { ticket?: string };
      setReceipt({ revision, text: data?.ticket ?? "" });
    } catch {
      setReceipt({ revision, text: t("personalUpdates.pleaseTryAgain") });
    }
  }
  function toggle(topic: Subject, key: "follow" | "mute") {
    set((old) => {
      const next = {
        ...old,
        less: old.less?.filter((x) => x !== topic),
        follow: old.follow.filter((x) => x !== topic),
        mute: old.mute.filter((x) => x !== topic),
      };
      if (!old[key].includes(topic)) next[key].push(topic);
      next.alerts = next.follow.length > 0 && (old.alerts || !decided);
      return next;
    });
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-3 text-[13px] leading-5">
      <button type="button" className="ui-button ui-button-ghost mb-2 touch:min-h-11!" disabled={busy} onClick={close}>
        <ArrowLeft size={15} />
        {t("personalUpdates.backToStories")}
      </button>
      <p>{t("personalUpdates.chooseTopicsToFollowOr")}</p>
      <fieldset disabled={busy || stale} className="mt-2 space-y-2">
        {subjects.map((topic) => (
          <div key={topic} className="flex flex-wrap items-center justify-between gap-1">
            <span className="min-w-0 flex-1 basis-24">
              {topicLabel(topic)}
              {choices.less?.includes(topic) && (
                <button
                  type="button"
                  className="block text-xs text-accent touch:min-h-11"
                  onClick={() => set({ ...choices, less: choices.less?.filter((x) => x !== topic) })}
                >
                  {t("personalUpdates.showNormally")}
                </button>
              )}
            </span>
            <div className="ms-auto flex flex-wrap gap-1">
              {(["follow", "mute"] as const).map((key) => {
                const Icon = key === "follow" ? Check : Minus;
                const label = key === "follow" ? t("personalUpdates.follow") : t("personalUpdates.hide");
                return (
                  <button
                    key={key}
                    type="button"
                    className="ui-button ui-button-ghost min-h-8 touch:min-h-11 aria-pressed:bg-ink/[0.1]"
                    aria-label={label + " · " + topicLabel(topic)}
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
          <label className="flex items-start gap-2 py-1 touch:min-h-11">
            <input
              type="checkbox"
              className="mt-1"
              checked={choices.alerts}
              onChange={(e) => {
                decide(true);
                set({ ...choices, alerts: e.target.checked });
              }}
            />
            {t("personalUpdates.notifyMeAboutNewArticles")}
          </label>
        )}
        <label className="flex items-start gap-2 py-1 touch:min-h-11">
          <input
            type="checkbox"
            className="mt-1"
            checked={!!choices.questions}
            onChange={(e) => set({ ...choices, questions: e.target.checked })}
          />
          {t("personalUpdates.suggestTipsFromQuestionsI")}
        </label>
        {(["learn", "measure"] as const).map((key) => (
          <label key={key} className="flex items-start gap-2 py-1 touch:min-h-11">
            <input
              type="checkbox"
              className="mt-1"
              checked={choices[key]}
              onChange={() => set({ ...choices, [key]: !choices[key] })}
            />
            {key === "learn"
              ? t("personalUpdates.useTheTopicsOfLinks")
              : t("personalUpdates.includeMyRegionModelFamilies")}
          </label>
        ))}
        <p className="text-ink-secondary">{t("personalUpdates.optionalActivityIsKeptFor")}</p>
        {enabled && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ui-button ui-button-ghost touch:min-h-11!" onClick={() => save("clear")}>
              {t("personalUpdates.clearActivity")}
            </button>
            <button
              type="button"
              className="ui-button ui-button-ghost text-danger touch:min-h-11!"
              onClick={() => save("disable")}
            >
              {t("personalUpdates.turnOffAndErase")}
            </button>
          </div>
        )}
        {enabled && (
          <details className="py-1">
            <summary className="cursor-pointer touch:min-h-11">
              {t("personalUpdates.sharePreferencesWithSupport")}
            </summary>
            <p>{t("personalUpdates.aOneTimeCodeLets")}</p>
            {ticket && (
              <code className="block break-all select-text" dir="ltr">
                {ticket}
              </code>
            )}
            <button type="button" className="ui-button ui-button-ghost touch:min-h-11!" onClick={() => void help(true)}>
              {t("personalUpdates.createCode")}
            </button>
            <button
              type="button"
              className="ui-button ui-button-ghost touch:min-h-11!"
              onClick={() => void help(false)}
            >
              {t("personalUpdates.revoke")}
            </button>
          </details>
        )}
        <div className="sticky bottom-0 flex gap-1 bg-menu py-2">
          <button
            type="button"
            className="ui-button ui-button-primary min-w-0 flex-1 whitespace-normal! h-auto! py-2! touch:min-h-11!"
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
            {choices.alerts ? t("personalUpdates.saveAndEnableAlerts") : t("personalUpdates.saveAndSync")}
          </button>
          {!enabled && (
            <button type="button" className="ui-button ui-button-ghost touch:min-h-11!" onClick={() => save("later")}>
              {t("personalUpdates.notNow")}
            </button>
          )}
        </div>
      </fieldset>
    </div>
  );
}
