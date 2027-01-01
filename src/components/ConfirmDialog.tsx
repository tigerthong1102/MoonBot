// Modified for StartupBot.
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { AlertTriangle } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { ActionIcon } from "./ActionIcon";
import { Layer } from "./Layer";

export type ConfirmTone = "danger" | "neutral";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body: ReactNode;
  /** A notice with no affirmative action uses only the dismiss button. */
  confirmLabel: string | null;
  /** The way out, "Cancel" unless given. */
  cancelLabel?: string;
  tone?: ConfirmTone;
  icon?: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  /** A gentler way to the same end, offered beside the confirm button ("Archive instead"). */
  alternative?: { label: string; onClick: () => void };
  pending?: boolean;
  /** The confirm button waits for a choice the body asks for. */
  confirmDisabled?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  /** Where it sits among open dialogs, when another one above the usual layer asked it. */
  layer?: string;
}

/**
 * Destructive confirmations focus Cancel without scrolling past the warning. A modal Layer on <body>, where the sidebar's translate
 * below md can't become the containing block, and above the modal that opened it, which then leaves Escape to it.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { open, onCancel, returnFocusRef } = props;
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelAction = useRef(onCancel);
  cancelAction.current = onCancel;
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelAction.current();
        return;
      }
      if (event.key === "Tab") {
        const controls = dialogRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]), select:not([disabled]), textarea:not([disabled])");
        if (!controls?.length) { event.preventDefault(); dialogRef.current?.focus(); return; }
        const first = controls[0]!;
        const last = controls[controls.length - 1]!;
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const target = opener?.isConnected && opener !== document.body ? opener : returnFocusRef?.current;
      target?.focus();
    };
  }, [open, returnFocusRef]);

  // Capture the opener above before moving focus on open or pending changes.
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (props.pending || (props.tone === "neutral" && dialog.scrollHeight > dialog.clientHeight)) {
      dialog.focus({ preventScroll: true });
    } else {
      cancelRef.current?.focus({ preventScroll: true });
    }
  }, [open, props.pending, props.tone]);

  if (!open) return null;

  return (
    <Layer modal>
      <div
        className={`fixed inset-0 ${props.layer ?? "z-50"} flex items-center justify-center bg-black/55 p-3 sm:p-6`}
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (props.pending) {
            event.preventDefault();
            dialogRef.current?.focus({ preventScroll: true });
          } else onCancel();
        }}
      >
        <ConfirmDialogCard ref={dialogRef} cancelRef={cancelRef} {...props} />
      </div>
    </Layer>
  );
}

export function ConfirmDialogCard({
  ref,
  cancelRef,
  title,
  body,
  confirmLabel,
  cancelLabel = t("common.cancel"),
  tone = "danger",
  icon,
  onCancel,
  onConfirm,
  alternative,
  pending = false,
  confirmDisabled = false,
}: ConfirmDialogProps & {
  ref?: React.Ref<HTMLDivElement>;
  cancelRef?: React.Ref<HTMLButtonElement>;
}) {
  const danger = tone === "danger";
  return (
    <div
      ref={ref}
      role="alertdialog" data-look="dialog"
      tabIndex={-1}
      aria-modal="true"
      aria-busy={pending}
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-body"
      className={cn(
        "w-full max-w-[420px] max-h-full overflow-y-auto [overflow-wrap:anywhere] rounded-2xl border bg-panel p-4 sm:p-5 shadow-2xl",
        danger ? "border-danger/30" : "border-hairline/50",
      )}
    >
      <div className="flex items-start gap-3">
        <span className={cn("mt-0.5 shrink-0", danger ? "text-danger" : "text-warning")}>
          {icon ?? <AlertTriangle size={18} />}
        </span>
        <div className="min-w-0">
          <h2 id="confirm-dialog-title" className="text-[15px] font-semibold text-ink">
            {title}
          </h2>
          <div id="confirm-dialog-body" className="mt-1.5 text-[13px] leading-relaxed text-ink-secondary">
            {body}
          </div>
        </div>
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2 [&_button]:max-w-full max-sm:[&_button]:min-h-[max(44px,2.75rem)] max-sm:[&_button]:min-w-[44px]">
        <button
          ref={cancelRef}
          title={confirmLabel === null ? cancelLabel : undefined}
          type="button"
          onClick={onCancel}
          disabled={pending}
          className="rounded-xl px-4 py-2 text-[13px] text-ink-secondary hover:bg-raised hover:text-ink"
        >
          {confirmLabel === null ? <ActionIcon name="X" label={cancelLabel} /> : cancelLabel}
        </button>
        {alternative && <button type="button" data-confirm-alternative onClick={alternative.onClick} disabled={pending}
          className="rounded-xl bg-accent px-4 py-2 text-[13px] font-medium text-white hover:brightness-110">{alternative.label}</button>}
        {confirmLabel !== null && <button
          type="button"
          onClick={onConfirm}
          disabled={pending || confirmDisabled}
          className={cn(
            "rounded-xl px-4 py-2 text-[13px] font-medium",
            danger ? "bg-danger text-white hover:brightness-110" : "bg-accent text-white hover:brightness-110",
          )}
        >
          {confirmLabel}
        </button>}
      </div>
    </div>
  );
}
