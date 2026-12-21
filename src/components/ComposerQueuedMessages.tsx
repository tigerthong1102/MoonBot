import { useId } from "react";
import { CornerDownRight, Pencil, Trash2 } from "lucide-react";

import type { SteerQueueReason } from "../../shared/wire";
import { intlLocale, t } from "@/lib/i18n";
import { replySnippet } from "@/lib/replies";
import { splitTranscriptCitations } from "@/lib/citations";

const ATTACHMENT_TAG = /<attached-(?:image|file)\s/;
const IMAGE_TAG = /<attached-image\s/;

/** A queued head that carries an image can only steer when the engine takes images mid-turn. Otherwise the composer's
 * "Send now" becomes "Stop and send": the queued message drains once the turn ends, instead of a dead action. */
export function queuedImageNeedsStop(text: string | undefined, steerImages: boolean | undefined, group = false): boolean {
  return !group && Boolean(text && IMAGE_TAG.test(text)) && steerImages !== true;
}

function queuedMessageLabel(text: string): string {
  return splitTranscriptCitations(text).citations.length || ATTACHMENT_TAG.test(text) ? replySnippet(text, 500) : text;
}

export function composerCanSteerQueuedMessages(
  busy: boolean,
  locked: boolean,
  pendingCount: number,
  approvalPending = false,
): boolean {
  return busy && !locked && !approvalPending && pendingCount > 0;
}

export function roomSteersQueued(busyEngineCanSteer: boolean, busyBotId: string | null | undefined): boolean {
  return busyEngineCanSteer || !busyBotId;
}

export const DOUBLE_ENTER_STEER_WINDOW_MS = 1_500;

export function doubleEnterSteerWindowExpiresAt(
  prevPendingCount: number,
  pendingCount: number,
  busy: boolean,
  canSteer: boolean,
  now = Date.now(),
): number | null {
  if (!busy || !canSteer) return null;
  return pendingCount > prevPendingCount ? now + DOUBLE_ENTER_STEER_WINDOW_MS : null;
}

export function doubleEnterSteersQueue(
  windowExpiresAt: number,
  now: number,
  pendingCount: number,
  hasContent: boolean,
): boolean {
  return !hasContent && pendingCount > 0 && now < windowExpiresAt;
}

export function QueuedComposerMessages({
  items,
  onSteer,
  steerMode = "all",
  steering = false,
  steerInterrupts = false,
  held = false,
  onCancel,
  onEdit,
  oneThreadPerBot = false,
  onSeePlans,
}: {
  items: Array<{ queueId: string; text: string; reason?: SteerQueueReason }>;
  oneThreadPerBot?: boolean;
  onSeePlans?: () => void;
  onSteer?: () => void;
  steerMode?: "all" | "next";
  steering?: boolean;
  steerInterrupts?: boolean;
  held?: boolean;
  onCancel: (queueId: string) => void;
  onEdit?: (queueId: string) => void;
}) {
  const warningId = useId();
  if (!items.length) return null;
  const count = items.length.toLocaleString(intlLocale());
  const warn = steerInterrupts && Boolean(onSteer);

  const multiple = items.length > 1;
  const steerLabel = steering
    ? t(steerInterrupts ? "composer.queued.stopping" : "composer.queued.steering")
    : steerInterrupts
      ? multiple
        ? t(steerMode === "all" ? "composer.queued.stopAndSendAll" : "composer.queued.stopAndSendNext")
        : t("composer.queued.stopAndSend")
      : multiple
        ? steerMode === "all"
          ? t("composer.queued.steerAll")
          : t("composer.queued.steerNext")
        : t("composer.queued.steer");
  const steerDescription = steerInterrupts
    ? multiple
      ? steerMode === "all"
        ? t("composer.queued.steerAllInterruptHint", { count })
        : t("composer.queued.steerNextInterruptHint")
      : t("composer.queued.steerInterruptHint")
    : multiple
      ? steerMode === "all"
        ? t("composer.queued.steerAllHint", { count })
        : t("composer.queued.steerNextHint")
      : t("composer.queued.steerHint");

  return (
    <div
      data-composer-queue=""
      className="relative z-[1] mx-3 -mb-3 max-h-36 overflow-y-auto overscroll-contain [overflow-wrap:anywhere] rounded-t-2xl border border-b-0 border-hairline/40 bg-raised/95 pb-3 shadow-sm backdrop-blur-sm"
      aria-label={
        items.length === 1
          ? t("composer.queued.regionOne")
          : t("composer.queued.regionMany", { count })
      }
      aria-live="polite"
    >
      {held && <p className="px-3 pt-2 text-[12px] text-ink-secondary">{t("composer.queued.roomHeld")}</p>}
      {items.some((item) => item.reason === "group-turn") && (
        <p className="px-3 pt-2 text-[12px] text-ink-secondary">{t("composer.queued.groupTurn")}</p>
      )}
      {items.some((item) => item.reason === "capacity") && (
        <p className="px-3 pt-2 text-[12px] text-ink-secondary">
          {t(oneThreadPerBot ? "composer.queued.capacityStarter" : "composer.queued.capacity")}
          {oneThreadPerBot && onSeePlans && <button type="button" className="block max-w-full text-start underline" onClick={onSeePlans}>{t("composer.queued.seePlans")}</button>}
        </p>
      )}
      {warn && <p id={warningId} className="px-3 pt-2 text-[13px] leading-[18px] text-ink">{steerDescription}</p>}
      <ul className="divide-y divide-hairline/25" aria-label={t("composer.queued.list")}>
        {items.map((item, index) => {
          const label = queuedMessageLabel(item.text);
          return <li key={item.queueId} className="flex min-h-10 min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 px-2.5 py-1.5">
            <span className="flex min-w-0 flex-1 basis-24 items-center gap-2">
              <CornerDownRight size={14} className="shrink-0 text-ink-secondary" aria-hidden="true" />
              <span dir="auto" className="min-w-0 flex-1 truncate text-start text-[14px] text-ink" title={label}>
                {label}
              </span>
            </span>
            <span className="flex min-w-0 max-w-full items-center justify-end gap-1">
              {index === 0 && onSteer && (
                <button
                  type="button"
                  onClick={onSteer}
                  disabled={steering}
                  aria-describedby={warn ? warningId : undefined}
                  aria-label={steering ? t(steerInterrupts ? "composer.queued.stoppingAria" : "composer.queued.steeringAria") : steerInterrupts ? steerLabel : steerDescription}
                  title={steerDescription}
                  className="flex min-h-7 min-w-0 items-center gap-1 whitespace-normal rounded-lg px-2 py-1 text-[13px] font-medium text-ink-secondary outline-none hover:bg-raised-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/60 disabled:cursor-wait disabled:text-ink"
                >
                  <CornerDownRight
                    size={13}
                    strokeWidth={2}
                    className={steering ? "shrink-0 animate-pulse" : "shrink-0"}
                    aria-hidden="true"
                  />
                  <span className="min-w-0">{steerLabel}</span>
                </button>
              )}
              {onEdit && (
                <button
                  type="button"
                  onClick={() => onEdit(item.queueId)}
                  aria-label={t("composer.queued.editAria", { index: (index + 1).toLocaleString(intlLocale()), count })}
                  title={t("composer.queued.editTitle")}
                  className="flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-secondary outline-none hover:bg-raised-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/60"
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                onClick={() => onCancel(item.queueId)}
                aria-label={t("composer.queued.deleteAria", { index: (index + 1).toLocaleString(intlLocale()), count })}
                title={t("composer.queued.deleteTitle")}
                className="flex size-7 shrink-0 items-center justify-center rounded-lg text-ink-secondary outline-none hover:bg-raised-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-accent/60"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </span>
          </li>;
        })}
      </ul>
    </div>
  );
}
